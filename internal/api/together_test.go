package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/together"
)

type rawSSEFrame struct {
	Event string
	Data  string
}

func readRawSSE(r *bufio.Scanner, out chan<- rawSSEFrame) {
	defer close(out)
	var name string
	for r.Scan() {
		line := r.Text()
		switch {
		case strings.HasPrefix(line, "event:"):
			name = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			out <- rawSSEFrame{Event: name, Data: strings.TrimSpace(strings.TrimPrefix(line, "data:"))}
			name = ""
		}
	}
}

func TestWatchTogetherEndToEnd(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	mgr := NewTogetherManager(ctx, db)
	defer mgr.Close()
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Together:  mgr,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "alex", "password": "orbit-secret-99"}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	alex := rec.Result().Cookies()[0]

	libA, err := libSvc.CreateLibrary(ctx, "Movies", "movies", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	libB, err := libSvc.CreateLibrary(ctx, "Vault", "movies", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range []store.MediaItem{
		{ID: "item-a", LibraryID: libA.ID, Kind: "movie", Title: "Arrival", SortTitle: "Arrival", FilePath: "/media/a.mkv", DurationMS: 600_000},
		{ID: "item-b", LibraryID: libB.ID, Kind: "movie", Title: "Vault", SortTitle: "Vault", FilePath: "/media/b.mkv", DurationMS: 900_000},
	} {
		if err := db.UpsertMediaItem(ctx, it); err != nil {
			t.Fatalf("UpsertMediaItem: %v", err)
		}
	}

	login := func(username string, libraryIDs []string) *http.Cookie {
		t.Helper()
		body := map[string]any{"username": username, "password": username + "-secret-99", "role": "member", "all_libraries": libraryIDs == nil}
		if libraryIDs != nil {
			body["library_ids"] = libraryIDs
		}
		if rec := doJSON(t, h, http.MethodPost, "/api/v1/admin/users", body, alex, ""); rec.Code != http.StatusCreated {
			t.Fatalf("create %s = %d %s", username, rec.Code, rec.Body.String())
		}
		rec := doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{"username": username, "password": username + "-secret-99"}, nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("login %s = %d", username, rec.Code)
		}
		return rec.Result().Cookies()[0]
	}
	sam := login("sam", nil)
	maya := login("maya", []string{libA.ID})

	decodeRoom := func(rec *httptest.ResponseRecorder) TogetherRoomResponseBody {
		t.Helper()
		var out TogetherRoomResponseBody
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode room: %v (%s)", err, rec.Body.String())
		}
		return out
	}

	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-a"}, nil, ""); rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous create = %d, want 401", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-b"}, maya, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("maya creating a room for a library she can't see = %d, want 403", rec.Code)
	}

	rec = doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-a", "start_position_ms": 30_000, "paused": true}, alex, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create room = %d %s", rec.Code, rec.Body.String())
	}
	created := decodeRoom(rec)
	roomID := created.Room.ID
	if created.Room.State != together.StatePaused || created.Room.PositionMS != 30_000 || created.MemberID == "" {
		t.Fatalf("unexpected room: %+v", created)
	}

	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/join", map[string]any{"code": "ZZZZZZ"}, sam, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("bad code = %d, want 404", rec.Code)
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/join", map[string]any{"code": strings.ToLower(created.Room.Code)}, sam, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("sam join = %d %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/join", map[string]any{"code": created.Room.Code}, maya, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("maya join = %d %s", rec.Code, rec.Body.String())
	}
	mayaMember := decodeRoom(rec).MemberID

	// Alex follows the room over SSE.
	streamCtx, cancelStream := context.WithCancel(ctx)
	defer cancelStream()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/together/"+roomID+"/events", nil).WithContext(streamCtx)
	req.AddCookie(alex)
	req.Header.Set("Accept-Encoding", "gzip")
	pw, pr := newPipeResponseWriter()
	go func() {
		h.ServeHTTP(pw, req)
		_ = pw.pw.Close()
	}()
	select {
	case <-pw.wroteHeader:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SSE headers")
	}
	if pw.code != http.StatusOK {
		t.Fatalf("SSE status = %d", pw.code)
	}
	if ce := pw.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("room SSE must not be compressed, got Content-Encoding=%q", ce)
	}
	frames := make(chan rawSSEFrame, 64)
	go readRawSSE(bufio.NewScanner(pr), frames)
	defer pr.Close()
	waitFor := func(desc string, match func(rawSSEFrame) bool) rawSSEFrame {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case f, ok := <-frames:
				if !ok {
					t.Fatalf("stream closed waiting for %s", desc)
				}
				if match(f) {
					return f
				}
			case <-deadline:
				t.Fatalf("timed out waiting for %s", desc)
			}
		}
	}
	stateIs := func(state string) func(rawSSEFrame) bool {
		return func(f rawSSEFrame) bool {
			var s together.RoomState
			return f.Event == "together.state" && json.Unmarshal([]byte(f.Data), &s) == nil && s.State == state
		}
	}
	waitFor("initial paused state", stateIs(together.StatePaused))

	// Everyone reports ready, then play starts on a shared countdown.
	for _, c := range []*http.Cookie{alex, sam, maya} {
		rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/heartbeat", map[string]any{"status": "ready", "position_ms": 30_000, "epoch": 0}, c, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("heartbeat = %d %s", rec.Code, rec.Body.String())
		}
		var hb together.HeartbeatAck
		_ = json.Unmarshal(rec.Body.Bytes(), &hb)
		if hb.ServerTimeMS == 0 {
			t.Fatalf("heartbeat missing server time: %s", rec.Body.String())
		}
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "play"}, sam, ""); rec.Code != http.StatusOK {
		t.Fatalf("sam play = %d %s", rec.Code, rec.Body.String())
	}
	waitFor("playing state", stateIs(together.StatePlaying))

	// Everyone can control by default.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "pause"}, maya, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("maya pause = %d %s", rec.Code, rec.Body.String())
	}
	waitFor("paused by maya", func(f rawSSEFrame) bool {
		var s together.RoomState
		return json.Unmarshal([]byte(f.Data), &s) == nil && s.State == together.StatePaused &&
			s.LastAction != nil && s.LastAction.DisplayName == "maya"
	})

	// Only the host changes settings.
	if rec := doJSON(t, h, http.MethodPatch, "/api/v1/together/"+roomID, map[string]any{"control_mode": "host"}, sam, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("sam settings = %d, want 403", rec.Code)
	}

	// Switching to an item in a library maya can't see: she stays in the room but can't watch,
	// and the room never reveals more than the item ID to her.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "set_item", "item_id": "item-b"}, alex, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("set_item = %d %s", rec.Code, rec.Body.String())
	}
	var afterSet together.RoomState
	_ = json.Unmarshal(rec.Body.Bytes(), &afterSet)
	for _, mb := range afterSet.Members {
		if mb.CanWatch != (mb.ID != mayaMember) {
			t.Fatalf("member %s can_watch = %v", mb.DisplayName, mb.CanWatch)
		}
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together/"+roomID+"/control", map[string]any{"action": "set_item", "item_id": "item-a", "base_seq": 1}, maya, ""); rec.Code != http.StatusConflict {
		t.Fatalf("stale set_item = %d, want 409", rec.Code)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/together", nil, maya, "")
	var overview TogetherOverviewResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &overview.Body)
	if rec.Code != http.StatusOK || overview.Body.Current == nil || overview.Body.Current.Room.ID != roomID {
		t.Fatalf("maya overview = %d %s", rec.Code, rec.Body.String())
	}

	// Sam leaves; the room carries on.
	if rec := doJSON(t, h, http.MethodDelete, "/api/v1/together/"+roomID+"/members/me", nil, sam, ""); rec.Code != http.StatusNoContent {
		t.Fatalf("sam leave = %d", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/together/"+roomID, nil, sam, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("sam get after leaving = %d, want 403", rec.Code)
	}

	// Admin view, then turning the feature off ends the room for everyone.
	if rec := doJSON(t, h, http.MethodGet, "/api/v1/admin/together", nil, maya, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("member admin view = %d, want 403", rec.Code)
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/together", nil, alex, "")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), roomID) {
		t.Fatalf("admin view = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/admin/together/config", map[string]any{"enabled": true, "max_participants": 40}, alex, ""); rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid config = %d, want 422", rec.Code)
	}
	if rec := doJSON(t, h, http.MethodPut, "/api/v1/admin/together/config", map[string]any{"enabled": false, "max_participants": 8}, alex, ""); rec.Code != http.StatusOK {
		t.Fatalf("disable = %d %s", rec.Code, rec.Body.String())
	}
	closed := waitFor("closed event", func(f rawSSEFrame) bool { return f.Event == "together.closed" })
	if !strings.Contains(closed.Data, together.CloseRoomEnded) {
		t.Fatalf("closed payload = %s", closed.Data)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/system/info", nil, nil, "")
	if !strings.Contains(rec.Body.String(), `"watch_together_enabled":false`) {
		t.Fatalf("system info should report Watch Together off: %s", rec.Body.String())
	}
	if raw, err := db.GetSetting(ctx, watchTogetherConfigKey); err != nil || !strings.Contains(raw, `"enabled":false`) {
		t.Fatalf("config not persisted: %q %v", raw, err)
	}
	if rec := doJSON(t, h, http.MethodPost, "/api/v1/together", map[string]any{"item_id": "item-a"}, alex, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("create while disabled = %d, want 403", rec.Code)
	}
}
