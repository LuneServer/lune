package stream

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// HLS answers that a player can't explain from the status alone carry these headers, next to the
// usual 502 or, for a segment with nothing in it, a 200. A 502 with no header is a transcode that is
// still starting, one that was replaced, or a proxy answering for a server that is down.
const (
	// StreamFailureHeader is one of the failure* values below.
	StreamFailureHeader = "X-Lune-Stream-Failure"
	// StreamFailureDetailHeader is FFmpeg's own first error line, percent-encoded. It can name
	// paths on the server, so only admins get it.
	StreamFailureDetailHeader = "X-Lune-Stream-Failure-Detail"
	// StreamEndedHeader is "1" when there is nothing at this position because the picture and
	// sound are over, although the stated length runs further.
	StreamEndedHeader = "X-Lune-Stream-Ended"
)

const (
	// failureUnreadable needs proof: FFmpeg can't make sense of a file that reads fine, or the
	// container describes more data than there is.
	failureUnreadable  = "unreadable"
	failureMissing     = "missing"     // the file is not on disk now (moved, or its drive is away)
	failureServer      = "server"      // the server couldn't read or write, or FFmpeg was killed
	failureConversion  = "conversion"  // FFmpeg gave up for another reason (encoder, format)
	failureInterrupted = "interrupted" // nothing came out and nothing says why
)

// processExit is how an FFmpeg process finished. It is complete once the session's done channel is
// closed.
type processExit struct {
	waitErr error // from FFmpeg itself
	segErr  error // from Lune's own segment writer (remux)
}

// killed reports a process ended by a signal, for example when the computer ran out of memory.
func (e *processExit) killed() bool {
	var exit *exec.ExitError
	return e != nil && errors.As(e.waitErr, &exit) && exit.ExitCode() == -1
}

func (e *processExit) clean() bool { return e == nil || (e.waitErr == nil && e.segErr == nil) }

// ffmpegExitError means FFmpeg finished without producing the requested file.
type ffmpegExitError struct {
	fileName string
	stderr   string
	exit     *processExit
}

func (e *ffmpegExitError) Error() string {
	if e.stderr == "" {
		return fmt.Sprintf("transcode process exited before producing %s", e.fileName)
	}
	return fmt.Sprintf("transcode process exited before producing %s: %s", e.fileName, e.stderr)
}

// serverErrMarkers are system errors in FFmpeg's output: the disk, the network share, permissions or
// memory, whichever file they were about.
var serverErrMarkers = []string{
	"permission denied",
	"operation not permitted",
	"input/output error",
	"i/o error",
	"stale",
	"no space left",
	"disk quota exceeded",
	"read-only file system",
	"cannot allocate memory",
	"out of memory",
	"too many open files",
	"resource temporarily unavailable",
	"timed out",
	"timeout",
	"host is down",
	"no route to host",
	"network is",
	"connection reset",
	"transport endpoint",
	"device not configured",
	"no such device",
	"no such file or directory",
	"socket is not connected",
	"bad file descriptor",
}

// damageMarkers are FFmpeg's words for a file it opened and could not make sense of.
var damageMarkers = []string{
	"moov atom not found",
	"ebml header parsing failed",
	"error opening input: invalid data found when processing input",
	"error opening input: end of file",
	"\n: invalid data found when processing input", // FFmpeg 6 and older: "<path>: Invalid data..."
}

func containsAny(s string, markers []string) bool {
	for _, m := range markers {
		if strings.Contains(s, m) {
			return true
		}
	}
	return false
}

// failureEvidence is everything known about a request that produced nothing.
type failureEvidence struct {
	readErr   error // from reading the file directly
	stderr    string
	inputPath string
	exit      *processExit
	extent    mediaExtent
	atStart   bool // nothing at all has come out of this FFmpeg (the playlist or init file)

	startSec    float64
	durationSec float64
	audioIndex  *int
}

// verdict names the failure, or reports that the film was simply over. Trouble with the server is
// ruled out first: it can make a sound file look like anything.
func (e failureEvidence) verdict() (kind string, ended bool) {
	if e.readErr != nil {
		if errors.Is(e.readErr, fs.ErrNotExist) {
			return failureMissing, false
		}
		return failureServer, false
	}
	// A title may contain any of these words.
	text := "\n" + strings.ToLower(strings.ReplaceAll(e.stderr, e.inputPath, ""))
	var pathErr *fs.PathError
	var linkErr *os.LinkError
	if e.exit != nil && (errors.As(e.exit.segErr, &pathErr) || errors.As(e.exit.segErr, &linkErr)) {
		return failureServer, false
	}
	if containsAny(text, serverErrMarkers) || (e.exit.killed() && e.exit.segErr == nil) {
		return failureServer, false
	}
	if containsAny(text, damageMarkers) {
		return failureUnreadable, false
	}
	if e.exit.clean() || !e.atStart || e.extent.shape == shapeCutOff {
		switch e.extent.judgeEnding(e.startSec, e.durationSec, e.audioIndex) {
		case endingReached:
			if e.exit.clean() {
				return "", true
			}
		case endingCutOff:
			return failureUnreadable, false
		}
	}
	if strings.TrimSpace(e.stderr) != "" && !e.exit.clean() {
		return failureConversion, false
	}
	return failureInterrupted, false
}

