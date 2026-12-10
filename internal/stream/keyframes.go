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
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// remuxTimestampPadSec shifts FFmpeg's muxer input timestamps forward by a fixed
	// +1.0s when using -copyts + -movflags +frag_discont so negative B-frame DTS or AAC
	// priming offsets (e.g. -83ms or -21ms) never underflow unsigned fMP4 tfdt fields.
	// The Go fMP4 segmenter subtracts this pad when matching planned keyframe boundaries
	// and rebases tfdt relative to the first kept fragment's origin.
	remuxTimestampPadSec = 1.0

	// remuxKeyframeMatchToleranceSec tolerates sub-frame rounding differences between
	// container index timestamps (e.g. MKV 1ms TimestampScale) and fMP4 tfdt+cto PTS.
	// 15ms is below a single 60fps frame (16.6ms) yet well above container rounding noise.
	remuxKeyframeMatchToleranceSec = 0.015

	// maxRemuxSegmentDurationSec rejects broken/incomplete keyframe indices whose gaps
	// would produce impractically long HLS segments (falling back to EVENT playlists).
	maxRemuxSegmentDurationSec = 120.0

	keyframeCacheMaxEntries = 256
	ffprobeKeyframeTimeout  = 2 * time.Second
)

// KeyframeIndex holds sorted video keyframe presentation timestamps (seconds) in the
// source container's native timeline, along with the container's baseline start time.
type KeyframeIndex struct {
	KeyframesSec []float64
	StartSec     float64
}

// RemuxSegment describes one planned fMP4 HLS segment aligned to source keyframes.
type RemuxSegment struct {
	Index    int
	StartSec float64 // source container PTS of starting keyframe
	EndSec   float64 // source container PTS of next segment's start (or media end)
	Duration float64 // EndSec - StartSec in seconds (written to #EXTINF)
}

// RemuxSegmentPlan defines the deterministic VOD HLS segment layout for a remux session.
type RemuxSegmentPlan struct {
	FileStartSec    float64        // container stream start offset (used to compute relative -ss)
	SessionStartSec float64        // Segments[0].StartSec (snapped start keyframe in source timeline)
	Segments        []RemuxSegment // non-empty
	TargetDuration  int            // RFC 8216 #EXT-X-TARGETDURATION (>= ceil(max duration))
}

// SessionStartOffsetMS returns the snapped session start position in milliseconds
// relative to the start of the media file (for PlaybackPlan.ResumePositionMS).
func (p *RemuxSegmentPlan) SessionStartOffsetMS() int64 {
	if p == nil {
		return 0
	}
	delta := p.SessionStartSec - p.FileStartSec
	if delta <= 0 {
		return 0
	}
	return int64(math.Round(delta * 1000.0))
}

// SeekTargetSec returns the relative -ss offset (in seconds, relative to FileStartSec)
// to pass to FFmpeg before -i so it seeks at or slightly before Segments[segIdx].StartSec
// without ever overshooting the target keyframe.
func (p *RemuxSegmentPlan) SeekTargetSec(segIdx int) float64 {
	if p == nil || segIdx < 0 || segIdx >= len(p.Segments) {
		return 0
	}
	rel := p.Segments[segIdx].StartSec - p.FileStartSec
	if rel <= 0.005 {
		return 0
	}
	// Back off by 5ms so container demuxers (MP4/MKV) never overshoot due to
	// floating-point or timescale rounding; the fMP4 segmenter discards any
	// preceding GOP cleanly by inspecting moof tfdt+cto.
	return rel - 0.005
}

// buildRemuxSegmentPlan validates idx against durationMS and groups keyframes from
// startPositionMS onward into deterministic HLS segments of at least minSegSec seconds.
func buildRemuxSegmentPlan(idx KeyframeIndex, durationMS int64, startPositionMS int64, minSegSec float64) (*RemuxSegmentPlan, bool) {
	if len(idx.KeyframesSec) == 0 || durationMS <= 0 {
		return nil, false
	}
	if minSegSec <= 0 {
		minSegSec = float64(hlsSegmentSeconds)
	}

	kfs := idx.KeyframesSec
	fileStart := idx.StartSec
	if fileStart < 0 {
		fileStart = 0
	}
	totalDurationSec := float64(durationMS) / 1000.0
	totalEndSec := fileStart + totalDurationSec

	// Reject incomplete/truncated indices (e.g. MKV Cues that stop partway through a movie).
	if totalDurationSec > 30.0 && len(kfs) < 2 {
		return nil, false
	}
	lastKF := kfs[len(kfs)-1]
	if lastKF > totalEndSec+5.0 {
		return nil, false
	}
	maxTailGap := math.Max(60.0, totalDurationSec*0.25)
	if totalEndSec-lastKF > maxTailGap {
		return nil, false
	}

	// Snap requested start position to the last keyframe at or before reqAbsSec (+50ms tolerance).
	startIdx := 0
	if startPositionMS > 0 {
		reqAbsSec := fileStart + float64(startPositionMS)/1000.0
		if reqAbsSec >= totalEndSec-0.05 {
			return nil, false
		}
		for i, kf := range kfs {
			if kf <= reqAbsSec+0.050 {
				startIdx = i
			} else {
				break
			}
		}
	}

	segs := make([]RemuxSegment, 0, max(1, int(totalDurationSec/minSegSec)+2))
	curStart := kfs[startIdx]
	for i := startIdx + 1; i < len(kfs); i++ {
		kf := kfs[i]
		if kf >= totalEndSec-0.050 {
			break
		}
		if kf-curStart >= minSegSec-0.001 {
			segs = append(segs, RemuxSegment{
				Index:    len(segs),
				StartSec: curStart,
				EndSec:   kf,
				Duration: kf - curStart,
			})
			curStart = kf
		}
	}

	// Emit trailing segment covering [curStart, totalEndSec].
	lastDur := totalEndSec - curStart
	if lastDur < 0.050 && len(segs) > 0 {
		segs[len(segs)-1].EndSec = totalEndSec
		segs[len(segs)-1].Duration = totalEndSec - segs[len(segs)-1].StartSec
	} else {
		if lastDur < 0.1 {
			lastDur = 0.1
			totalEndSec = curStart + lastDur
		}
		segs = append(segs, RemuxSegment{
			Index:    len(segs),
			StartSec: curStart,
			EndSec:   totalEndSec,
			Duration: lastDur,
		})
	}

	maxDur := 0.0
	for _, s := range segs {
		if s.Duration <= 0 || s.Duration > maxRemuxSegmentDurationSec {
			return nil, false
		}
		if s.Duration > maxDur {
			maxDur = s.Duration
		}
	}

	targetDur := int(math.Ceil(maxDur))
	if targetDur < 1 {
		targetDur = 1
	}

	return &RemuxSegmentPlan{
		FileStartSec:    fileStart,
		SessionStartSec: segs[0].StartSec,
		Segments:        segs,
		TargetDuration:  targetDur,
	}, true
}

