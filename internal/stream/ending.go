package stream

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Nothing coming out at some point of a film can mean that the film is over (a subtitle or a rounded
// length makes the file look longer than its picture and sound), that the rest of the file is missing,
// or that something else went wrong. All three look the same to FFmpeg. Only two things settle it:
// the lengths the file states for its own tracks, and whether the bytes it describes are there.
// Anything less is endingUnsure.

// fileShape is what the container's own structure says about the file on disk.
type fileShape int

const (
	shapeUnknown  fileShape = iota // not a layout read here, or it doesn't record its own size
	shapeComplete                  // every byte it describes is there
	shapeCutOff                    // it describes data past the end of the file
)

// maxTopLevelBoxes bounds the walk over an MP4's top level. A plain file has a handful.
const maxTopLevelBoxes = 64

// mediaExtent is where a file's picture and sound stop, and whether the file is all there.
type mediaExtent struct {
	shape fileShape
	// endSec holds the stated length of each playable stream by index.
	endSec map[int]float64
	// firstVideo and firstAudio are the streams FFmpeg is given unless told otherwise, or -1.
	firstVideo, firstAudio int
}

// statedEnd returns the later of the picture's and the chosen sound's stated lengths. known is false
// unless every one of them is stated. audioIndex is nil for the first sound track.
func (m mediaExtent) statedEnd(audioIndex *int) (end float64, known bool) {
	audio := m.firstAudio
	if audioIndex != nil {
		audio = *audioIndex
	}
	for _, i := range []int{m.firstVideo, audio} {
		if i < 0 {
			continue
		}
		d := m.endSec[i]
		if d <= 0 {
			return 0, false
		}
		end, known = max(end, d), true
	}
	return end, known
}

type ending int

const (
	endingUnsure ending = iota
	endingReached
	endingCutOff
)

// endToleranceSec absorbs rounding between a stream's stated length and its last frame.
const endToleranceSec = 2.0

// judge says what the file itself has to say about nothing more coming at atSec.
func (m mediaExtent) judge(atSec float64, audioIndex *int) ending {
	if atSec <= 0 {
		return endingUnsure
	}
	if m.shape == shapeCutOff {
		return endingCutOff
	}
	if end, known := m.statedEnd(audioIndex); m.shape == shapeComplete && known && atSec >= end-endToleranceSec {
		return endingReached
	}
	return endingUnsure
}

// readShape reads the container's structure in a few small reads. An error means the file could not
// be read.
func readShape(path string) (fileShape, error) {
	f, err := os.Open(path)
	if err != nil {
		return shapeUnknown, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return shapeUnknown, err
	}
	head := make([]byte, 16)
	if n, err := f.ReadAt(head, 0); err != nil && !errors.Is(err, io.EOF) {
		return shapeUnknown, err
	} else if n < len(head) {
		return shapeUnknown, nil
	}
	switch {
	case slices.Contains([]string{"ftyp", "moov", "mdat", "wide", "free", "skip"}, string(head[4:8])):
		return mp4Shape(f, info.Size())
	case bytes.Equal(head[:4], []byte{0x1A, 0x45, 0xDF, 0xA3}):
		return matroskaShape(f, info.Size())
	}
	return shapeUnknown, nil
}

// mp4Shape walks the top-level boxes. A fragmented file is whole after every fragment, so it can't show
// whether more should follow and stays shapeUnknown.
func mp4Shape(r io.ReaderAt, size int64) (fileShape, error) {
	var hasIndex, hasMedia bool
	pos := int64(0)
	for n := 0; pos < size; n++ {
		if n >= maxTopLevelBoxes {
			return shapeUnknown, nil
		}
		hdr := make([]byte, 16)
		got, err := r.ReadAt(hdr, pos)
		if err != nil && !errors.Is(err, io.EOF) {
			return shapeUnknown, err
		}
		if got < 8 {
			return shapeUnknown, nil
		}
		switch string(hdr[4:8]) {
		case "moov":
			hasIndex = true
		case "mdat":
			hasMedia = true
		case "ftyp", "free", "skip", "wide", "uuid", "meta", "udta", "pnot", "pdin":
		default:
			return shapeUnknown, nil // a fragment, or not a box at all
		}
		boxSize := int64(binary.BigEndian.Uint32(hdr[:4]))
		if boxSize == 1 {
			if got < 16 {
				return shapeUnknown, nil
			}
			large := binary.BigEndian.Uint64(hdr[8:16])
			if large < 16 || large > 1<<62 {
				return shapeUnknown, nil
			}
			boxSize = int64(large)
		} else if boxSize < 8 {
			return shapeUnknown, nil // 0 means "to the end of the file"
		}
		pos += boxSize
	}
	switch {
	case pos > size:
		return shapeCutOff, nil
	case hasIndex && hasMedia:
		return shapeComplete, nil
	}
	return shapeUnknown, nil
}

// matroskaShape compares the Segment's stated size (Matroska and WebM keep everything in one) with
// the file. Live recordings leave it unknown.
func matroskaShape(r io.ReaderAt, size int64) (fileShape, error) {
	hdr := make([]byte, 4096)
	n, err := r.ReadAt(hdr, 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return shapeUnknown, err
	}
	hdr = hdr[:n]
	headLen, headLenBytes, ok := ebmlSize(hdr[4:])
	if !ok || headLen > int64(len(hdr)) {
		return shapeUnknown, nil
	}
	seg := 4 + headLenBytes + int(headLen)
	if seg+4 >= len(hdr) || !bytes.Equal(hdr[seg:seg+4], []byte{0x18, 0x53, 0x80, 0x67}) {
		return shapeUnknown, nil
	}
	segLen, segLenBytes, ok := ebmlSize(hdr[seg+4:])
	if !ok || segLen == 0 {
		return shapeUnknown, nil
	}
	if segLen > size-int64(seg+4+segLenBytes) {
		return shapeCutOff, nil
	}
	return shapeComplete, nil
}

// ebmlSize reads an EBML element size; ok is false when it is malformed or "unknown".
func ebmlSize(b []byte) (value int64, length int, ok bool) {
	if len(b) == 0 || b[0] == 0 {
		return 0, 0, false
	}
	length = 1
	for mask := byte(0x80); b[0]&mask == 0; mask >>= 1 {
		length++
	}
	if len(b) < length {
		return 0, 0, false
	}
	value = int64(b[0]) & (1<<(8-length) - 1)
	for _, c := range b[1:length] {
		value = value<<8 | int64(c)
	}
	return value, length, value != 1<<(7*length)-1
}

// readExtent examines a file. An error means it could not be read at all; settled is false when the
// lengths could not be asked for this time, so the answer is worth asking for again.
func (t *Transcoder) readExtent(ctx context.Context, path string) (m mediaExtent, settled bool, err error) {
	m = mediaExtent{firstVideo: -1, firstAudio: -1}
	if m.shape, err = readShape(path); err != nil {
		return m, false, err
	}
	if m.shape != shapeComplete || t.ffprobeBin == "" {
		return m, true, nil // the lengths wouldn't settle anything, or can't be had
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, t.ffprobeBin,
		"-v", "error",
		"-protocol_whitelist", mediaInputProtocols,
		"-show_entries", "stream=index,codec_type,duration:stream_disposition=attached_pic:stream_tags",
		"-of", "json",
		path,
	).Output()
	if err != nil {
		return m, false, nil
	}
	m.readStreams(out)
	return m, true, nil
}

// readStreams takes the tracks and their stated lengths from ffprobe's answer.
func (m *mediaExtent) readStreams(raw []byte) {
	var doc struct {
		Streams []struct {
			Index       int               `json:"index"`
			CodecType   string            `json:"codec_type"`
			Duration    string            `json:"duration"`
			Tags        map[string]string `json:"tags"`
			Disposition struct {
				AttachedPic int `json:"attached_pic"`
			} `json:"disposition"`
		} `json:"streams"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		return
	}
	m.endSec = make(map[int]float64)
	for _, s := range doc.Streams {
		switch {
		case s.Disposition.AttachedPic == 1:
			continue
		case s.CodecType == "video" && m.firstVideo < 0:
			m.firstVideo = s.Index
		case s.CodecType == "audio" && m.firstAudio < 0:
			m.firstAudio = s.Index
		}
		if d, err := strconv.ParseFloat(s.Duration, 64); err == nil && d > 0 {
			m.endSec[s.Index] = d
		} else if d, ok := taggedLength(s.Tags); ok {
			m.endSec[s.Index] = d
		}
	}
}

// taggedLength reads the length Matroska keeps in a tag: "DURATION", or "DURATION-eng" from other
// tools. Copying a file to a new one writes the first and can leave an outdated one of the second kind.
func taggedLength(tags map[string]string) (sec float64, ok bool) {
	for k, v := range tags {
		name := strings.ToUpper(k)
		if name == "DURATION" {
			return parseClock(v)
		}
		if d, valid := parseClock(v); valid && strings.HasPrefix(name, "DURATION-") {
			// Of several, the longest: being told the film is over too early is the worse mistake.
			sec, ok = max(sec, d), true
		}
	}
	return sec, ok
}

// parseClock reads "01:32:05.120000000" as seconds.
func parseClock(s string) (float64, bool) {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) != 3 {
		return 0, false
	}
	total := 0.0
	for _, p := range parts {
		v, err := strconv.ParseFloat(p, 64)
		if err != nil || v < 0 {
			return 0, false
		}
		total = total*60 + v
	}
	return total, total > 0
}
