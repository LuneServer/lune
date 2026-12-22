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

// A segment can come out empty because the film is over (a subtitle or a rounded length makes the
// file look longer than its picture and sound) or because the rest of the file is missing. Both look
// the same to FFmpeg, so the container is asked whether all of the bytes it describes are there.

// fileShape is what the container's own structure says about the file on disk.
type fileShape int

const (
	shapeUnknown  fileShape = iota // not a layout read here, or it doesn't record its own size
	shapeComplete                  // every byte it describes is there
	shapeCutOff                    // it describes data past the end of the file
)

// maxBoxesAtStart is the same limit while someone is waiting for playback to begin.
const maxBoxesAtStart = 32

// maxTopLevelBoxes bounds the walk over an MP4's top level. A plain file has a handful; a long
// fragmented one can have thousands and is then left as shapeUnknown.
const maxTopLevelBoxes = 4096

// zeroTailBytes at the end of a file being all zeros means space set aside for a download that
// hasn't finished, whatever the structure says.
const zeroTailBytes = 64 << 10

// mediaExtent is where a file's picture and sound stop, and whether the file is all there.
type mediaExtent struct {
	shape fileShape
	// fragmented MP4s are complete at every fragment, so shapeComplete proves nothing alone.
	fragmented bool
	// endSec holds the stated length of each playable stream by index; 0 when the file doesn't say.
	endSec map[int]float64
	// firstVideo is the stream index of the picture, or -1.
	firstVideo int
}

// statedEnd returns the later of the picture's and the chosen sound's stated lengths. known is false
// when neither is stated.
func (m mediaExtent) statedEnd(audioIndex *int) (end float64, known bool) {
	take := func(i int) {
		if d := m.endSec[i]; d > 0 {
			end, known = max(end, d), true
		}
	}
	take(m.firstVideo)
	if audioIndex != nil {
		take(*audioIndex)
		return end, known
	}
	for i := range m.endSec {
		take(i)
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
const endToleranceSec = 1.0

// judgeEnding says why nothing came out at startSec. durationSec is the length the player was given.
func (m mediaExtent) judgeEnding(startSec, durationSec float64, audioIndex *int) ending {
	if startSec <= 0 {
		return endingUnsure
	}
	// Less than one segment is missing: a rounded length, never half a film.
	if durationSec > 0 && durationSec-startSec < hlsSegmentSeconds {
		return endingReached
	}
	switch m.shape {
	case shapeCutOff:
		return endingCutOff
	case shapeComplete:
		end, known := m.statedEnd(audioIndex)
		if known && startSec >= end-endToleranceSec {
			return endingReached
		}
		if !known && !m.fragmented {
			return endingReached
		}
	}
	return endingUnsure
}

// readShape reads the container's structure. An error means the file could not be read.
func readShape(path string, maxBoxes int) (shape fileShape, fragmented bool, err error) {
	f, err := os.Open(path)
	if err != nil {
		return shapeUnknown, false, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return shapeUnknown, false, err
	}
	size := info.Size()
	head := make([]byte, 16)
	if n, err := f.ReadAt(head, 0); err != nil && !errors.Is(err, io.EOF) {
		return shapeUnknown, false, err
	} else if n < len(head) {
		return shapeUnknown, false, nil
	}

	switch {
	case slices.Contains([]string{"ftyp", "moov", "mdat", "wide", "free", "skip"}, string(head[4:8])):
		shape, fragmented, err = mp4Shape(f, size, maxBoxes)
	case bytes.Equal(head[:4], []byte{0x1A, 0x45, 0xDF, 0xA3}):
		shape, err = matroskaShape(f, size)
	}
	if err != nil || shape != shapeComplete {
		return shape, fragmented, err
	}
	tail := make([]byte, min(size, zeroTailBytes))
	if _, err := f.ReadAt(tail, size-int64(len(tail))); err != nil && !errors.Is(err, io.EOF) {
		return shapeUnknown, fragmented, err
	}
	if len(bytes.TrimLeft(tail, "\x00")) == 0 {
		return shapeUnknown, fragmented, nil
	}
	return shape, fragmented, nil
}

func mp4Shape(r io.ReaderAt, size int64, maxBoxes int) (shape fileShape, fragmented bool, err error) {
	var hasIndex, hasMedia bool
	pos := int64(0)
	for n := 0; pos < size; n++ {
		if n >= maxBoxes {
			return shapeUnknown, fragmented, nil
		}
		hdr := make([]byte, 16)
		got, err := r.ReadAt(hdr, pos)
		if err != nil && !errors.Is(err, io.EOF) {
			return shapeUnknown, fragmented, err
		}
		if got < 8 {
			return shapeUnknown, fragmented, nil
		}
		boxSize := int64(binary.BigEndian.Uint32(hdr[:4]))
		switch string(hdr[4:8]) {
		case "moov":
			hasIndex = true
		case "mdat":
			hasMedia = true
		case "moof":
			fragmented = true
		case "ftyp", "free", "skip", "wide", "uuid", "sidx", "ssix", "styp", "mfra", "meta", "udta", "pnot", "prft", "emsg", "pdin":
		default:
			return shapeUnknown, fragmented, nil // not a box: anything read from here is a guess
		}
		if boxSize == 1 {
			if got < 16 {
				return shapeUnknown, fragmented, nil
			}
			large := binary.BigEndian.Uint64(hdr[8:16])
			if large < 16 || large > 1<<62 {
				return shapeUnknown, fragmented, nil
			}
			boxSize = int64(large)
		} else if boxSize < 8 {
			return shapeUnknown, fragmented, nil // 0 means "to the end of the file"
		}
		pos += boxSize
	}
	switch {
	case pos > size:
		return shapeCutOff, fragmented, nil
	case hasIndex && hasMedia:
		return shapeComplete, fragmented, nil
	}
	return shapeUnknown, fragmented, nil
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

// isCutOff reports a file that describes more data than it has, from a few small reads.
func isCutOff(path string) bool {
	shape, _, err := readShape(path, maxBoxesAtStart)
	return err == nil && shape == shapeCutOff
}

// readExtent examines a file. An error means it could not be read at all.
func (t *Transcoder) readExtent(ctx context.Context, path string) (mediaExtent, error) {
	m := mediaExtent{firstVideo: -1}
	var err error
	if m.shape, m.fragmented, err = readShape(path, maxTopLevelBoxes); err != nil {
		return m, err
	}
	if t.ffprobeBin == "" {
		return m, nil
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
		// Without the stated lengths a complete file can't be told from a stopped one.
		if m.shape == shapeComplete {
			m.shape = shapeUnknown
		}
		return m, nil
	}
	m.firstVideo, m.endSec = parseStreamEnds(out)
	return m, nil
}

func parseStreamEnds(raw []byte) (firstVideo int, ends map[int]float64) {
	firstVideo = -1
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
		return firstVideo, nil
	}
	ends = make(map[int]float64)
	for _, s := range doc.Streams {
		if s.Disposition.AttachedPic == 1 || (s.CodecType != "video" && s.CodecType != "audio") {
			continue
		}
		if s.CodecType == "video" && firstVideo < 0 {
			firstVideo = s.Index
		}
		if d, err := strconv.ParseFloat(s.Duration, 64); err == nil && d > 0 {
			ends[s.Index] = d
			continue
		}
		// Matroska keeps each track's length in a tag: "DURATION", or "DURATION-eng".
		for k, v := range s.Tags {
			if strings.HasPrefix(strings.ToUpper(k), "DURATION") {
				if d, ok := parseClock(v); ok {
					ends[s.Index] = d
				}
			}
		}
	}
	return firstVideo, ends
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