// buildRemuxVODPlaylist generates an RFC 8216 VOD HLS media playlist whose #EXTINF
// durations and #EXT-X-TARGETDURATION match the file's real keyframe segment boundaries.
func buildRemuxVODPlaylist(plan *RemuxSegmentPlan) string {
	var b strings.Builder
	b.Grow(256 + len(plan.Segments)*36)
	b.WriteString("#EXTM3U\n")
	b.WriteString("#EXT-X-VERSION:7\n")
	fmt.Fprintf(&b, "#EXT-X-TARGETDURATION:%d\n", plan.TargetDuration)
	b.WriteString("#EXT-X-MEDIA-SEQUENCE:0\n")
	b.WriteString("#EXT-X-PLAYLIST-TYPE:VOD\n")
	b.WriteString("#EXT-X-INDEPENDENT-SEGMENTS\n")
	b.WriteString("#EXT-X-MAP:URI=\"init.mp4\"\n")
	for _, seg := range plan.Segments {
		fmt.Fprintf(&b, "#EXTINF:%.6f,\nseg_%05d.m4s\n", seg.Duration, seg.Index)
	}
	b.WriteString("#EXT-X-ENDLIST\n")
	return b.String()
}

// --- Thread-safe in-memory keyframe index cache with singleflight ---

type keyframeCacheKey struct {
	path  string
	size  int64
	mtime int64
}

type keyframeCacheEntry struct {
	idx      KeyframeIndex
	ok       bool
	accessed time.Time
}

type keyframeFlight struct {
	done chan struct{}
	idx  KeyframeIndex
	ok   bool
}

type keyframeCache struct {
	mu      sync.Mutex
	entries map[keyframeCacheKey]keyframeCacheEntry
	flights map[keyframeCacheKey]*keyframeFlight
}

func newKeyframeCache() *keyframeCache {
	return &keyframeCache{
		entries: make(map[keyframeCacheKey]keyframeCacheEntry),
		flights: make(map[keyframeCacheKey]*keyframeFlight),
	}
}

func (c *keyframeCache) getOrLoad(ctx context.Context, path string, loader func(context.Context, string) (KeyframeIndex, bool)) (KeyframeIndex, bool) {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return KeyframeIndex{}, false
	}
	key := keyframeCacheKey{
		path:  path,
		size:  info.Size(),
		mtime: info.ModTime().UnixNano(),
	}

	c.mu.Lock()
	if ent, ok := c.entries[key]; ok {
		ent.accessed = time.Now()
		c.entries[key] = ent
		c.mu.Unlock()
		return ent.idx, ent.ok
	}
	if flight, ok := c.flights[key]; ok {
		c.mu.Unlock()
		select {
		case <-ctx.Done():
			return KeyframeIndex{}, false
		case <-flight.done:
			return flight.idx, flight.ok
		}
	}
	flight := &keyframeFlight{done: make(chan struct{})}
	c.flights[key] = flight
	c.mu.Unlock()

	idx, ok := loader(ctx, path)
	flight.idx = idx
	flight.ok = ok

	c.mu.Lock()
	delete(c.flights, key)
	if ctx.Err() == nil {
		if len(c.entries) >= keyframeCacheMaxEntries {
			c.evictOldestLocked()
		}
		c.entries[key] = keyframeCacheEntry{
			idx:      idx,
			ok:       ok,
			accessed: time.Now(),
		}
	}
	c.mu.Unlock()
	close(flight.done)
	return idx, ok
}