// maxEmptySegmentBytes is above the lone file-type box FFmpeg writes when it seeks past the last
// readable frame, and below any segment with a frame in it.
const maxEmptySegmentBytes = 64

// isEmptySegment reports a segment with no media in it.
func isEmptySegment(path, fileName string) bool {
	if _, isSegment := parseHLSSegmentIndex(fileName); !isSegment {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && info.Size() <= maxEmptySegmentBytes
}

// requestStartSec is where in the film an HLS file begins.
func requestStartSec(opts TranscodeOptions, fileName string) float64 {
	idx, isSegment := parseHLSSegmentIndex(fileName)
	if !isSegment {
		idx = 0
	}
	if usesRemuxVOD(opts) {
		if idx >= len(opts.RemuxPlan.Segments) {
			return 0
		}
		return opts.RemuxPlan.Segments[idx].StartSec - opts.RemuxPlan.FileStartSec
	}
	return float64(opts.StartPositionMS)/1000 + float64(idx*hlsSegmentSeconds)
}

// explain works out why a request produced nothing.
func (t *Transcoder) explain(ctx context.Context, sessionID, inputPath string, opts TranscodeOptions, fileName, stderr string, exit *processExit) (kind string, ended bool) {
	_, isSegment := parseHLSSegmentIndex(fileName)
	extent, err := t.sessionExtent(ctx, sessionID, inputPath)
	kind, ended = failureEvidence{
		readErr:     err,
		stderr:      stderr,
		inputPath:   inputPath,
		exit:        exit,
		extent:      extent,
		atStart:     !isSegment,
		startSec:    requestStartSec(opts, fileName),
		durationSec: float64(opts.DurationMS) / 1000,
		audioIndex:  opts.AudioStreamIndex,
	}.verdict()
	if !ended && (kind == failureInterrupted || kind == failureConversion) && !canWriteTo(filepath.Join(t.baseDir, sessionID)) {
		kind = failureServer
	}
	return kind, ended
}

// canWriteTo reports whether there is room for a little more video in dir. FFmpeg can fill a disk,
// leave empty segments behind and still report success.
func canWriteTo(dir string) bool {
	f, err := os.CreateTemp(dir, "check-*.tmp")
	if err != nil {
		// The session was stopped and its folder removed: that says nothing about the disk.
		return errors.Is(err, fs.ErrNotExist)
	}
	defer os.Remove(f.Name())
	_, err = f.Write(make([]byte, 1<<20))
	return errors.Join(err, f.Close()) == nil
}

// sessionExtent examines the file once per session: a player can ask for every segment past the end.
// A failed read is not kept, because the drive may come back.
func (t *Transcoder) sessionExtent(ctx context.Context, sessionID, inputPath string) (mediaExtent, error) {
	if _, err := os.Stat(inputPath); err != nil {
		return mediaExtent{}, err
	}
	t.mu.Lock()
	sess := t.sessions[sessionID]
	if sess != nil && sess.extent != nil {
		m := *sess.extent
		t.mu.Unlock()
		return m, nil
	}
	t.mu.Unlock()
	m, err := t.readExtent(ctx, inputPath)
	if err == nil && ctx.Err() == nil && sess != nil {
		t.mu.Lock()
		sess.extent = &m
		t.mu.Unlock()
	}
	return m, err
}

// explainEmptySegment does the same for a segment FFmpeg wrote with nothing in it. One that may still
// come out is deleted, so that asking again starts FFmpeg again.
func (t *Transcoder) explainEmptySegment(ctx context.Context, sessionID, inputPath string, opts TranscodeOptions, fileName, path string) (kind, stderr string, ended bool) {
	t.mu.Lock()
	if sess := t.sessions[sessionID]; sess != nil && sess.stderr != nil {
		stderr = sess.stderr.String()
	}
	t.mu.Unlock()
	kind, ended = t.explain(ctx, sessionID, inputPath, opts, fileName, stderr, nil)
	if !ended && kind != failureUnreadable {
		_ = os.Remove(path)
	}
	return kind, stderr, ended
}

// writeStreamFailure answers an HLS request that FFmpeg could not satisfy.
func (s *Service) writeStreamFailure(ctx context.Context, w http.ResponseWriter, claims TokenClaims, inputPath string, opts TranscodeOptions, fileName string, err error) {
	var exit *ffmpegExitError
	if errors.As(err, &exit) {
		kind, ended := s.transcoder.explain(ctx, claims.SessionID, inputPath, opts, fileName, exit.stderr, exit.exit)
		s.setFailureHeaders(ctx, w, claims.UserID, kind, exit.stderr, ended)
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Error(w, "stream unavailable", http.StatusBadGateway)
}

func (s *Service) setFailureHeaders(ctx context.Context, w http.ResponseWriter, userID, kind, stderr string, ended bool) {
	if ended {
		w.Header().Set(StreamEndedHeader, "1")
		return
	}
	w.Header().Set(StreamFailureHeader, kind)
	if u, err := s.store.GetUserByID(ctx, userID); err == nil && u.Role == "admin" && stderr != "" {
		w.Header().Set(StreamFailureDetailHeader, url.PathEscape(compactFFmpegErr([]byte(stderr), nil)))
	}
}
