package stream

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"time"
)

const (
	maxFMP4MoovSize = 64 * 1024 * 1024
	maxFMP4MoofSize = 32 * 1024 * 1024
)

type fmp4TrackInfo struct {
	id          uint32
	handlerType string // "vide", "soun", ...
	timescale   uint32
}

type fmp4TrafPatch struct {
	trackID    uint32
	tfdtOffset int // offset of tfdt FullBox payload (version byte) within moofBuf
	tfdtVer    byte
	tfdtVal    uint64
	firstCTO   int64
}

type fmp4MoofInfo struct {
	trafs       []fmp4TrafPatch
	hasVideo    bool
	videoPTSSec float64 // source container PTS (with remuxTimestampPadSec already removed)
	minTFDTSec  float64 // minimum tfdt/timescale across tracks in FFmpeg's padded timeline
	hasMinTFDT  bool
}

type fmp4BoxHeader struct {
	raw      []byte // exact 8 or 16 raw header bytes
	typ      string
	bodySize int64 // -1 if box runs to EOF (size == 0)
}

func readFMP4BoxHeader(r io.Reader) (fmp4BoxHeader, error) {
	var hdr [16]byte
	if _, err := io.ReadFull(r, hdr[:8]); err != nil {
		return fmp4BoxHeader{}, err
	}
	sz32 := binary.BigEndian.Uint32(hdr[0:4])
	typ := string(hdr[4:8])
	switch sz32 {
	case 0:
		raw := make([]byte, 8)
		copy(raw, hdr[:8])
		return fmp4BoxHeader{raw: raw, typ: typ, bodySize: -1}, nil
	case 1:
		if _, err := io.ReadFull(r, hdr[8:16]); err != nil {
			return fmp4BoxHeader{}, err
		}
		sz64 := binary.BigEndian.Uint64(hdr[8:16])
		if sz64 < 16 || sz64 > math.MaxInt64 {
			return fmp4BoxHeader{}, fmt.Errorf("invalid 64-bit fmp4 box size %d for %q", sz64, typ)
		}
		raw := make([]byte, 16)
		copy(raw, hdr[:16])
		return fmp4BoxHeader{raw: raw, typ: typ, bodySize: int64(sz64) - 16}, nil
	default:
		if sz32 < 8 {
			return fmp4BoxHeader{}, fmt.Errorf("invalid fmp4 box size %d for %q", sz32, typ)
		}
		raw := make([]byte, 8)
		copy(raw, hdr[:8])
		return fmp4BoxHeader{raw: raw, typ: typ, bodySize: int64(sz32) - 8}, nil
	}
}

func parseFMP4MoovTracks(moovBody []byte) (map[uint32]fmp4TrackInfo, uint32) {
	tracks := make(map[uint32]fmp4TrackInfo)
	var videoTrackID uint32
	iterMP4Boxes(moovBody, func(typ string, body []byte) {
		if typ != "trak" {
			return
		}
		var info fmp4TrackInfo
		iterMP4Boxes(body, func(ttyp string, tbody []byte) {
			switch ttyp {
			case "tkhd":
				if len(tbody) >= 16 {
					ver := tbody[0]
					if ver == 1 && len(tbody) >= 24 {
						info.id = binary.BigEndian.Uint32(tbody[20:24])
					} else if ver == 0 {
						info.id = binary.BigEndian.Uint32(tbody[12:16])
					}
				}
			case "mdia":
				iterMP4Boxes(tbody, func(mtyp string, mbody []byte) {
					switch mtyp {
					case "mdhd":
						info.timescale = parseMP4HeaderTimescale(mbody)
					case "hdlr":
						if len(mbody) >= 12 {
							info.handlerType = string(mbody[8:12])
						}
					}
				})
			}
		})
		if info.id != 0 && info.timescale > 0 {
			tracks[info.id] = info
			if info.handlerType == "vide" && videoTrackID == 0 {
				videoTrackID = info.id
			}
		}
	})
	return tracks, videoTrackID
}