func (c *keyframeCache) evictOldestLocked() {
	var oldestKey keyframeCacheKey
	var oldestTime time.Time
	first := true
	for k, v := range c.entries {
		if first || v.accessed.Before(oldestTime) {
			oldestKey = k
			oldestTime = v.accessed
			first = false
		}
	}
	if !first {
		delete(c.entries, oldestKey)
	}
}

// ResolveKeyframes extracts (and caches) video keyframe timestamps for inputPath.
// It uses fast pure-Go container index parsers for MKV/WebM (Cues) and MP4/M4V/MOV
// (stss+stts+ctts+elst), falling back to a bounded ffprobe scan for other formats.
func (t *Transcoder) ResolveKeyframes(ctx context.Context, inputPath string) (KeyframeIndex, bool) {
	if t == nil || !filepath.IsAbs(inputPath) {
		return KeyframeIndex{}, false
	}
	if t.kfCache == nil {
		return extractKeyframes(ctx, t.ffprobeBin, inputPath)
	}
	return t.kfCache.getOrLoad(ctx, inputPath, func(loadCtx context.Context, p string) (KeyframeIndex, bool) {
		return extractKeyframes(loadCtx, t.ffprobeBin, p)
	})
}

func extractKeyframes(ctx context.Context, ffprobeBin, inputPath string) (KeyframeIndex, bool) {
	f, err := os.Open(inputPath)
	if err == nil {
		var hdr [12]byte
		n, _ := io.ReadFull(f, hdr[:])
		if _, seekErr := f.Seek(0, io.SeekStart); seekErr == nil && n >= 8 {
			// EBML magic: 0x1A 0x45 0xDF 0xA3 (MKV / WebM)
			if hdr[0] == 0x1A && hdr[1] == 0x45 && hdr[2] == 0xDF && hdr[3] == 0xA3 {
				if idx, ok := parseMKVKeyframes(f); ok {
					_ = f.Close()
					return idx, true
				}
			} else if isISOBMFFHeader(hdr[:n]) {
				// ISO BMFF (MP4 / M4V / MOV)
				if idx, ok := parseMP4Keyframes(f); ok {
					_ = f.Close()
					return idx, true
				}
			}
		}
		_ = f.Close()
	}

	// Fallback for unindexed containers (e.g. MPEG-TS, AVI, or MKV without Cues):
	// bounded ffprobe scan so small files still work without stalling huge files.
	if ffprobeBin != "" {
		return probeKeyframesFFprobe(ctx, ffprobeBin, inputPath)
	}
	return KeyframeIndex{}, false
}

func isISOBMFFHeader(hdr []byte) bool {
	if len(hdr) < 8 {
		return false
	}
	boxType := string(hdr[4:8])
	switch boxType {
	case "ftyp", "moov", "mdat", "free", "wide", "skip", "pnot":
		return true
	}
	return false
}

func normalizeKeyframes(raw []float64) (KeyframeIndex, bool) {
	if len(raw) == 0 {
		return KeyframeIndex{}, false
	}
	sort.Float64s(raw)
	out := make([]float64, 0, len(raw))
	for _, ts := range raw {
		if math.IsNaN(ts) || math.IsInf(ts, 0) || ts < -0.5 {
			continue
		}
		if ts < 0 {
			ts = 0
		}
		if len(out) > 0 && ts-out[len(out)-1] < 0.001 {
			continue
		}
		out = append(out, ts)
	}
	if len(out) == 0 {
		return KeyframeIndex{}, false
	}
	return KeyframeIndex{
		KeyframesSec: out,
		StartSec:     out[0],
	}, true
}

// --- Pure-Go MKV / WebM EBML Cues parser ---

const (
	ebmlIDHeader           = 0x1A45DFA3
	ebmlIDSegment          = 0x18538067
	ebmlIDSeekHead         = 0x114D9B74
	ebmlIDSeek             = 0x4DBB
	ebmlIDSeekID           = 0x53AB
	ebmlIDSeekPosition     = 0x53AC
	ebmlIDInfo             = 0x1549A966
	ebmlIDTimestampScale   = 0x2AD7B1
	ebmlIDTracks           = 0x1654AE6B
	ebmlIDTrackEntry       = 0xAE
	ebmlIDTrackNumber      = 0xD7
	ebmlIDTrackType        = 0x83
	ebmlIDCluster          = 0x1F43B675
	ebmlIDCues             = 0x1C53BB6B
	ebmlIDCuePoint         = 0xBB
	ebmlIDCueTime          = 0xB3
	ebmlIDCueTrackPos      = 0xB7
	ebmlIDCueTrack         = 0xF7
	ebmlUnknownSize        = ^uint64(0)
	maxMKVMetadataElemSize = 32 * 1024 * 1024 // 32 MiB cap for Info/Tracks/Cues/SeekHead
)

