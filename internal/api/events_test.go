package api

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

type sseFrame struct {
	Event string
	Data  events.Event
}

// pipeResponseWriter implements http.ResponseWriter and http.Flusher over an io.Pipe,
// allowing live SSE tests through the full middleware stack without binding TCP ports.
type pipeResponseWriter struct {
	header      http.Header
	code        int
	pw          *io.PipeWriter
	wroteHeader chan struct{}
	once        sync.Once
}

func newPipeResponseWriter() (*pipeResponseWriter, *io.PipeReader) {
	pr, pw := io.Pipe()
	return &pipeResponseWriter{
		header:      make(http.Header),
		pw:          pw,
		wroteHeader: make(chan struct{}),
	}, pr
}

func (w *pipeResponseWriter) Header() http.Header { return w.header }

func (w *pipeResponseWriter) WriteHeader(code int) {
	w.once.Do(func() {
		w.code = code
		close(w.wroteHeader)
	})
}

func (w *pipeResponseWriter) Write(p []byte) (int, error) {
	w.WriteHeader(http.StatusOK)
	return w.pw.Write(p)
}

func (w *pipeResponseWriter) Flush() {}

func readSSEFrames(t *testing.T, r io.Reader) (<-chan sseFrame, <-chan struct{}) {
	t.Helper()
	ch := make(chan sseFrame, 16)
	connected := make(chan struct{})
	var connOnce sync.Once
	go func() {
		defer close(ch)
		scanner := bufio.NewScanner(r)
		var evName string
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, ": connected") {
				connOnce.Do(func() { close(connected) })
			} else if strings.HasPrefix(line, "event:") {
				evName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				raw := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
				var ev events.Event
				if err := json.Unmarshal([]byte(raw), &ev); err == nil {
					ch <- sseFrame{Event: evName, Data: ev}
				}
				evName = ""
			}
		}
	}()
	return ch, connected
}

func TestEventsSSERequiresAuth(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		StartedAt: time.Now(),
	})

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/events", nil)
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without auth, got %d", rec.Code)
	}
}

