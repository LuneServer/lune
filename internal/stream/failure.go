package stream

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// HLS requests that fail for good carry these headers next to the usual 502 (or, for a segment past
// the point where a file breaks off, a 200 with nothing in it), so a player can tell
// a file FFmpeg can't read from a transcode that is still starting (also a 502, with no header) or
// a proxy answering for a server that is down.
const (
	// StreamFailureHeader is one of the failure* values below.
	StreamFailureHeader = "X-Lune-Stream-Failure"
	// StreamFailureDetailHeader is FFmpeg's own first error line, percent-encoded. It can name
	// paths on the server, so only admins get it.
	StreamFailureDetailHeader = "X-Lune-Stream-Failure-Detail"
)

const (
	failureUnreadable = "unreadable" // the file is damaged, incomplete or not a video
	failureMissing    = "missing"    // the file is no longer on disk
	failureConversion = "conversion" // FFmpeg gave up for another reason (encoder, disk space)
)

// ffmpegExitError means FFmpeg finished without producing the requested file. Asking again starts
// FFmpeg on the same input, so it only helps when the cause was passing.
type ffmpegExitError struct {
	fileName string
	stderr   string
}

func (e *ffmpegExitError) Error() string {
	if e.stderr == "" {
		return fmt.Sprintf("transcode process exited before producing %s", e.fileName)
	}
	return fmt.Sprintf("transcode process exited before producing %s: %s", e.fileName, e.stderr)
}

// inputErrMarkers are FFmpeg messages about the input rather than the encoder or the output.
var inputErrMarkers = []string{
	"moov atom not found",
	"invalid data found when processing input",
	"error opening input",
	"ebml header parsing failed",
	"could not find codec parameters",
	"partial file",
	"truncat",
	"end of file",
	"does not contain any stream",
	"matches no streams",
}

// failureKind says why FFmpeg stopped. A segment inside the file's stated length that comes out
// empty without an error means the file ends early.
func (e *ffmpegExitError) failureKind(inputPath string) string {
	if _, err := os.Stat(inputPath); errors.Is(err, os.ErrNotExist) {
		return failureMissing
	}
	lower := strings.ToLower(e.stderr)
	for _, m := range inputErrMarkers {
		if strings.Contains(lower, m) {
			return failureUnreadable
		}
	}
	if _, isSegment := parseHLSSegmentIndex(e.fileName); isSegment && strings.TrimSpace(e.stderr) == "" {
		return failureUnreadable
	}
	return failureConversion
}

// maxEmptySegmentBytes is above the lone file-type box FFmpeg writes when it seeks past the last
// readable frame, and below any segment with a frame in it.
const maxEmptySegmentBytes = 64

// isEmptySegment reports a segment with no media in it: the file ends before its stated length.
// These are still served as before, with the failure header added.
func isEmptySegment(path, fileName string) bool {
	if _, isSegment := parseHLSSegmentIndex(fileName); !isSegment {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && info.Size() <= maxEmptySegmentBytes
}

// writeStreamFailure answers an HLS request that FFmpeg could not satisfy.
func (s *Service) writeStreamFailure(ctx context.Context, w http.ResponseWriter, userID, inputPath string, err error) {
	var exit *ffmpegExitError
	if errors.As(err, &exit) {
		w.Header().Set(StreamFailureHeader, exit.failureKind(inputPath))
		if u, uerr := s.store.GetUserByID(ctx, userID); uerr == nil && u.Role == "admin" && exit.stderr != "" {
			w.Header().Set(StreamFailureDetailHeader, url.PathEscape(compactFFmpegErr([]byte(exit.stderr), nil)))
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Error(w, "stream unavailable", http.StatusBadGateway)
}