func parseMKVKeyframes(rs io.ReadSeeker) (KeyframeIndex, bool) {
	fileSize, err := rs.Seek(0, io.SeekEnd)
	if err != nil || fileSize < 16 {
		return KeyframeIndex{}, false
	}
	if _, err := rs.Seek(0, io.SeekStart); err != nil {
		return KeyframeIndex{}, false
	}

	// Read EBML header.
	id, size, err := readEBMLElementHeader(rs)
	if err != nil || id != ebmlIDHeader || size == ebmlUnknownSize {
		return KeyframeIndex{}, false
	}
	if _, err := rs.Seek(int64(size), io.SeekCurrent); err != nil {
		return KeyframeIndex{}, false
	}

	// Read Segment header.
	segID, segSize, err := readEBMLElementHeader(rs)
	if err != nil || segID != ebmlIDSegment {
		return KeyframeIndex{}, false
	}
	segDataStart, err := rs.Seek(0, io.SeekCurrent)
	if err != nil {
		return KeyframeIndex{}, false
	}
	segDataEnd := fileSize
	if segSize != ebmlUnknownSize && segDataStart+int64(segSize) < segDataEnd {
		segDataEnd = segDataStart + int64(segSize)
	}

	var (
		timestampScale uint64 = 1_000_000 // default 1ms per Matroska spec
		hasInfo        bool
		videoTrackNum  uint64
		hasTracks      bool
		cuesOffset     int64 = -1
		infoOffset     int64 = -1
		tracksOffset   int64 = -1
		seekHeads      []int64
		visitedSeek    = make(map[int64]bool)
		cueBytes       []byte
	)

	// Walk top-level Segment elements before the first Cluster to collect SeekHead/Info/Tracks/Cues.
	pos := segDataStart
	for pos < segDataEnd {
		if _, err := rs.Seek(pos, io.SeekStart); err != nil {
			break
		}
		eid, esize, err := readEBMLElementHeader(rs)
		if err != nil {
			break
		}
		dataPos, err := rs.Seek(0, io.SeekCurrent)
		if err != nil {
			break
		}
		if eid == ebmlIDCluster {
			break
		}
		if esize == ebmlUnknownSize {
			break
		}
		nextPos := dataPos + int64(esize)
		if nextPos > segDataEnd || nextPos <= pos {
			break
		}

		switch eid {
		case ebmlIDSeekHead:
			if esize <= maxMKVMetadataElemSize {
				buf := make([]byte, esize)
				if _, err := io.ReadFull(rs, buf); err == nil {
					visitedSeek[pos] = true
					shInfo, shTracks, shCues, shMore := parseMKVSeekHead(buf, segDataStart)
					if infoOffset < 0 && shInfo >= 0 {
						infoOffset = shInfo
					}
					if tracksOffset < 0 && shTracks >= 0 {
						tracksOffset = shTracks
					}
					if cuesOffset < 0 && shCues >= 0 {
						cuesOffset = shCues
					}
					seekHeads = append(seekHeads, shMore...)
				}
			}
		case ebmlIDInfo:
			if esize <= maxMKVMetadataElemSize {
				buf := make([]byte, esize)
				if _, err := io.ReadFull(rs, buf); err == nil {
					if ts, ok := parseMKVInfoTimestampScale(buf); ok {
						timestampScale = ts
					}
					hasInfo = true
				}
			}
		case ebmlIDTracks:
			if esize <= maxMKVMetadataElemSize {
				buf := make([]byte, esize)
				if _, err := io.ReadFull(rs, buf); err == nil {
					videoTrackNum = parseMKVFirstVideoTrack(buf)
					hasTracks = true
				}
			}
		case ebmlIDCues:
			if esize <= maxMKVMetadataElemSize {
				buf := make([]byte, esize)
				if _, err := io.ReadFull(rs, buf); err == nil {
					cueBytes = buf
				}
			}
		}
		pos = nextPos
	}

	// Follow any chained SeekHeads (e.g. mkvmerge secondary SeekHead at end of file).
	for i := 0; i < len(seekHeads) && i < 8; i++ {
		off := seekHeads[i]
		if off < segDataStart || off >= segDataEnd || visitedSeek[off] {
			continue
		}
		visitedSeek[off] = true
		buf, ok := readMKVElementAt(rs, off, segDataEnd, ebmlIDSeekHead)
		if !ok {
			continue
		}
		shInfo, shTracks, shCues, shMore := parseMKVSeekHead(buf, segDataStart)
		if infoOffset < 0 && shInfo >= 0 {
			infoOffset = shInfo
		}
		if tracksOffset < 0 && shTracks >= 0 {
			tracksOffset = shTracks
		}
		if cuesOffset < 0 && shCues >= 0 {
			cuesOffset = shCues
		}
		seekHeads = append(seekHeads, shMore...)
	}

	if !hasInfo && infoOffset >= segDataStart && infoOffset < segDataEnd {
		if buf, ok := readMKVElementAt(rs, infoOffset, segDataEnd, ebmlIDInfo); ok {
			if ts, ok := parseMKVInfoTimestampScale(buf); ok {
				timestampScale = ts
			}
		}
	}
	if !hasTracks && tracksOffset >= segDataStart && tracksOffset < segDataEnd {
		if buf, ok := readMKVElementAt(rs, tracksOffset, segDataEnd, ebmlIDTracks); ok {
			videoTrackNum = parseMKVFirstVideoTrack(buf)
		}
	}
	if cueBytes == nil && cuesOffset >= segDataStart && cuesOffset < segDataEnd {
		if buf, ok := readMKVElementAt(rs, cuesOffset, segDataEnd, ebmlIDCues); ok {
			cueBytes = buf
		}
	}
	if len(cueBytes) == 0 || timestampScale == 0 {
		return KeyframeIndex{}, false
	}

	raw := parseMKVCues(cueBytes, timestampScale, videoTrackNum)
	return normalizeKeyframes(raw)
}

