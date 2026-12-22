package stream

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The Apple and Android apps hand a converted stream to the system's player. It plays over a segment
// with nothing in it and ends the film, but takes an error status for a broken stream. So a request
// without ExplainHeader must get the status, headers and body it always got.

type explainFixture struct {
	svc    *Service
	starts func() int
	fault  func(bool)
	// finished waits for FFmpeg to have converted all there is.
	finished func(session string)
	get      func(session, file string, header ...string) *httptest.ResponseRecorder
}

// newExplainFixture serves a film with 8 s of picture and sound that says it is 20 s long.
func newExplainFixture(t *testing.T, args ...string) explainFixture {
	t.Helper()
	tr, _, starts, fault := faultyFFmpeg(t)
	svc, _, member, item, _ := setupStreamHardeningTest(t)
	svc.transcoder.ffmpegBin, svc.transcoder.hwAccel = tr.ffmpegBin, HWAccelNone
	film := filepath.Join(t.TempDir(), "film.mkv")
	makeVideo(t, film, append([]string{"-t", "8"}, args...)...)
	b, err := os.ReadFile(film)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(item.FilePath, b, 0o600); err != nil {
		t.Fatal(err)
	}
	get := func(session, file string, header ...string) *httptest.ResponseRecorder {
		t.Helper()
		now := svc.now().UTC()
		svc.mu.Lock()
		if svc.active[session] == nil {
			svc.active[session] = &ActiveStream{
				SessionID: session, UserID: member.ID, ItemID: item.ID, Mode: "transcode",
				DurationMS: 20_000, VideoCodec: "h264", StartedAt: now, LastSeenAt: now,
			}
		}
		svc.mu.Unlock()
		tok, err := SignToken(svc.secret, TokenClaims{
			SessionID: session, UserID: member.ID, ItemID: item.ID, Mode: "transcode",
			ExpiresAt: now.Add(streamTokenTTL).Unix(),
		})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodGet, "/stream/hls/"+tok+"/"+file, nil)
		for i := 0; i+1 < len(header); i += 2 {
			req.Header.Set(header[i], header[i+1])
		}
		rec := httptest.NewRecorder()
		svc.ServeHLS(rec, req, tok, file)
		return rec
	}
	finished := func(session string) {
		svc.transcoder.mu.Lock()
		done := svc.transcoder.sessions[session].done
		svc.transcoder.mu.Unlock()
		<-done
	}
	return explainFixture{finished: finished, svc: svc, starts: starts, fault: fault, get: get}
}

func wantUnexplained(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	for name := range rec.Header() {
		if strings.HasPrefix(name, "X-Lune-") {
			t.Errorf("got %s: %s, which only the web player asks for", name, rec.Header().Get(name))
		}
	}
}

func TestOtherPlayersGetEmptySegmentsAsTheyAre(t *testing.T) {
	for name, args := range map[string][]string{
		"the film is over":       nil,
		"nothing says it's over": {"-f", "mpegts"},
	} {
		t.Run(name, func(t *testing.T) {
			f := newExplainFixture(t, args...)
			if rec := f.get("app", "index.m3u8"); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "seg_00006.m4s") {
				t.Fatalf("playlist: %d %q", rec.Code, rec.Body)
			}
			f.finished("app")
			for _, file := range []string{"seg_00004.m4s", "seg_00005.m4s", "seg_00004.m4s"} {
				rec := f.get("app", file)
				wantUnexplained(t, rec)
				if rec.Code != http.StatusOK || rec.Body.Len() == 0 || rec.Body.Len() > maxEmptySegmentBytes {
					t.Fatalf("%s: status %d with %d bytes, want 200 with the empty segment FFmpeg wrote", file, rec.Code, rec.Body.Len())
				}
				if got := rec.Header().Get("Cache-Control"); got != "private, max-age=3600" {
					t.Errorf("%s: Cache-Control %q", file, got)
				}
			}
			before := f.starts()
			f.get("app", "seg_00004.m4s")
			if f.starts() != before {
				t.Error("a segment that is on disk must not start FFmpeg again")
			}
		})
	}
}

func TestOtherPlayersGetFailuresAsTheyAre(t *testing.T) {
	f := newExplainFixture(t)
	f.fault(true)
	for range 2 {
		rec := f.get("app", "index.m3u8")
		wantUnexplained(t, rec)
		if rec.Code != http.StatusBadGateway || rec.Body.String() != "stream unavailable\n" || rec.Header().Get("Cache-Control") != "" {
			t.Fatalf("got %d %q %v", rec.Code, rec.Body, rec.Header())
		}
	}
	f.fault(false)
	before := f.starts()
	if rec := f.get("app", "index.m3u8"); rec.Code != http.StatusBadGateway || f.starts() != before {
		t.Fatalf("got %d after %d more starts, want the same answer as before", rec.Code, f.starts()-before)
	}
}

func TestWebPlayerIsToldWhy(t *testing.T) {
	web := []string{ExplainHeader, "1"}

	f := newExplainFixture(t)
	f.get("web", "index.m3u8", web...)
	f.finished("web")
	rec := f.get("web", "seg_00004.m4s", web...)
	if rec.Code != http.StatusBadGateway || rec.Header().Get(StreamEndedHeader) != "1" {
		t.Errorf("past the end: %d %v, want 502 and the end", rec.Code, rec.Header())
	}
	if rec = f.get("web", "seg_00001.m4s", web...); rec.Code != http.StatusOK {
		t.Errorf("a real segment: %d", rec.Code)
	}
	for at, want := range map[string]string{"8000": "", "3000": failureInterrupted} {
		rec = f.get("web", "index.m3u8", ExplainAtHeader, at)
		if ended := rec.Header().Get(StreamEndedHeader) == "1"; rec.Code != http.StatusNoContent || ended != (want == "") || rec.Header().Get(StreamFailureHeader) != want {
			t.Errorf("asked about %s ms: %d %v", at, rec.Code, rec.Header())
		}
	}
	if rec = f.get("web", "index.m3u8", ExplainAtHeader, "soon"); rec.Code != http.StatusBadRequest {
		t.Errorf("a position that isn't a number: %d", rec.Code)
	}

	// Nothing in this layout says where the film ends, so the answer is that it isn't known.
	f = newExplainFixture(t, "-f", "mpegts")
	f.get("web", "index.m3u8", web...)
	f.finished("web")
	before := f.starts()
	for range maxFailedStarts + 3 {
		rec = f.get("web", "seg_00004.m4s", web...)
		if rec.Code != http.StatusBadGateway || rec.Header().Get(StreamFailureHeader) != failureInterrupted || rec.Header().Get(StreamEndedHeader) != "" {
			t.Fatalf("unsure: %d %v", rec.Code, rec.Header())
		}
	}
	if n := f.starts() - before; n != maxFailedStarts {
		t.Errorf("FFmpeg started %d times for an empty segment, want %d", n, maxFailedStarts)
	}

	f = newExplainFixture(t)
	f.fault(true)
	f.get("web", "index.m3u8", web...)
	f.fault(false)
	if rec = f.get("web", "index.m3u8", web...); rec.Code != http.StatusOK {
		t.Errorf("asking again after a failed start: %d", rec.Code)
	}
}
