package stream

import (
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestJudge(t *testing.T) {
	extent := func(shape fileShape, ends map[int]float64) mediaExtent {
		return mediaExtent{shape: shape, endSec: ends, firstVideo: 0, firstAudio: 1}
	}
	both := map[int]float64{0: 60, 1: 60.02}
	third := 2
	for _, tc := range []struct {
		name  string
		m     mediaExtent
		at    float64
		audio *int
		want  ending
	}{
		{"late subtitle", extent(shapeComplete, both), 60, nil, endingReached},
		{"a longer track that isn't playing", extent(shapeComplete, map[int]float64{0: 60, 1: 60, 2: 90}), 63, nil, endingReached},
		{"the longer track is playing", extent(shapeComplete, map[int]float64{0: 60, 1: 60, 2: 90}), 63, &third, endingUnsure},
		{"no stated lengths", extent(shapeComplete, nil), 60, nil, endingUnsure},
		{"only the picture's length is stated", extent(shapeComplete, map[int]float64{0: 60}), 60, nil, endingUnsure},
		{"complete, but silent half way", extent(shapeComplete, both), 30, nil, endingUnsure},
		{"cut off half way", extent(shapeCutOff, both), 30, nil, endingCutOff},
		{"cut off, without stated lengths", extent(shapeCutOff, nil), 30, nil, endingCutOff},
		{"cut off, asked near the stated end", extent(shapeCutOff, both), 59, nil, endingCutOff},
		{"unknown layout", extent(shapeUnknown, both), 60, nil, endingUnsure},
		{"nothing from the very start", extent(shapeCutOff, nil), 0, nil, endingUnsure},
	} {
		if got := tc.m.judge(tc.at, tc.audio); got != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, got, tc.want)
		}
	}
}

func TestTaggedLength(t *testing.T) {
	for range 50 { // maps are read in a random order
		if d, _ := taggedLength(map[string]string{"DURATION": "00:01:00.0", "DURATION-eng": "01:30:00.0"}); d != 60 {
			t.Fatalf("got %v, want the file's own tag over the one copied along", d)
		}
		if d, _ := taggedLength(map[string]string{"DURATION-eng": "00:01:00.0", "DURATION-fre": "00:02:00.0"}); d != 120 {
			t.Fatalf("got %v, want the longest", d)
		}
	}
	if _, ok := taggedLength(map[string]string{"title": "00:01:00.0"}); ok {
		t.Fatal("a title is not a length")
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
	tr := NewTranscoder(filepath.Join(dir, "data"), slog.New(slog.DiscardHandler))
	defer tr.Close()
	for name, want := range map[string]fileShape{
		"whole.mp4": shapeComplete, "late.mp4": shapeComplete, "frag.mp4": shapeUnknown, "whole.mkv": shapeComplete,
		"cut-whole.mp4": shapeCutOff, "cut-late.mp4": shapeCutOff, "cut-whole.mkv": shapeCutOff,
		"live.mkv": shapeUnknown, "whole.ts": shapeUnknown,
	} {
		m, settled, err := tr.readExtent(t.Context(), p(name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if m.shape != want || !settled && want == shapeComplete {
			t.Errorf("%s: shape %d settled=%v, want %d", name, m.shape, settled, want)
		}
		if strings.HasPrefix(name, "whole.m") {
			if end, known := m.statedEnd(nil); !known || end < 7.5 || end > 8.5 {
				t.Errorf("%s: stated end %.2f known=%v, want about 8", name, end, known)
			}
		}
	}
	if _, _, err := tr.readExtent(t.Context(), p("absent.mp4")); err == nil {
		t.Error("a file that isn't there must be an error, not a shape")
	}

	// A slow drive this time is no reason to remember that the lengths are unknown.
	tr.ffprobeBin = filepath.Join(dir, "no-such-ffprobe")
	if m, settled, err := tr.readExtent(t.Context(), p("whole.mkv")); err != nil || settled || m.judge(8, nil) != endingUnsure {
		t.Errorf("without an answer from ffprobe: settled=%v judge=%d err=%v, want it asked for again", settled, m.judge(8, nil), err)
	}
}