func readMKVElementAt(rs io.ReadSeeker, offset, segDataEnd int64, wantID uint32) ([]byte, bool) {
	if _, err := rs.Seek(offset, io.SeekStart); err != nil {
		return nil, false
	}
	eid, esize, err := readEBMLElementHeader(rs)
	if err != nil || eid != wantID || esize == ebmlUnknownSize || esize > maxMKVMetadataElemSize {
		return nil, false
	}
	cur, err := rs.Seek(0, io.SeekCurrent)
	if err != nil || cur+int64(esize) > segDataEnd {
		return nil, false
	}
	buf := make([]byte, esize)
	if _, err := io.ReadFull(rs, buf); err != nil {
		return nil, false
	}
	return buf, true
}

func readEBMLElementHeader(r io.Reader) (uint32, uint64, error) {
	id, _, err := readEBMLVint(r, false)
	if err != nil {
		return 0, 0, err
	}
	size, width, err := readEBMLVint(r, true)
	if err != nil {
		return 0, 0, err
	}
	// All data bits 1 represents unknown/streaming size in EBML.
	allOnes := (uint64(1) << (7 * width)) - 1
	if size == allOnes {
		size = ebmlUnknownSize
	}
	return uint32(id), size, nil
}

func readEBMLVint(r io.Reader, maskLeadingBit bool) (uint64, uint, error) {
	var first [1]byte
	if _, err := io.ReadFull(r, first[:]); err != nil {
		return 0, 0, err
	}
	b := first[0]
	if b == 0 {
		return 0, 0, errors.New("invalid ebml vint")
	}
	var width uint = 1
	mask := byte(0x80)
	for b&mask == 0 {
		width++
		mask >>= 1
		if width > 8 {
			return 0, 0, errors.New("ebml vint too wide")
		}
	}
	var val uint64
	if maskLeadingBit {
		val = uint64(b &^ mask)
	} else {
		val = uint64(b)
	}
	if width > 1 {
		var rest [7]byte
		if _, err := io.ReadFull(r, rest[:width-1]); err != nil {
			return 0, 0, err
		}
		for i := uint(0); i < width-1; i++ {
			val = (val << 8) | uint64(rest[i])
		}
	}
	return val, width, nil
}

func decodeEBMLVintBytes(data []byte, maskLeadingBit bool) (uint64, int, bool) {
	if len(data) == 0 || data[0] == 0 {
		return 0, 0, false
	}
	b := data[0]
	width := 1
	mask := byte(0x80)
	for b&mask == 0 {
		width++
		mask >>= 1
		if width > 8 || width > len(data) {
			return 0, 0, false
		}
	}
	if width > len(data) {
		return 0, 0, false
	}
	var val uint64
	if maskLeadingBit {
		val = uint64(b &^ mask)
	} else {
		val = uint64(b)
	}
	for i := 1; i < width; i++ {
		val = (val << 8) | uint64(data[i])
	}
	return val, width, true
}

func iterEBMLElements(data []byte, fn func(id uint32, body []byte)) {
	pos := 0
	for pos < len(data) {
		id, n1, ok := decodeEBMLVintBytes(data[pos:], false)
		if !ok {
			return
		}
		pos += n1
		sz, n2, ok := decodeEBMLVintBytes(data[pos:], true)
		if !ok {
			return
		}
		pos += n2
		if sz > uint64(len(data)-pos) {
			return
		}
		fn(uint32(id), data[pos:pos+int(sz)])
		pos += int(sz)
	}
}

func decodeEBMLUint(b []byte) uint64 {
	var v uint64
	for _, x := range b {
		v = (v << 8) | uint64(x)
	}
	return v
}

func parseMKVSeekHead(data []byte, segDataStart int64) (infoOff, tracksOff, cuesOff int64, moreSeekHeads []int64) {
	infoOff, tracksOff, cuesOff = -1, -1, -1
	iterEBMLElements(data, func(id uint32, body []byte) {
		if id != ebmlIDSeek {
			return
		}
		var targetID uint32
		var relPos uint64
		var hasID, hasPos bool
		iterEBMLElements(body, func(cid uint32, cbody []byte) {
			switch cid {
			case ebmlIDSeekID:
				if len(cbody) > 0 && len(cbody) <= 4 {
					targetID = uint32(decodeEBMLUint(cbody))
					hasID = true
				}
			case ebmlIDSeekPosition:
				relPos = decodeEBMLUint(cbody)
				hasPos = true
			}
		})
		if !hasID || !hasPos {
			return
		}
		absOff := segDataStart + int64(relPos)
		switch targetID {
		case ebmlIDInfo:
			if infoOff < 0 {
				infoOff = absOff
			}
		case ebmlIDTracks:
			if tracksOff < 0 {
				tracksOff = absOff
			}
		case ebmlIDCues:
			if cuesOff < 0 {
				cuesOff = absOff
			}
		case ebmlIDSeekHead:
			moreSeekHeads = append(moreSeekHeads, absOff)
		}
	})
	return infoOff, tracksOff, cuesOff, moreSeekHeads
}

