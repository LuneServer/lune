package stream

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// faultyFFmpeg runs the real FFmpeg, except while the "fail" file exists.
func faultyFFmpeg(t *testing.T) (tr *Transcoder, src string, starts func() int, setFault func(bool)) {
	t.Helper()
	dir := t.TempDir()
	src = filepath.Join(dir, "film.mp4")
	makeVideo(t, src, "-t", "30")
	bin, _ := exec.LookPath("ffmpeg")
	log, fault, script := filepath.Join(dir, "starts"), filepath.Join(dir, "fail"), filepath.Join(dir, "ffmpeg.sh")
	body := fmt.Sprintf("#!/bin/sh\necho x >> '%s'\nif [ -e '%s' ]; then echo 'Error opening input: Input/output error' >&2; exit 5; fi\nexec '%s' \"$@\"\n", log, fault, bin)
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	tr = NewTranscoder(filepath.Join(dir, "data"), slog.New(slog.DiscardHandler))
	t.Cleanup(tr.Close)
	tr.ffmpegBin, tr.hwAccel = script, HWAccelNone
	starts = func() int {
		b, _ := os.ReadFile(log)
		return strings.Count(string(b), "x")
	}
	setFault = func(on bool) {
		if !on {
			_ = os.Remove(fault)
		} else if err := os.WriteFile(fault, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return tr, src, starts, setFault
}

var retryOpts = TranscodeOptions{StartAgain: true, Mode: "transcode", DurationMS: 30_000, VideoCodec: "h264"}

func TestAskingAgainStartsFFmpegAgain(t *testing.T) {
	tr, src, starts, setFault := faultyFFmpeg(t)
	setFault(true)
	if _, err := tr.EnsureSession(t.Context(), "s1", "u", src, retryOpts, "index.m3u8"); err == nil {
		t.Fatal("expected the first start to fail")
	}
	setFault(false)
	if _, err := tr.EnsureSession(t.Context(), "s1", "u", src, retryOpts, "index.m3u8"); err != nil {
		t.Fatalf("the disk is back, so asking again should work: %v", err)
	}
	if starts() != 2 {
		t.Fatalf("FFmpeg started %d times, want 2", starts())
	}
}

func TestFailedStartsAreLimited(t *testing.T) {
	tr, src, starts, setFault := faultyFFmpeg(t)
	setFault(true)
	for range maxFailedStarts + 5 {
		_, err := tr.EnsureSession(t.Context(), "s1", "u", src, retryOpts, "index.m3u8")
		var exit *ffmpegExitError
		if !errors.As(err, &exit) || !strings.Contains(exit.stderr, "Input/output error") {
			t.Fatalf("got %v, want FFmpeg's own error every time", err)
		}
	}
	if starts() != maxFailedStarts {
		t.Fatalf("FFmpeg started %d times, want %d", starts(), maxFailedStarts)
	}
	// Another segment in between doesn't start the count over.
	before := starts()
	for i := range 4 * maxFailedStarts {
		_, _ = tr.EnsureSession(t.Context(), "s1", "u", src, retryOpts, fmt.Sprintf("seg_%05d.m4s", 5+i%2))
	}
	if n := starts() - before; n != 2*maxFailedStarts {
		t.Fatalf("FFmpeg started %d times for two segments, want %d", n, 2*maxFailedStarts)
	}
	// The limit lifts after a rest.
	tr.mu.Lock()
	f := tr.sessions["s1"].failed["index.m3u8"]
	f.at = f.at.Add(-failedStartRest)
	tr.sessions["s1"].failed["index.m3u8"] = f
	tr.mu.Unlock()
	setFault(false)
	if _, err := tr.EnsureSession(t.Context(), "s1", "u", src, retryOpts, "index.m3u8"); err != nil {
		t.Fatalf("after a rest it should be tried again: %v", err)
	}
}

func TestAskingAgainTriesTheGraphicsCardAgain(t *testing.T) {
	tr, src, _, setFault := faultyFFmpeg(t)
	tr.hwAccel = HWAccelVideoToolbox
	opts := retryOpts
	setFault(true)
	_, _ = tr.EnsureSession(t.Context(), "s1", "u", src, opts, "index.m3u8")
	if hw := tr.SessionHWAccel("s1"); hw != HWAccelNone {
		t.Fatalf("converter %q, want the software fallback to have been tried last", hw)
	}
	restarted, err := tr.restartFailedStart(tr.sessions["s1"], opts)
	if err != nil || !restarted || tr.SessionHWAccel("s1") != HWAccelVideoToolbox {
		t.Fatalf("restarted=%v converter=%q err=%v, want the graphics card first", restarted, tr.SessionHWAccel("s1"), err)
	}
}

func TestSeekDoesNotBlameTheReplacedProcess(t *testing.T) {
	tr, src, _, _ := faultyFFmpeg(t)
	if _, err := tr.EnsureSession(t.Context(), "s1", "u", src, retryOpts, "index.m3u8"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	results := make(chan error, 8)
	for i := range 8 {
		go func() {
			_, err := tr.EnsureSession(ctx, "s1", "u", src, retryOpts, fmt.Sprintf("seg_%05d.m4s", i%2*9))
			results <- err
		}()
	}
	for range 8 {
		var exit *ffmpegExitError
		if err := <-results; errors.As(err, &exit) {
			t.Errorf("a seek stopped FFmpeg, and the request waiting on it blamed the file: %v", err)
		}
	}
}
