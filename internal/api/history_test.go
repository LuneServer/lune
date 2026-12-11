package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
)

func TestPlaybackHistoryEndpoints(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	_ = os.WriteFile(filepath.Join(mediaRoot, "Arrival (2016).mp4"), []byte("0123456789"), 0o644)

	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatalf("stream.NewService: %v", err)
	}
	defer streamSvc.Shutdown()
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		Library:   library.NewService(db, stubProber{}, nil),
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	cookie := rec.Result().Cookies()[0]
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{"name": "Movies", "kind": "movies", "root_path": mediaRoot}, cookie, "")
	var lib LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &lib)
	doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+lib.ID+"/scan?sync=true", nil, cookie, "")
	rec = doJSON(t, h, http.MethodGet, "/api/v1/items", nil, cookie, "")
	var items struct {
		Items []MediaItemSummaryDTO `json:"items"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &items)
	if len(items.Items) != 1 {
		t.Fatalf("expected 1 item, got %d", len(items.Items))
	}
	itemID := items.Items[0].ID

	rec = doJSON(t, h, http.MethodPost, "/api/v1/items/"+itemID+"/playback", map[string]any{"client_name": "Lune Web"}, cookie, "")
	var plan stream.PlaybackPlan
	_ = json.Unmarshal(rec.Body.Bytes(), &plan)
	if plan.SessionID == "" {
		t.Fatalf("no session in plan: %s", rec.Body.String())
	}

	for _, pos := range []int{1000, 2000} {
		rec = doJSON(t, h, http.MethodPut, "/api/v1/items/"+itemID+"/progress", map[string]any{"position_ms": pos, "session_id": plan.SessionID}, cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("progress status = %d: %s", rec.Code, rec.Body.String())
		}
	}

	var hist PlaybackHistoryResponse
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history", nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("history status = %d: %s", rec.Code, rec.Body.String())
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &hist.Body)
	if hist.Body.Total != 1 || hist.Body.Entries[0].ItemID != itemID || hist.Body.Entries[0].Mode != "direct" || hist.Body.Entries[0].ClientName != "Lune Web" {
		t.Fatalf("history = %+v", hist.Body)
	}

	// A progress report without session_id still lands on the user's active session for the item.
	doJSON(t, h, http.MethodPut, "/api/v1/items/"+itemID+"/progress", map[string]any{"position_ms": 3000}, cookie, "")
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history", nil, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &hist.Body)
	if hist.Body.Total != 1 || hist.Body.Entries[0].PositionMS != 3000 {
		t.Fatalf("fallback history = %+v", hist.Body)
	}

	// The live session in the admin overview carries the latest reported position (extrapolated while playing).
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/streams", nil, cookie, "")
	var live struct {
		Streams []stream.ActiveStream `json:"streams"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &live)
	if len(live.Streams) != 1 || live.Streams[0].PositionMS < 3000 || live.Streams[0].PositionMS > 8000 || live.Streams[0].Paused {
		t.Fatalf("active streams = %+v", live.Streams)
	}

	// A paused report freezes the position instead of extrapolating it.
	doJSON(t, h, http.MethodPut, "/api/v1/items/"+itemID+"/progress", map[string]any{"position_ms": 4000, "session_id": plan.SessionID, "paused": true}, cookie, "")
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/streams", nil, cookie, "")
	live.Streams = nil
	_ = json.Unmarshal(rec.Body.Bytes(), &live)
	if len(live.Streams) != 1 || !live.Streams[0].Paused || live.Streams[0].PositionMS != 4000 {
		t.Fatalf("paused stream = %+v", live.Streams)
	}

	// Filters, search and sorting go through the API; bad dates are rejected.
	for path, want := range map[string]int{
		"/api/v1/playback/history?q=arrival":               1,
		"/api/v1/playback/history?q=nomatch":               0,
		"/api/v1/playback/history?mode=direct":             1,
		"/api/v1/playback/history?mode=transcode":          0,
		"/api/v1/playback/history?sort=duration&order=asc": 1,
		"/api/v1/admin/playback/history?q=dan":             1,
	} {
		rec = doJSON(t, h, http.MethodGet, path, nil, cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d: %s", path, rec.Code, rec.Body.String())
		}
		var got PlaybackHistoryResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &got.Body)
		if got.Body.Total != want {
			t.Fatalf("%s total = %d, want %d", path, got.Body.Total, want)
		}
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history?from=garbage", nil, cookie, "")
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("bad from status = %d, want 422", rec.Code)
	}

	for _, path := range []string{"/api/v1/playback/history/options", "/api/v1/admin/playback/history/options", "/api/v1/playback/stats", "/api/v1/admin/playback/stats", "/api/v1/admin/playback/history"} {
		rec = doJSON(t, h, http.MethodGet, path, nil, cookie, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d: %s", path, rec.Code, rec.Body.String())
		}
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history", nil, nil, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated history status = %d, want 401", rec.Code)
	}
}