func parseMKVInfoTimestampScale(data []byte) (uint64, bool) {
	var scale uint64
	var found bool
	iterEBMLElements(data, func(id uint32, body []byte) {
		if id == ebmlIDTimestampScale && len(body) > 0 && len(body) <= 8 {
			scale = decodeEBMLUint(body)
			found = scale > 0
		}
	})
	return scale, found
}

func parseMKVFirstVideoTrack(data []byte) uint64 {
	var videoNum uint64
	iterEBMLElements(data, func(id uint32, body []byte) {
		if id != ebmlIDTrackEntry || videoNum != 0 {
			return
		}
		var num, ttype uint64
		iterEBMLElements(body, func(cid uint32, cbody []byte) {
			switch cid {
			case ebmlIDTrackNumber:
				num = decodeEBMLUint(cbody)
			case ebmlIDTrackType:
				ttype = decodeEBMLUint(cbody)
			}
		})
		if ttype == 1 && num > 0 {
			videoNum = num
		}
	})
	return videoNum
}

func parseMKVCues(data []byte, timestampScale, videoTrackNum uint64) []float64 {
	var timestamps []float64
	iterEBMLElements(data, func(id uint32, body []byte) {
		if id != ebmlIDCuePoint {
			return
		}
		var cueTime uint64
		var hasTime bool
		matchedTrack := videoTrackNum == 0
		iterEBMLElements(body, func(cid uint32, cbody []byte) {
			switch cid {
			case ebmlIDCueTime:
				cueTime = decodeEBMLUint(cbody)
				hasTime = true
			case ebmlIDCueTrackPos:
				if videoTrackNum == 0 {
					return
				}
				iterEBMLElements(cbody, func(pid uint32, pbody []byte) {
					if pid == ebmlIDCueTrack && decodeEBMLUint(pbody) == videoTrackNum {
						matchedTrack = true
					}
				})
			}
		})
		if hasTime && matchedTrack {
			sec := float64(cueTime) * float64(timestampScale) / 1e9
			timestamps = append(timestamps, sec)
		}
	})
	return timestamps
}

// --- Pure-Go MP4 / M4V / MOV moov/stss/stts/ctts/elst parser ---

const maxMP4MoovSize = 64 * 1024 * 1024 // 64 MiB cap for moov atom

func parseMP4Keyframes(rs io.ReadSeeker) (KeyframeIndex, bool) {
	fileSize, err := rs.Seek(0, io.SeekEnd)
	if err != nil || fileSize < 16 {
		return KeyframeIndex{}, false
	}
	if _, err := rs.Seek(0, io.SeekStart); err != nil {
		return KeyframeIndex{}, false
	}

	// Scan top-level boxes, seeking past mdat, until we find moov.
	var moovData []byte
	pos := int64(0)
	for pos+8 <= fileSize {
		if _, err := rs.Seek(pos, io.SeekStart); err != nil {
			return KeyframeIndex{}, false
		}
		var hdr [16]byte
		if _, err := io.ReadFull(rs, hdr[:8]); err != nil {
			return KeyframeIndex{}, false
		}
		sz := uint64(binary.BigEndian.Uint32(hdr[0:4]))
		boxType := string(hdr[4:8])
		hdrLen := int64(8)
		if sz == 1 {
			if _, err := io.ReadFull(rs, hdr[8:16]); err != nil {
				return KeyframeIndex{}, false
			}
			sz = binary.BigEndian.Uint64(hdr[8:16])
			hdrLen = 16
		} else if sz == 0 {
			sz = uint64(fileSize - pos)
		}
		if sz < uint64(hdrLen) || pos+int64(sz) > fileSize {
			return KeyframeIndex{}, false
		}
		if boxType == "moov" {
			bodyLen := int64(sz) - hdrLen
			if bodyLen <= 0 || bodyLen > maxMP4MoovSize {
				return KeyframeIndex{}, false
			}
			moovData = make([]byte, bodyLen)
			if _, err := io.ReadFull(rs, moovData); err != nil {
				return KeyframeIndex{}, false
			}
			break
		}
		pos += int64(sz)
	}
	if len(moovData) == 0 {
		return KeyframeIndex{}, false
	}

	var mvhdTimescale uint32
	iterMP4Boxes(moovData, func(typ string, body []byte) {
		if typ == "mvhd" {
			mvhdTimescale = parseMP4HeaderTimescale(body)
		}
	})

	var (
		result   KeyframeIndex
		found    bool
		fallback KeyframeIndex
		hasFB    bool
	)
	iterMP4Boxes(moovData, func(typ string, body []byte) {
		if typ != "trak" || found {
			return
		}
		if idx, ok := parseMP4VideoTrakKeyframes(body, mvhdTimescale); ok {
			if len(idx.KeyframesSec) > 1 {
				result = idx
				found = true
			} else if !hasFB {
				fallback = idx
				hasFB = true
			}
		}
	})
	if found {
		return result, true
	}
	return fallback, hasFB
}

func iterMP4Boxes(data []byte, fn func(typ string, body []byte)) {
	pos := 0
	for pos+8 <= len(data) {
		sz := uint64(binary.BigEndian.Uint32(data[pos : pos+4]))
		typ := string(data[pos+4 : pos+8])
		hdrLen := 8
		if sz == 1 {
			if pos+16 > len(data) {
				return
			}
			sz = binary.BigEndian.Uint64(data[pos+8 : pos+16])
			hdrLen = 16
		} else if sz == 0 {
			sz = uint64(len(data) - pos)
		}
		if sz < uint64(hdrLen) || sz > uint64(len(data)-pos) {
			return
		}
		fn(typ, data[pos+hdrLen:pos+int(sz)])
		pos += int(sz)
	}
}

