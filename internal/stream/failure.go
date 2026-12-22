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
	"strconv"
	"strings"
	"time"
)

// Lune's own web player asks why a stream has nothing more to give, by sending one of the two request
// headers below. The answer is in the three response headers.
//
// Every other player gets the plain answer: the status and body FFmpeg's output leads to, unexplained
// and unchanged. The Apple and Android apps hand the stream to the system's player, which can't read
// these headers and takes a different status for a broken stream.
const (
	// ExplainHeader is "1" on the web player's requests for HLS files. A file FFmpeg failed to produce,
	// or a segment with nothing in it, is then answered with a 502 that says why, and asking again
	// starts FFmpeg again. A 502 without a reason is a transcode that was replaced or is still starting.
	ExplainHeader = "X-Lune-Explain"
	// ExplainAtHeader asks, on the stream's own address, about a position in the film, in milliseconds:
	// is that where it ends? The answer is a 204.
	ExplainAtHeader = "X-Lune-Explain-At"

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

func (e *processExit) clean() bool { return e.waitErr == nil && e.segErr == nil }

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

// serverErrMarkers are the system's own words in FFmpeg's output for trouble with a disk, a network
// share, permissions or memory, whichever file it was about.
var serverErrMarkers = []string{
	"permission denied",
	"operation not permitted",
	"input/output error",
	"stale nfs file handle",
	"stale file handle",
	"no space left on device",
	"disk quota exceeded",
	"read-only file system",
	"cannot allocate memory",
	"no such file or directory",
	"operation timed out",
	"connection timed out",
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
	readErr    error // from reading the file directly
	stderr     string
	inputPath  string
	exit       *processExit // nil when FFmpeg hasn't finished
	extent     mediaExtent
	atSec      float64
	audioIndex *int
}

// verdict names the failure, or reports that the film was simply over. Without evidence for anything
// else it is failureInterrupted.
func (e failureEvidence) verdict() (kind string, ended bool) {
	if errors.Is(e.readErr, fs.ErrNotExist) {
		return failureMissing, false
	}
	if e.readErr != nil {
		return failureServer, false
	}
	fromFile := e.extent.judge(e.atSec, e.audioIndex)
	if fromFile == endingReached {
		return "", true
	}
	if e.exit == nil {
		return failureInterrupted, false
	}
	// Trouble with the server is ruled out before the file is blamed: it can make a sound file look
	// like anything. A title may contain any of these words.
	text := "\n" + strings.ToLower(strings.ReplaceAll(e.stderr, e.inputPath, ""))
	var pathErr *fs.PathError
	var linkErr *os.LinkError
	if errors.As(e.exit.segErr, &pathErr) || errors.As(e.exit.segErr, &linkErr) || e.exit.killed() || containsAny(text, serverErrMarkers) {
		return failureServer, false
	}
	if containsAny(text, damageMarkers) {
		return failureUnreadable, false
	}
	if e.exit.clean() {
		// FFmpeg read as far as it could and found nothing here.
		if fromFile == endingCutOff {
			return failureUnreadable, false
		}
		return failureInterrupted, false
	}
	return failureConversion, false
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
func (t *Transcoder) explain(ctx context.Context, sessionID, inputPath string, opts TranscodeOptions, failure *ffmpegExitError) (kind string, ended bool) {
	extent, err := t.sessionExtent(ctx, sessionID, inputPath)
	kind, ended = failureEvidence{
		readErr:    err,
		stderr:     failure.stderr,
		inputPath:  inputPath,
		exit:       failure.exit,
		extent:     extent,
		atSec:      requestStartSec(opts, failure.fileName),
		audioIndex: opts.AudioStreamIndex,
	}.verdict()
	if !ended && err == nil && kind != failureServer && !t.hasRoom(sessionID) {
		// FFmpeg can fill a disk, leave empty segments behind and still report success.
		kind = failureServer
	}
	return kind, ended
}

// roomCheckEvery is how long hasRoom trusts its last answer: a player asks again every few seconds.
const roomCheckEvery = 30 * time.Second

// hasRoom reports whether a little more video can be written for this session.
func (t *Transcoder) hasRoom(sessionID string) bool {
	t.mu.Lock()
	sess := t.sessions[sessionID]
	if sess == nil {
		t.mu.Unlock()
		return true
	}
	if time.Since(sess.roomAt) < roomCheckEvery {
		defer t.mu.Unlock()
		return sess.room
	}
	dir := sess.dir
	t.mu.Unlock()
	room := canWriteTo(dir)
	t.mu.Lock()
	sess.room, sess.roomAt = room, time.Now()
	t.mu.Unlock()
	return room
}

// canWriteTo writes 1 MB in dir and removes it again.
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

// sessionExtent examines the file once per session. An answer that wasn't settled is not kept: the
// drive may have been slow or away.
func (t *Transcoder) sessionExtent(ctx context.Context, sessionID, inputPath string) (mediaExtent, error) {
	if _, err := os.Stat(inputPath); err != nil {
		return mediaExtent{}, err
	}
	t.mu.Lock()
	sess := t.sessions[sessionID]
	if sess != nil && sess.extent != nil {
		defer t.mu.Unlock()
		return *sess.extent, nil
	}
	t.mu.Unlock()
	m, settled, err := t.readExtent(ctx, inputPath)
	if settled && sess != nil {
		t.mu.Lock()
		sess.extent = &m
		t.mu.Unlock()
	}
	return m, err
}

// emptySegment turns a segment FFmpeg wrote with nothing in it into the failure it is, and removes it
// so that asking again starts FFmpeg again.
func (t *Transcoder) emptySegment(ctx context.Context, sessionID, fileName, path string) *ffmpegExitError {
	failure := &ffmpegExitError{fileName: fileName}
	t.mu.Lock()
	sess := t.sessions[sessionID]
	if sess == nil {
		t.mu.Unlock()
		return failure
	}
	done, exit, stderr := sess.done, sess.exit, sess.stderr
	t.mu.Unlock()
	// An empty segment is the last thing FFmpeg writes, so it is about to finish.
	select {
	case <-done:
		failure.exit, failure.stderr = exit, stderr.String()
	case <-time.After(2 * time.Second):
	case <-ctx.Done():
	}
	_ = os.Remove(path)
	t.mu.Lock()
	failed := sess.failed
	t.mu.Unlock()
	t.noteStart(sessionID, failed, fileName, path, failure)
	return failure
}

// writeStreamFailure answers the web player's request for an HLS file that didn't come out.
func (s *Service) writeStreamFailure(ctx context.Context, w http.ResponseWriter, claims TokenClaims, inputPath string, opts TranscodeOptions, err error) {
	var failure *ffmpegExitError
	if errors.As(err, &failure) {
		kind, ended := s.transcoder.explain(ctx, claims.SessionID, inputPath, opts, failure)
		s.setFailureHeaders(ctx, w, claims.UserID, kind, failure.stderr, ended)
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Error(w, "stream unavailable", http.StatusBadGateway)
}

// explainAt answers ExplainAtHeader from the file alone. It reports false when that wasn't asked.
func (s *Service) explainAt(w http.ResponseWriter, r *http.Request, claims TokenClaims, inputPath string) bool {
	raw := r.Header.Get(ExplainAtHeader)
	if raw == "" {
		return false
	}
	atMS, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || atMS < 0 {
		http.Error(w, "invalid position", http.StatusBadRequest)
		return true
	}
	s.mu.Lock()
	var audioIndex *int
	if act := s.active[claims.SessionID]; act != nil {
		audioIndex = act.AudioStreamIndex
	}
	s.mu.Unlock()
	extent, err := s.transcoder.sessionExtent(r.Context(), claims.SessionID, inputPath)
	kind, ended := failureEvidence{
		readErr: err, exit: &processExit{}, extent: extent, atSec: float64(atMS) / 1000, audioIndex: audioIndex,
	}.verdict()
	s.setFailureHeaders(r.Context(), w, claims.UserID, kind, "", ended)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
	return true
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