// parseFMP4Moof inspects a complete moof box (including its top-level header) to
// locate each traf's tfdt field and compute the fragment's video presentation timestamp.
func parseFMP4Moof(moof []byte, hdrLen int, tracks map[uint32]fmp4TrackInfo, videoTrackID uint32) fmp4MoofInfo {
	var info fmp4MoofInfo
	pos := hdrLen
	for pos+8 <= len(moof) {
		sz := uint64(binary.BigEndian.Uint32(moof[pos : pos+4]))
		typ := string(moof[pos+4 : pos+8])
		subHdr := 8
		if sz == 1 {
			if pos+16 > len(moof) {
				break
			}
			sz = binary.BigEndian.Uint64(moof[pos+8 : pos+16])
			subHdr = 16
		} else if sz == 0 {
			sz = uint64(len(moof) - pos)
		}
		if sz < uint64(subHdr) || sz > uint64(len(moof)-pos) {
			break
		}
		if typ == "traf" {
			if tp, ok := parseFMP4Traf(moof, pos+subHdr, pos+int(sz)); ok {
				info.trafs = append(info.trafs, tp)
				if tr, exists := tracks[tp.trackID]; exists && tr.timescale > 0 {
					tfdtSec := float64(tp.tfdtVal) / float64(tr.timescale)
					if !info.hasMinTFDT || tfdtSec < info.minTFDTSec {
						info.minTFDTSec = tfdtSec
						info.hasMinTFDT = true
					}
					if tp.trackID == videoTrackID {
						ptsTicks := int64(tp.tfdtVal) + tp.firstCTO
						info.videoPTSSec = float64(ptsTicks)/float64(tr.timescale) - remuxTimestampPadSec
						info.hasVideo = true
					}
				}
			}
		}
		pos += int(sz)
	}
	return info
}

func parseFMP4Traf(moof []byte, start, end int) (fmp4TrafPatch, bool) {
	var tp fmp4TrafPatch
	var hasTFHD, hasTFDT bool
	pos := start
	for pos+8 <= end {
		sz := uint64(binary.BigEndian.Uint32(moof[pos : pos+4]))
		typ := string(moof[pos+4 : pos+8])
		subHdr := 8
		if sz == 1 {
			if pos+16 > end {
				break
			}
			sz = binary.BigEndian.Uint64(moof[pos+8 : pos+16])
			subHdr = 16
		} else if sz == 0 {
			sz = uint64(end - pos)
		}
		if sz < uint64(subHdr) || pos+int(sz) > end {
			break
		}
		bodyStart := pos + subHdr
		bodyEnd := pos + int(sz)
		body := moof[bodyStart:bodyEnd]
		switch typ {
		case "tfhd":
			if len(body) >= 8 {
				tp.trackID = binary.BigEndian.Uint32(body[4:8])
				hasTFHD = true
			}
		case "tfdt":
			if len(body) >= 8 {
				ver := body[0]
				if ver == 1 && len(body) >= 12 {
					tp.tfdtOffset = bodyStart
					tp.tfdtVer = 1
					tp.tfdtVal = binary.BigEndian.Uint64(body[4:12])
					hasTFDT = true
				} else if ver == 0 {
					tp.tfdtOffset = bodyStart
					tp.tfdtVer = 0
					tp.tfdtVal = uint64(binary.BigEndian.Uint32(body[4:8]))
					hasTFDT = true
				}
			}
		case "trun":
			if len(body) >= 8 {
				ver := body[0]
				flags := binary.BigEndian.Uint32(body[0:4]) & 0x00FFFFFF
				sampleCount := binary.BigEndian.Uint32(body[4:8])
				if sampleCount > 0 && (flags&0x000800) != 0 {
					off := 8
					if (flags & 0x000001) != 0 {
						off += 4 // data_offset
					}
					if (flags & 0x000004) != 0 {
						off += 4 // first_sample_flags
					}
					if (flags & 0x000100) != 0 {
						off += 4 // sample_duration
					}
					if (flags & 0x000200) != 0 {
						off += 4 // sample_size
					}
					if (flags & 0x000400) != 0 {
						off += 4 // sample_flags
					}
					if off+4 <= len(body) {
						rawCTO := binary.BigEndian.Uint32(body[off : off+4])
						if ver == 1 {
							tp.firstCTO = int64(int32(rawCTO))
						} else {
							tp.firstCTO = int64(rawCTO)
						}
					}
				}
			}
		}
		pos = bodyEnd
	}
	return tp, hasTFHD && hasTFDT
}

// rebaseFMP4MoofTFDT subtracts originSec (in each track's timescale) from every
// traf's tfdt field in place without changing moof's byte size (preserving trun data_offset).
func rebaseFMP4MoofTFDT(moof []byte, info fmp4MoofInfo, tracks map[uint32]fmp4TrackInfo, originSec float64) {
	if originSec <= 0 {
		return
	}
	for _, tp := range info.trafs {
		tr, ok := tracks[tp.trackID]
		if !ok || tr.timescale == 0 {
			continue
		}
		delta := uint64(math.Round(originSec * float64(tr.timescale)))
		var rebased uint64
		if tp.tfdtVal > delta {
			rebased = tp.tfdtVal - delta
		}
		if tp.tfdtVer == 1 {
			binary.BigEndian.PutUint64(moof[tp.tfdtOffset+4:tp.tfdtOffset+12], rebased)
		} else {
			binary.BigEndian.PutUint32(moof[tp.tfdtOffset+4:tp.tfdtOffset+8], uint32(rebased))
		}
	}
}