func parseMP4HeaderTimescale(body []byte) uint32 {
	if len(body) < 16 {
		return 0
	}
	ver := body[0]
	if ver == 1 {
		if len(body) < 24 {
			return 0
		}
		return binary.BigEndian.Uint32(body[20:24])
	}
	return binary.BigEndian.Uint32(body[12:16])
}

func parseMP4VideoTrakKeyframes(trak []byte, mvhdTimescale uint32) (KeyframeIndex, bool) {
	var (
		isVideo    bool
		timescale  uint32
		sttsBody   []byte
		stssBody   []byte
		cttsBody   []byte
		hasSTSS    bool
		elstBody   []byte
		hasEDTS    bool
		hasBadElst bool
	)

	iterMP4Boxes(trak, func(typ string, body []byte) {
		switch typ {
		case "edts":
			hasEDTS = true
			iterMP4Boxes(body, func(etyp string, ebody []byte) {
				if etyp == "elst" {
					elstBody = ebody
				}
			})
		case "mdia":
			iterMP4Boxes(body, func(mtyp string, mbody []byte) {
				switch mtyp {
				case "mdhd":
					timescale = parseMP4HeaderTimescale(mbody)
				case "hdlr":
					if len(mbody) >= 12 && string(mbody[8:12]) == "vide" {
						isVideo = true
					}
				case "minf":
					iterMP4Boxes(mbody, func(ntyp string, nbody []byte) {
						if ntyp != "stbl" {
							return
						}
						iterMP4Boxes(nbody, func(styp string, sbody []byte) {
							switch styp {
							case "stts":
								sttsBody = sbody
							case "stss":
								stssBody = sbody
								hasSTSS = true
							case "ctts":
								cttsBody = sbody
							}
						})
					})
				}
			})
		}
	})

	if !isVideo || timescale == 0 || len(sttsBody) < 8 {
		return KeyframeIndex{}, false
	}

	// Parse optional single-segment edit list (common for B-frame delay compensation).
	var elstMediaTime int64
	var elstEmptyDurSec float64
	if hasEDTS && len(elstBody) >= 8 {
		ver := elstBody[0]
		entryCount := binary.BigEndian.Uint32(elstBody[4:8])
		nonEmptyCount := 0
		p := 8
		for i := uint32(0); i < entryCount; i++ {
			var segDur int64
			var mediaTime int64
			if ver == 1 {
				if p+20 > len(elstBody) {
					hasBadElst = true
					break
				}
				segDur = int64(binary.BigEndian.Uint64(elstBody[p : p+8]))
				mediaTime = int64(binary.BigEndian.Uint64(elstBody[p+8 : p+16]))
				p += 20
			} else {
				if p+12 > len(elstBody) {
					hasBadElst = true
					break
				}
				segDur = int64(binary.BigEndian.Uint32(elstBody[p : p+4]))
				mediaTime = int64(int32(binary.BigEndian.Uint32(elstBody[p+4 : p+8])))
				p += 12
			}
			if mediaTime == -1 {
				if mvhdTimescale > 0 && segDur > 0 {
					elstEmptyDurSec += float64(segDur) / float64(mvhdTimescale)
				}
			} else {
				nonEmptyCount++
				if nonEmptyCount > 1 {
					// Multi-cut edit lists shift timestamps mid-file; fall back cleanly.
					hasBadElst = true
					break
				}
				elstMediaTime = mediaTime
			}
		}
	}
	if hasBadElst {
		return KeyframeIndex{}, false
	}

	// Parse stts (run-length encoded sample durations).
	sttsCount := binary.BigEndian.Uint32(sttsBody[4:8])
	if uint64(sttsCount)*8+8 > uint64(len(sttsBody)) {
		return KeyframeIndex{}, false
	}

	// Parse stss (1-based sync sample numbers).
	var syncSet map[uint32]struct{}
	if hasSTSS {
		if len(stssBody) < 8 {
			return KeyframeIndex{}, false
		}
		cnt := binary.BigEndian.Uint32(stssBody[4:8])
		if cnt == 0 || uint64(cnt)*4+8 > uint64(len(stssBody)) {
			return KeyframeIndex{}, false
		}
		syncSet = make(map[uint32]struct{}, cnt)
		for i := uint32(0); i < cnt; i++ {
			off := 8 + int(i)*4
			syncSet[binary.BigEndian.Uint32(stssBody[off:off+4])] = struct{}{}
		}
	}

	// Walk stts (+ optional ctts in lockstep) to compute exact PTS of each sync sample.
	type cttsEntry struct {
		count  uint32
		offset int64
	}
	var cttsEntries []cttsEntry
	if len(cttsBody) >= 8 {
		cver := cttsBody[0]
		ccnt := binary.BigEndian.Uint32(cttsBody[4:8])
		if uint64(ccnt)*8+8 <= uint64(len(cttsBody)) {
			cttsEntries = make([]cttsEntry, ccnt)
			for i := uint32(0); i < ccnt; i++ {
				off := 8 + int(i)*8
				sc := binary.BigEndian.Uint32(cttsBody[off : off+4])
				var co int64
				if cver == 1 {
					co = int64(int32(binary.BigEndian.Uint32(cttsBody[off+4 : off+8])))
				} else {
					co = int64(binary.BigEndian.Uint32(cttsBody[off+4 : off+8]))
				}
				cttsEntries[i] = cttsEntry{count: sc, offset: co}
			}
		}
	}

	// Maintain a cursor into cttsEntries so overall work is O(samples_in_runs) with fast skipping.
	cttsIdx := 0
	cttsRem := uint32(0)
	var cttsCurOff int64
	if len(cttsEntries) > 0 {
		cttsRem = cttsEntries[0].count
		cttsCurOff = cttsEntries[0].offset
	}
	advanceCTTS := func(n uint32) int64 {
		// Returns composition offset for the current sample, then advances by n samples.
		cur := cttsCurOff
		for n > 0 && cttsIdx < len(cttsEntries) {
			if n < cttsRem {
				cttsRem -= n
				n = 0
			} else {
				n -= cttsRem
				cttsIdx++
				if cttsIdx < len(cttsEntries) {
					cttsRem = cttsEntries[cttsIdx].count
					cttsCurOff = cttsEntries[cttsIdx].offset
				} else {
					cttsRem = 0
					cttsCurOff = 0
				}
			}
		}
		return cur
	}

	// Sort sync sample indices so we can binary/linear jump across stts runs in O(stts + stss + ctts).
	var syncList []uint32
	if syncSet != nil {
		syncList = make([]uint32, 0, len(syncSet))
		for s := range syncSet {
			syncList = append(syncList, s)
		}
		sort.Slice(syncList, func(i, j int) bool { return syncList[i] < syncList[j] })
	}

	var keyframes []float64
	sampleNum := uint32(1)
	var dts int64
	syncPos := 0
	lastEmittedIntraSec := -10.0

	for i := uint32(0); i < sttsCount; i++ {
		off := 8 + int(i)*8
		sc := binary.BigEndian.Uint32(sttsBody[off : off+4])
		sd := int64(binary.BigEndian.Uint32(sttsBody[off+4 : off+8]))
		if sc == 0 {
			continue
		}
		runEnd := sampleNum + sc // exclusive

		if syncSet == nil {
			// Intra-only track (no stss box): every sample is a keyframe; emit at >= 0.5s intervals.
			for k := uint32(0); k < sc; k++ {
				cto := advanceCTTS(1)
				ptsSec := float64(dts+cto-elstMediaTime)/float64(timescale) + elstEmptyDurSec
				if len(keyframes) == 0 || ptsSec-lastEmittedIntraSec >= 0.5 {
					keyframes = append(keyframes, ptsSec)
					lastEmittedIntraSec = ptsSec
				}
				dts += sd
			}
			sampleNum = runEnd
			continue
		}

		// Jump directly to each sync sample falling in [sampleNum, runEnd).
		curSample := sampleNum
		for syncPos < len(syncList) && syncList[syncPos] < runEnd {
			target := syncList[syncPos]
			if target < curSample {
				syncPos++
				continue
			}
			if target > curSample {
				skip := target - curSample
				advanceCTTS(skip)
				dts += int64(skip) * sd
				curSample = target
			}
			cto := cttsCurOff
			ptsSec := float64(dts+cto-elstMediaTime)/float64(timescale) + elstEmptyDurSec
			keyframes = append(keyframes, ptsSec)
			syncPos++
		}
		if curSample < runEnd {
			rem := runEnd - curSample
			advanceCTTS(rem)
			dts += int64(rem) * sd
		}
		sampleNum = runEnd
		if syncPos >= len(syncList) {
			break
		}
	}

	return normalizeKeyframes(keyframes)
}

