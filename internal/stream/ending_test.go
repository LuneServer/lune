package stream

import (
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestJudgeEnding(t *testing.T) {
	audio := 1
	both := map[int]float64{0: 60, 1: 60.02}
	for _, tc := range []struct {
		name            string
		m               mediaExtent
		start, duration float64
		want            ending
	}{
		{"late subtitle", mediaExtent{shape: shapeComplete, endSec: both}, 60, 100, endingReached},
		{"no stated lengths, but all there", mediaExtent{shape: shapeComplete}, 60, 100, endingReached},
		{"rounded length", mediaExtent{shape: shapeUnknown}, 60, 60.05, endingReached},
		{"cut off half way", mediaExtent{shape: shapeCutOff, endSec: both}, 30, 60, endingCutOff},
		{"cut off, asked past the stated end", mediaExtent{shape: shapeCutOff, endSec: both}, 63, 100, endingCutOff},
		{"complete, but silent half way", mediaExtent{shape: shapeComplete, endSec: both}, 30, 100, endingUnsure},
		{"fragments stop early", mediaExtent{shape: shapeComplete, fragmented: true}, 30, 60, endingUnsure},
		{"unknown layout", mediaExtent{shape: shapeUnknown, endSec: both}, 60, 100, endingUnsure},
		{"nothing from the very start", mediaExtent{shape: shapeCutOff}, 0, 2, endingUnsure},
		{"a longer track that isn't playing", mediaExtent{shape: shapeComplete, endSec: map[int]float64{0: 60, 1: 60, 2: 90}}, 63, 100, endingReached},
	} {
		if got := tc.m.judgeEnding(tc.start, tc.duration, &audio); got != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, got, tc.want)
		}
	}
}

func makeVideo(t *testing.T, path string, args ...string) {
	t.Helper()
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not installed")
	}
	full := append([]string{"-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=12", "-f", "lavfi", "-i", "sine=r=48000"}, args...)
	full = append(full, "-c:v", "libx264", "-preset", "ultrafast", "-g", "24", "-pix_fmt", "yuv420p", "-c:a", "aac", path)
	if out, err := exec.Command(bin, full...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg: %v: %s", err, out)
	}
}

func cutFile(t *testing.T, src, dst string, share float64) {
	t.Helper()
	b, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, b[:int(float64(len(b))*share)], 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestReadExtentOfRealFiles(t *testing.T) {
	dir := t.TempDir()
	p := func(name string) string { return filepath.Join(dir, name) }
	makeVideo(t, p("whole.mp4"), "-t", "8", "-movflags", "+faststart")
	makeVideo(t, p("late.mp4"), "-t", "8")
	makeVideo(t, p("frag.mp4"), "-t", "8", "-movflags", "+frag_keyframe+empty_moov")
	makeVideo(t, p("whole.mkv"), "-t", "8")
	makeVideo(t, p("live.mkv"), "-t", "8", "-live", "1")
	makeVideo(t, p("whole.ts"), "-t", "8")
	for _, name := range []string{"whole.mp4", "late.mp4", "whole.mkv"} {
		cutFile(t, p(name), p("cut-"+name), 0.5)
	}
	// A download that has set its space aside: the right size, with nothing in the second half.
	b, err := os.ReadFile(p("whole.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	clear(b[len(b)/2:])
	if err := os.WriteFile(p("reserved.mp4"), append(b, make([]byte, zeroTailBytes)...), 0o600); err != nil {
		t.Fatal(err)
	}

	tr := NewTranscoder(filepath.Join(dir, "data"), slog.New(slog.DiscardHandler))
	defer tr.Close()
	for name, want := range map[string]fileShape{
		"whole.mp4": shapeComplete, "late.mp4": shapeComplete, "frag.mp4": shapeComplete, "whole.mkv": shapeComplete,
		"cut-whole.mp4": shapeCutOff, "cut-late.mp4": shapeCutOff, "cut-whole.mkv": shapeCutOff,
		"live.mkv": shapeUnknown, "whole.ts": shapeUnknown, "reserved.mp4": shapeUnknown,
	} {
		m, err := tr.readExtent(t.Context(), p(name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if m.shape != want || m.fragmented != (name == "frag.mp4") {
			t.Errorf("%s: shape %d fragmented=%v, want %d", name, m.shape, m.fragmented, want)
		}
		if strings.HasPrefix(name, "whole.m") {
			if end, known := m.statedEnd(nil); !known || end < 7.5 || end > 8.5 {
				t.Errorf("%s: stated end %.2f known=%v, want about 8", name, end, known)
			}
		}
	}
	if _, err := tr.readExtent(t.Context(), p("absent.mp4")); err == nil {
		t.Error("a file that isn't there must be an error, not a shape")
	}
}
