package stream

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestFFmpegExitFailureKind(t *testing.T) {
	onDisk := filepath.Join(t.TempDir(), "film.mp4")
	if err := os.WriteFile(onDisk, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, input string
		err         ffmpegExitError
		want        string
	}{
		{"no index", onDisk, ffmpegExitError{"index.m3u8", "[mov @ 0x1] moov atom not found\nError opening input"}, failureUnreadable},
		{"past the end of a cut-off file", onDisk, ffmpegExitError{"seg_00030.m4s", ""}, failureUnreadable},
		{"encoder", onDisk, ffmpegExitError{"index.m3u8", "[h264_nvenc @ 0x1] No capable devices found"}, failureConversion},
		{"disk full", onDisk, ffmpegExitError{"seg_00003.m4s", "av_interleaved_write_frame(): No space left on device"}, failureConversion},
		{"gone", onDisk + ".gone", ffmpegExitError{"index.m3u8", "Error opening input: No such file or directory"}, failureMissing},
	} {
		if got := tc.err.failureKind(tc.input); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestServeHLSNamesDamagedFile(t *testing.T) {
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not installed")
	}
	svc, st, member, item, _ := setupStreamHardeningTest(t)
	svc.transcoder.ffmpegBin = bin
	if err := os.WriteFile(item.FilePath, []byte(strings.Repeat("not a video ", 4096)), 0o600); err != nil {
		t.Fatal(err)
	}
	admin := store.User{ID: "admin-1", Username: "admin", PasswordHash: "x", Role: "admin", AllLibraries: true}
	if err := st.CreateUser(t.Context(), admin); err != nil {
		t.Fatal(err)
	}

	get := func(sessionID string, user store.User) *httptest.ResponseRecorder {
		t.Helper()
		now := svc.now().UTC()
		svc.mu.Lock()
		svc.active[sessionID] = &ActiveStream{
			SessionID: sessionID, UserID: user.ID, ItemID: item.ID, Mode: "transcode",
			DurationMS: 60_000, VideoCodec: "h264", StartedAt: now, LastSeenAt: now,
		}
		svc.mu.Unlock()
		tok, err := SignToken(svc.secret, TokenClaims{
			SessionID: sessionID, UserID: user.ID, ItemID: item.ID, Mode: "transcode",
			ExpiresAt: now.Add(streamTokenTTL).Unix(),
		})
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		svc.ServeHLS(rec, httptest.NewRequest(http.MethodGet, "/stream/hls/"+tok+"/index.m3u8", nil), tok, "index.m3u8")
		return rec
	}

	rec := get("damaged-admin", admin)
	if rec.Code != http.StatusBadGateway || rec.Header().Get(StreamFailureHeader) != failureUnreadable {
		t.Fatalf("got %d, %s=%q", rec.Code, StreamFailureHeader, rec.Header().Get(StreamFailureHeader))
	}
	if detail, err := url.PathUnescape(rec.Header().Get(StreamFailureDetailHeader)); err != nil || detail == "" {
		t.Fatalf("admins should get FFmpeg's reason, got %q (%v)", detail, err)
	}

	rec = get("damaged-member", member)
	if rec.Header().Get(StreamFailureHeader) != failureUnreadable {
		t.Fatalf("members should get the kind of failure, got %q", rec.Header().Get(StreamFailureHeader))
	}
	if detail := rec.Header().Get(StreamFailureDetailHeader); detail != "" {
		t.Fatalf("members must not get FFmpeg's output, got %q", detail)
	}
}

func TestIsEmptySegment(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, size int) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, make([]byte, size), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	if !isEmptySegment(write("seg_00040.m4s", 24), "seg_00040.m4s") {
		t.Error("a segment holding only its file-type box has no media")
	}
	if isEmptySegment(write("seg_00001.m4s", 4096), "seg_00001.m4s") {
		t.Error("a normal segment was called empty")
	}
	if isEmptySegment(write("index.m3u8", 24), "index.m3u8") {
		t.Error("playlists are not segments")
	}
}