// --- Bounded ffprobe fallback for containers without MKV Cues / MP4 stss ---

func probeKeyframesFFprobe(ctx context.Context, ffprobeBin, inputPath string) (KeyframeIndex, bool) {
	probeCtx, cancel := context.WithTimeout(ctx, ffprobeKeyframeTimeout)
	defer cancel()

	cmd := exec.CommandContext(probeCtx, ffprobeBin,
		"-hide_banner", "-loglevel", "error",
		"-select_streams", "v:0",
		"-skip_frame", "nokey",
		"-show_entries", "packet=pts_time,dts_time,flags",
		"-of", "csv=p=0",
		"-protocol_whitelist", mediaInputProtocols,
		inputPath,
	)
	out, err := cmd.Output()
	if err != nil {
		return KeyframeIndex{}, false
	}

	var kfs []float64
	scanner := bufio.NewScanner(strings.NewReader(string(out)))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		parts := strings.Split(line, ",")
		if len(parts) < 3 {
			continue
		}
		if !strings.Contains(parts[2], "K") {
			continue
		}
		tsStr := strings.TrimSpace(parts[0])
		if tsStr == "" || tsStr == "N/A" {
			tsStr = strings.TrimSpace(parts[1])
		}
		if v, err := strconv.ParseFloat(tsStr, 64); err == nil {
			kfs = append(kfs, v)
		}
	}
	return normalizeKeyframes(kfs)
}
