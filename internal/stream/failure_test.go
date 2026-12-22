package stream

import (
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestVerdict(t *testing.T) {
	const path = "/films/Permission Denied (1999)/Stale.mkv"
	killed := func() *processExit {
		cmd := exec.Command("sleep", "30")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		_ = cmd.Process.Kill()
		return &processExit{waitErr: cmd.Wait()}
	}()
	failed := &processExit{waitErr: errors.New("exit status 1")}
	clean := &processExit{}
	complete := mediaExtent{shape: shapeComplete, firstVideo: 0, firstAudio: 1, endSec: map[int]float64{0: 60, 1: 60}}
	unstated := mediaExtent{shape: shapeComplete, firstVideo: 0, firstAudio: 1}
	cut := mediaExtent{shape: shapeCutOff, firstVideo: 0, firstAudio: -1, endSec: map[int]float64{0: 100}}

	for _, tc := range []struct {
		name      string
		ev        failureEvidence
		want      string
		wantEnded bool
	}{
		{"no index", failureEvidence{stderr: "[mov @ 0x1] moov atom not found\nError opening input", exit: failed}, failureUnreadable, false},
		{"not a video", failureEvidence{stderr: "[in#0 @ 0x1] Error opening input: Invalid data found when processing input", exit: failed}, failureUnreadable, false},
		{"not a video, older FFmpeg", failureEvidence{stderr: path + ": Invalid data found when processing input", exit: failed}, failureUnreadable, false},
		{"gone", failureEvidence{readErr: fs.ErrNotExist, stderr: "No such file or directory", exit: failed}, failureMissing, false},
		{"drive can't be read", failureEvidence{readErr: syscall.EIO, stderr: "moov atom not found", exit: failed}, failureServer, false},
		{"permission", failureEvidence{stderr: "Error opening input: Permission denied", exit: failed}, failureServer, false},
		{"read error", failureEvidence{stderr: "Error opening input: Input/output error", exit: failed}, failureServer, false},
		{"stale share", failureEvidence{stderr: "Error opening input: Stale NFS file handle", exit: failed}, failureServer, false},
		{"read error part way, FFmpeg carries on to a clean exit", failureEvidence{stderr: path + ": Input/output error", exit: clean, extent: cut, atSec: 30}, failureServer, false},
		{"disk full", failureEvidence{stderr: "Error while decoding: Invalid data found when processing input\nNo space left on device", exit: failed}, failureServer, false},
		{"disk full while repackaging", failureEvidence{exit: &processExit{segErr: &fs.PathError{Op: "write", Err: syscall.ENOSPC}}, extent: complete, atSec: 30}, failureServer, false},
		{"FFmpeg killed", failureEvidence{exit: killed, extent: complete, atSec: 30}, failureServer, false},
		{"FFmpeg killed in a cut-off file", failureEvidence{exit: killed, extent: cut, atSec: 60}, failureServer, false},
		{"encoder", failureEvidence{stderr: "[h264_nvenc @ 0x1] No capable devices found", exit: failed}, failureConversion, false},
		{"encoder, in a cut-off file", failureEvidence{stderr: "Error while opening encoder", exit: failed, extent: cut, atSec: 5}, failureConversion, false},
		{"words in the title", failureEvidence{stderr: path + ": Unknown encoder", exit: failed}, failureConversion, false},
		{"no output, no reason", failureEvidence{exit: clean, extent: complete, atSec: 30}, failureInterrupted, false},
		{"no output, no stated lengths", failureEvidence{exit: clean, extent: unstated, atSec: 60}, failureInterrupted, false},
		{"cut off", failureEvidence{exit: clean, extent: cut, atSec: 60}, failureUnreadable, false},
		{"cut off, but FFmpeg is still busy", failureEvidence{extent: cut, atSec: 60}, failureInterrupted, false},
		{"over before the stated length", failureEvidence{exit: clean, extent: complete, atSec: 60}, "", true},
	} {
		tc.ev.inputPath = path
		if got, ended := tc.ev.verdict(); got != tc.want || ended != tc.wantEnded {
			t.Errorf("%s: got %q ended=%v, want %q ended=%v", tc.name, got, ended, tc.want, tc.wantEnded)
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
		req := httptest.NewRequest(http.MethodGet, "/stream/hls/"+tok+"/index.m3u8", nil)
		req.Header.Set(ExplainHeader, "1")
		svc.ServeHLS(rec, req, tok, "index.m3u8")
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

func TestCanWriteTo(t *testing.T) {
	dir := t.TempDir()
	if !canWriteTo(dir) {
		t.Fatal("a writable folder was reported as full")
	}
	if left, _ := os.ReadDir(dir); len(left) != 0 {
		t.Fatalf("the check left %d files behind", len(left))
	}
	if !canWriteTo(filepath.Join(dir, "gone")) {
		t.Fatal("a removed session folder says nothing about the disk")
	}
	if os.Geteuid() == 0 {
		t.Skip("root ignores permissions")
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0o700)
	if canWriteTo(dir) {
		t.Fatal("a read-only folder was reported as writable")
	}
}