func TestEventsSSEScanACLAndUserScoping(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	hub := events.NewHub(ctx)
	defer hub.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Events:    hub,
		StartedAt: time.Now(),
	})

	// Bootstrap admin.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	adminCookie := rec.Result().Cookies()[0]

	// Create two libraries: A (shared with restricted member) and B (admin only).
	rootA := t.TempDir()
	rootB := t.TempDir()
	libA, err := libSvc.CreateLibrary(ctx, "Movies", "movies", rootA)
	if err != nil {
		t.Fatalf("CreateLibrary A: %v", err)
	}
	libB, err := libSvc.CreateLibrary(ctx, "Vault", "movies", rootB)
	if err != nil {
		t.Fatalf("CreateLibrary B: %v", err)
	}

	// Create a restricted user with access ONLY to libA.
	createUserRec := doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username":      "maya",
		"password":      "maya-secret-99",
		"role":          "member",
		"all_libraries": false,
		"library_ids":   []string{libA.ID},
	}, adminCookie, "")
	if createUserRec.Code != http.StatusCreated {
		t.Fatalf("create restricted user status = %d body=%s", createUserRec.Code, createUserRec.Body.String())
	}
	loginRec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "maya",
		"password": "maya-secret-99",
	}, nil, "")
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login maya status = %d", loginRec.Code)
	}
	mayaCookie := loginRec.Result().Cookies()[0]

	openStream := func(cookie *http.Cookie) (context.CancelFunc, <-chan sseFrame) {
		streamCtx, cancel := context.WithCancel(ctx)
		req := httptest.NewRequest(http.MethodGet, "/api/v1/events", nil).WithContext(streamCtx)
		req.AddCookie(cookie)
		// Explicitly ask for gzip to verify CompressMiddleware bypasses SSE.
		req.Header.Set("Accept-Encoding", "gzip")

		pw, pr := newPipeResponseWriter()
		go func() {
			h.ServeHTTP(pw, req)
			_ = pw.pw.Close()
		}()

		select {
		case <-pw.wroteHeader:
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for SSE response headers")
		}
		if pw.code != http.StatusOK {
			t.Fatalf("SSE status = %d", pw.code)
		}
		if ct := pw.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
			t.Fatalf("unexpected Content-Type: %q", ct)
		}
		if ce := pw.Header().Get("Content-Encoding"); ce != "" {
			t.Fatalf("SSE must not be compressed, got Content-Encoding=%q", ce)
		}
		if xb := pw.Header().Get("X-Accel-Buffering"); xb != "no" {
			t.Fatalf("expected X-Accel-Buffering=no, got %q", xb)
		}

		frames, connected := readSSEFrames(t, pr)
		select {
		case <-connected:
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for initial SSE connected comment")
		}
		return func() {
			cancel()
			_ = pr.Close()
		}, frames
	}

	closeAdmin, adminFrames := openStream(adminCookie)
	defer closeAdmin()
	closeMaya, mayaFrames := openStream(mayaCookie)
	defer closeMaya()

	// 1. Add a file to libB (restricted) and scan: admin sees it, maya does NOT.
	if err := os.WriteFile(filepath.Join(rootB, "Secret Movie (2024).mkv"), []byte("video"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := libSvc.ScanSync(ctx, libB.ID, false); err != nil {
		t.Fatalf("ScanSync libB: %v", err)
	}

	select {
	case frame := <-adminFrames:
		if frame.Event != events.TypeLibraryUpdated || frame.Data.LibraryID != libB.ID || frame.Data.Added != 1 {
			t.Fatalf("admin unexpected frame for libB: %+v", frame)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("admin timed out waiting for libB scan event")
	}

	select {
	case frame := <-mayaFrames:
		t.Fatalf("restricted user maya should not receive libB event, got %+v", frame)
	case <-time.After(100 * time.Millisecond):
	}

	// 2. Add a file to libA (shared) and scan: BOTH admin and maya receive library.updated.
	if err := os.WriteFile(filepath.Join(rootA, "Public Movie (2024).mkv"), []byte("video"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := libSvc.ScanSync(ctx, libA.ID, false); err != nil {
		t.Fatalf("ScanSync libA: %v", err)
	}

	for name, ch := range map[string]<-chan sseFrame{"admin": adminFrames, "maya": mayaFrames} {
		select {
		case frame := <-ch:
			if frame.Event != events.TypeLibraryUpdated || frame.Data.LibraryID != libA.ID || frame.Data.Added != 1 {
				t.Fatalf("%s unexpected frame for libA: %+v", name, frame)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("%s timed out waiting for libA scan event", name)
		}
	}

	// 3. Re-scanning libA with no changes emits NO event.
	if _, err := libSvc.ScanSync(ctx, libA.ID, false); err != nil {
		t.Fatalf("repeat ScanSync libA: %v", err)
	}
	select {
	case frame := <-adminFrames:
		t.Fatalf("no-op scan should not emit event, got %+v", frame)
	case <-time.After(100 * time.Millisecond):
	}

	// 4. Maya adds the movie to her watchlist: only maya receives user.state_changed.
	items, _, err := libSvc.ListItems(ctx, store.MediaListFilter{LibraryID: libA.ID})
	if err != nil || len(items) != 1 {
		t.Fatalf("ListItems libA: %v, len=%d", err, len(items))
	}
	wlRec := doJSON(t, h, http.MethodPut, "/api/v1/users/me/watchlist/"+items[0].ID, nil, mayaCookie, "")
	if wlRec.Code != http.StatusOK {
		t.Fatalf("add watchlist status = %d", wlRec.Code)
	}

	select {
	case frame := <-mayaFrames:
		if frame.Event != events.TypeUserStateChanged || frame.Data.Reason != events.ReasonMarks {
			t.Fatalf("maya unexpected watchlist frame: %+v", frame)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("maya timed out waiting for watchlist event")
	}

	select {
	case frame := <-adminFrames:
		t.Fatalf("admin should not receive maya's user.state_changed, got %+v", frame)
	case <-time.After(100 * time.Millisecond):
	}
}

// An open connection must follow a limit an admin sets while it is open.
func TestLibraryEventsFollowLimitsSetWhileConnected(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "lune.db")
	db, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	authSvc := auth.NewService(db, nil)
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib", Name: "Films", Kind: "movies", RootPath: "/films"}); err != nil {
		t.Fatal(err)
	}
	connected := store.User{ID: "u", Username: "maya", PasswordHash: "hash", Role: "member", AllLibraries: true}
	if err := db.CreateUser(ctx, connected); err != nil {
		t.Fatal(err)
	}
	scan := events.Event{Type: events.TypeLibraryUpdated, LibraryID: "lib", Added: 3, Updated: 2, Removed: 1}
	change := func(query string) {
		t.Helper()
		if _, err := raw.ExecContext(ctx, query); err != nil {
			t.Fatal(err)
		}
	}

	if got, ok := filterEventForUser(ctx, authSvc, connected, scan); !ok || got != scan {
		t.Fatalf("without a limit: %+v, %v", got, ok)
	}
	change(`UPDATE users SET max_content_rating = 'PG' WHERE id = 'u'`)
	if got, ok := filterEventForUser(ctx, authSvc, connected, scan); !ok || got.LibraryID != "lib" || got.Added+got.Updated+got.Removed != 0 {
		t.Errorf("with an age limit: %+v, %v; want the event without numbers", got, ok)
	}
	// An admin away from home is a member on this connection, whatever the account says.
	change(`UPDATE users SET role = 'admin' WHERE id = 'u'`)
	if got, _ := filterEventForUser(ctx, authSvc, connected, scan); got.Added != 0 {
		t.Errorf("the account's role undid the connection's: %+v", got)
	}
	change(`UPDATE users SET role = 'member', all_libraries = 0 WHERE id = 'u'`)
	if got, ok := filterEventForUser(ctx, authSvc, connected, scan); ok {
		t.Errorf("library taken away: still told %+v", got)
	}
	if got, ok := filterEventForUser(ctx, authSvc, connected, events.Event{Type: events.TypeLibraryDeleted, LibraryID: "lib"}); !ok || got.LibraryID != "" {
		t.Errorf("deleted library: %+v, %v; want it unnamed", got, ok)
	}
	change(`UPDATE users SET disabled = 1 WHERE id = 'u'`)
	if _, ok := filterEventForUser(ctx, authSvc, connected, scan); ok {
		t.Error("a disabled account is still told about libraries")
	}
}