func discardFMP4Body(r io.Reader, bodySize int64) error {
	if bodySize < 0 {
		_, err := io.Copy(io.Discard, r)
		return err
	}
	_, err := io.CopyN(io.Discard, r, bodySize)
	return err
}

// segmentRemuxFMP4Stream reads a fragmented MP4 stream produced by FFmpeg
// (-f mp4 -movflags +frag_keyframe+empty_moov+default_base_moof+negative_cts_offsets+delay_moov+frag_discont+skip_trailer)
// and writes init.mp4 + keyframe-aligned seg_%05d.m4s files matching plan.
//
// Pre-seek GOPs before plan.Segments[startSeg].StartSec are discarded without
// buffering mdat in RAM, and tfdt timestamps are rebased against a session-wide
// originSec so segments produced by initial playback and seek restarts splice seamlessly.
func segmentRemuxFMP4Stream(
	ctx context.Context,
	src io.Reader,
	outDir string,
	plan *RemuxSegmentPlan,
	startSeg int,
	getOrSetOrigin func(candidate float64) float64,
) error {
	if plan == nil || len(plan.Segments) == 0 || startSeg < 0 || startSeg >= len(plan.Segments) {
		return fmt.Errorf("invalid remux segment plan or start segment %d", startSeg)
	}

	br := bufio.NewReaderSize(src, 256*1024)
	runTag := time.Now().UnixNano()
	copyBuf := make([]byte, 32*1024)

	var (
		initBuf      []byte
		initWritten  bool
		tracks       map[uint32]fmp4TrackInfo
		videoTrackID uint32

		started   bool
		originSec float64
		curSegIdx = startSeg
		segFile   *os.File
		segTmp    string
		segFinal  string
	)

	abortCurrent := func() {
		if segFile != nil {
			_ = segFile.Close()
			segFile = nil
		}
		if segTmp != "" {
			_ = os.Remove(segTmp)
			segTmp = ""
			segFinal = ""
		}
	}
	defer abortCurrent()

	commitCurrent := func() error {
		if segFile == nil {
			return nil
		}
		f := segFile
		tmp := segTmp
		dst := segFinal
		segFile = nil
		segTmp = ""
		segFinal = ""
		if err := f.Close(); err != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("close segment %s: %w", filepath.Base(dst), err)
		}
		if err := os.Rename(tmp, dst); err != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("commit segment %s: %w", filepath.Base(dst), err)
		}
		return nil
	}

	openSegment := func(idx int) error {
		dst := filepath.Join(outDir, fmt.Sprintf("seg_%05d.m4s", idx))
		tmp := fmt.Sprintf("%s.%d.tmp", dst, runTag)
		f, err := os.Create(tmp)
		if err != nil {
			return fmt.Errorf("create segment %s: %w", filepath.Base(dst), err)
		}
		segFile = f
		segTmp = tmp
		segFinal = dst
		return nil
	}

	writeInitOnce := func() error {
		if initWritten || len(initBuf) == 0 {
			return nil
		}
		initPath := filepath.Join(outDir, "init.mp4")
		if info, err := os.Stat(initPath); err == nil && info.Size() > 0 {
			initWritten = true
			return nil
		}
		tmp := fmt.Sprintf("%s.%d.tmp", initPath, runTag)
		if err := os.WriteFile(tmp, initBuf, 0o640); err != nil {
			return fmt.Errorf("write init.mp4: %w", err)
		}
		if err := os.Rename(tmp, initPath); err != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("commit init.mp4: %w", err)
		}
		initWritten = true
		return nil
	}

	var pendingMoof []byte
	var pendingInfo fmp4MoofInfo
	hasPendingMoof := false

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		hdr, err := readFMP4BoxHeader(br)
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return fmt.Errorf("read fmp4 box header: %w", err)
		}

		switch hdr.typ {
		case "ftyp":
			if hdr.bodySize < 0 || hdr.bodySize > 4096 {
				return fmt.Errorf("invalid ftyp box size %d", hdr.bodySize)
			}
			box := make([]byte, len(hdr.raw)+int(hdr.bodySize))
			copy(box, hdr.raw)
			if _, err := io.ReadFull(br, box[len(hdr.raw):]); err != nil {
				return fmt.Errorf("read ftyp body: %w", err)
			}
			if !initWritten {
				initBuf = append(initBuf, box...)
			}

		case "moov":
			if hdr.bodySize < 0 || hdr.bodySize > maxFMP4MoovSize {
				return fmt.Errorf("invalid moov box size %d", hdr.bodySize)
			}
			box := make([]byte, len(hdr.raw)+int(hdr.bodySize))
			copy(box, hdr.raw)
			if _, err := io.ReadFull(br, box[len(hdr.raw):]); err != nil {
				return fmt.Errorf("read moov body: %w", err)
			}
			tracks, videoTrackID = parseFMP4MoovTracks(box[len(hdr.raw):])
			if !initWritten {
				initBuf = append(initBuf, box...)
				if err := writeInitOnce(); err != nil {
					return err
				}
			}

		case "moof":
			if hdr.bodySize < 0 || hdr.bodySize > maxFMP4MoofSize {
				return fmt.Errorf("invalid moof box size %d", hdr.bodySize)
			}
			moofBuf := make([]byte, len(hdr.raw)+int(hdr.bodySize))
			copy(moofBuf, hdr.raw)
			if _, err := io.ReadFull(br, moofBuf[len(hdr.raw):]); err != nil {
				return fmt.Errorf("read moof body: %w", err)
			}
			pendingMoof = moofBuf
			pendingInfo = parseFMP4Moof(moofBuf, len(hdr.raw), tracks, videoTrackID)
			hasPendingMoof = true

		case "mdat":
			if !hasPendingMoof {
				if err := discardFMP4Body(br, hdr.bodySize); err != nil {
					return fmt.Errorf("discard orphan mdat: %w", err)
				}
				continue
			}
			moofBuf := pendingMoof
			moofInfo := pendingInfo
			pendingMoof = nil
			hasPendingMoof = false

			keep := false
			if !started {
				targetStart := plan.Segments[startSeg].StartSec
				if moofInfo.hasVideo && moofInfo.videoPTSSec >= targetStart-remuxKeyframeMatchToleranceSec {
					started = true
					candidateOrigin := plan.SessionStartSec + remuxTimestampPadSec
					if moofInfo.hasMinTFDT {
						candidateOrigin = moofInfo.minTFDTSec
					}
					if getOrSetOrigin != nil {
						originSec = getOrSetOrigin(candidateOrigin)
					} else {
						originSec = candidateOrigin
					}
					// If FFmpeg somehow started past startSeg+1 (e.g. missing keyframe),
					// still align to the matching segment boundary if one exists.
					for curSegIdx+1 < len(plan.Segments) &&
						moofInfo.videoPTSSec >= plan.Segments[curSegIdx+1].StartSec-remuxKeyframeMatchToleranceSec {
						curSegIdx++
					}
					if err := openSegment(curSegIdx); err != nil {
						return err
					}
					keep = true
				}
			} else {
				if moofInfo.hasVideo {
					for curSegIdx+1 < len(plan.Segments) &&
						moofInfo.videoPTSSec >= plan.Segments[curSegIdx+1].StartSec-remuxKeyframeMatchToleranceSec {
						if err := commitCurrent(); err != nil {
							return err
						}
						curSegIdx++
					}
				}
				if segFile == nil {
					if err := openSegment(curSegIdx); err != nil {
						return err
					}
				}
				keep = true
			}

			if !keep {
				if err := discardFMP4Body(br, hdr.bodySize); err != nil {
					return fmt.Errorf("discard pre-seek mdat: %w", err)
				}
				continue
			}

			rebaseFMP4MoofTFDT(moofBuf, moofInfo, tracks, originSec)
			if _, err := segFile.Write(moofBuf); err != nil {
				return fmt.Errorf("write moof: %w", err)
			}
			if _, err := segFile.Write(hdr.raw); err != nil {
				return fmt.Errorf("write mdat header: %w", err)
			}
			if hdr.bodySize < 0 {
				if _, err := io.CopyBuffer(segFile, br, copyBuf); err != nil {
					return fmt.Errorf("copy mdat to eof: %w", err)
				}
			} else if hdr.bodySize > 0 {
				if _, err := io.CopyBuffer(segFile, io.LimitReader(br, hdr.bodySize), copyBuf); err != nil {
					return fmt.Errorf("copy mdat body: %w", err)
				}
			}

		default:
			if err := discardFMP4Body(br, hdr.bodySize); err != nil {
				return fmt.Errorf("skip box %q: %w", hdr.typ, err)
			}
		}
	}

	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err := commitCurrent(); err != nil {
		return err
	}
	return nil
}
