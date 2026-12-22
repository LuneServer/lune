package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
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

	// Renegotiating mid-viewing (seek, quality or audio change) continues the same history row,
	// and so does stopping and renegotiating (as the Apple client seeks) within a few minutes.
	negotiate := func() stream.PlaybackPlan {
		t.Helper()
		rec := doJSON(t, h, http.MethodPost, "/api/v1/items/"+itemID+"/playback", map[string]any{"client_name": "Lune Web", "start_position_ms": 60000}, cookie, "")
		var p stream.PlaybackPlan
		_ = json.Unmarshal(rec.Body.Bytes(), &p)
		if p.SessionID == "" {
			t.Fatalf("no session in plan: %s", rec.Body.String())
		}
		return p
	}
	plan2 := negotiate()
	doJSON(t, h, http.MethodPut, "/api/v1/items/"+itemID+"/progress", map[string]any{"position_ms": 61000, "session_id": plan2.SessionID}, cookie, "")
	if rec = doJSON(t, h, http.MethodDelete, "/api/v1/playback/sessions/"+plan2.SessionID, nil, cookie, ""); rec.Code >= 300 {
		t.Fatalf("stop session status = %d: %s", rec.Code, rec.Body.String())
	}
	plan3 := negotiate()
	doJSON(t, h, http.MethodPut, "/api/v1/items/"+itemID+"/progress", map[string]any{"position_ms": 62000, "session_id": plan3.SessionID}, cookie, "")
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history", nil, cookie, "")
	hist = PlaybackHistoryResponse{}
	_ = json.Unmarshal(rec.Body.Bytes(), &hist.Body)
	if hist.Body.Total != 1 || hist.Body.Entries[0].PositionMS != 62000 || hist.Body.AsOf.IsZero() {
		t.Fatalf("stitched history = %+v", hist.Body)
	}

	// Filters, search and sorting go through the API; bad dates are rejected.
	for path, want := range map[string]int{
		"/api/v1/playback/history?q=arrival":                  1,
		"/api/v1/playback/history?q=nomatch":                  0,
		"/api/v1/playback/history?mode=direct":                1,
		"/api/v1/playback/history?mode=transcode":             0,
		"/api/v1/playback/history?sort=duration&order=asc":    1,
		"/api/v1/admin/playback/history?q=dan":                1,
		"/api/v1/playback/history?item_id=" + itemID:          1,
		"/api/v1/playback/history?item_id=other":              0,
		"/api/v1/playback/history?plays_only=true":            0,
		"/api/v1/playback/history?as_of=2000-01-01T00:00:00Z": 0,
		"/api/v1/playback/history?tz=Europe/London&days=7":    1,
		"/api/v1/playback/history?tz=Not/AZone&days=7":        1,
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
	for _, path := range []string{
		"/api/v1/playback/history?from=garbage",
		"/api/v1/playback/history?series_title=Show",
		"/api/v1/playback/history?as_of=yesterday",
	} {
		if rec = doJSON(t, h, http.MethodGet, path, nil, cookie, ""); rec.Code != http.StatusUnprocessableEntity {
			t.Fatalf("%s status = %d, want 422", path, rec.Code)
		}
	}

	// Bounded ranges carry the previous range's totals; all-time ranges have none.
	var stats PlaybackStatsDTO
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/stats?days=7", nil, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &stats)
	if stats.Previous == nil || stats.Previous.Plays != 0 {
		t.Fatalf("7-day stats previous = %+v", stats.Previous)
	}
	stats = PlaybackStatsDTO{}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/stats", nil, cookie, "")
	_ = json.Unmarshal(rec.Body.Bytes(), &stats)
	if stats.Previous != nil || len(stats.Daily) == 0 {
		t.Fatalf("all-time stats previous = %+v daily = %d", stats.Previous, len(stats.Daily))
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

// A history row outlives its title and doesn't know what was watched later. item_state adds both,
// within what the viewer may see, and only when asked.
func TestPlaybackHistoryItemState(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()
	mediaRoot := t.TempDir()
	for _, name := range []string{"Arrival (2016)", "Alien (1979)", "Memento (2000)", "Gone (2001)"} {
		if err := os.WriteFile(filepath.Join(mediaRoot, name+".mp4"), []byte(name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		Library:   library.NewService(db, stubProber{}, nil),
		StartedAt: time.Now(),
	})
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{"username": "dan", "password": "orbit-secret-99"}, nil, "")
	admin := rec.Result().Cookies()[0]
	rec = doJSON(t, h, http.MethodPost, "/api/v1/libraries", map[string]any{"name": "Movies", "kind": "movies", "root_path": mediaRoot}, admin, "")
	var lib LibraryDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &lib)
	doJSON(t, h, http.MethodPost, "/api/v1/libraries/"+lib.ID+"/scan?sync=true", nil, admin, "")

	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{"username": "alice", "password": "orbit-secret-98", "role": "member"}, admin, "")
	var alice struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &alice)
	if alice.ID == "" {
		t.Fatalf("create user = %d: %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{"username": "alice", "password": "orbit-secret-98"}, nil, "")
	cookie := rec.Result().Cookies()[0]

	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{})
	if err != nil || len(items) != 4 {
		t.Fatalf("items = %d, %v", len(items), err)
	}
	start := time.Now().UTC().Add(-2 * time.Hour)
	ids := map[string]string{}
	for _, item := range items {
		ids[item.Title] = item.ID
		for i, pos := range []int64{0, 600_000} {
			if err := db.RecordHistoryHeartbeat(ctx, store.HistoryHeartbeat{
				SessionID: "s-" + item.Title, UserID: alice.ID, Item: item, Mode: "direct",
				PositionMS: pos, DurationMS: 6_000_000, At: start.Add(time.Duration(i) * 10 * time.Minute),
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
	done := true
	if _, err := db.UpsertPlaybackProgress(ctx, alice.ID, ids["Memento"], 6_000_000, 6_000_000, &done); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpsertPlaybackProgress(ctx, alice.ID, ids["Arrival"], 900_000, 6_000_000, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DeleteMediaItemsByIDs(ctx, []string{ids["Gone"]}); err != nil {
		t.Fatal(err)
	}
	if rec = doJSON(t, h, http.MethodPatch, "/api/v1/items/"+ids["Alien"]+"/metadata", map[string]any{"content_rating": "R"}, admin, ""); rec.Code != http.StatusOK {
		t.Fatalf("rate Alien = %d: %s", rec.Code, rec.Body.String())
	}
	if rec = doJSON(t, h, http.MethodPatch, "/api/v1/items/"+ids["Arrival"]+"/metadata", map[string]any{"content_rating": "PG"}, admin, ""); rec.Code != http.StatusOK {
		t.Fatalf("rate Arrival = %d: %s", rec.Code, rec.Body.String())
	}
	doJSON(t, h, http.MethodPatch, "/api/v1/items/"+ids["Memento"]+"/metadata", map[string]any{"content_rating": "PG"}, admin, "")
	if rec = doJSON(t, h, http.MethodPatch, "/api/v1/admin/users/"+alice.ID, map[string]any{"max_content_rating": "PG-13"}, admin, ""); rec.Code != http.StatusOK {
		t.Fatalf("cap alice = %d: %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history", nil, cookie, "")
	if body := rec.Body.String(); rec.Code != http.StatusOK || strings.Contains(body, `"item":`) || strings.Contains(body, `"progress":`) {
		t.Fatalf("plain history = %d: %s", rec.Code, body)
	}

	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history?item_state=true", nil, cookie, "")
	var hist PlaybackHistoryResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &hist.Body); err != nil || hist.Body.Total != 3 {
		t.Fatalf("history = %s (%v)", rec.Body.String(), err)
	}
	got := map[string]PlaybackHistoryEntryDTO{}
	for _, e := range hist.Body.Entries {
		got[e.Title] = e
	}
	if e := got["Arrival"]; e.Item == nil || e.Item.ID != e.ItemID || e.Progress == nil || e.Progress.PositionMS != 900_000 || e.Progress.Completed {
		t.Errorf("Arrival = %+v", e)
	}
	if e := got["Memento"]; e.Completed || e.Progress == nil || !e.Progress.Completed {
		t.Errorf("Memento, finished after this session = %+v", e)
	}
	if e := got["Gone"]; e.Title == "" || e.Item != nil || e.Progress != nil {
		t.Errorf("a removed title = %+v", e)
	}
	if e, ok := got["Alien"]; ok {
		t.Errorf("a title above the viewer's age rating is named: %+v", e)
	}

	// The same for every way of asking, with nothing to say that something was left out.
	for _, path := range []string{"history", "history?q=alien", "history?item_id=" + ids["Alien"], "stats", "stats?item_id=" + ids["Alien"]} {
		rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/"+path, nil, cookie, "")
		if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "Alien") || strings.Contains(rec.Body.String(), ids["Alien"]) {
			t.Errorf("%s = %d: %s", path, rec.Code, rec.Body.String())
		}
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/playback/history?q=alien", nil, admin, "")
	if !strings.Contains(rec.Body.String(), ids["Alien"]) {
		t.Errorf("Console history lost Alien: %s", rec.Body.String())
	}
	doJSON(t, h, http.MethodPatch, "/api/v1/admin/users/"+alice.ID, map[string]any{"max_content_rating": ""}, admin, "")
	rec = doJSON(t, h, http.MethodGet, "/api/v1/playback/history?q=alien", nil, cookie, "")
	if !strings.Contains(rec.Body.String(), ids["Alien"]) {
		t.Errorf("Alien didn't come back with access: %s", rec.Body.String())
	}
}

// Custom dates cover whole days in the viewer's zone, also when one is 23 or 25 hours long.
func TestHistoryDatesAcrossClockChanges(t *testing.T) {
	london, err := time.LoadLocation("Europe/London")
	if err != nil {
		t.Skipf("no tzdata: %v", err)
	}
	for _, c := range []struct{ from, to, until, prevSince string }{
		{"2026-10-25", "2026-10-25", "2026-10-26", "2026-10-24"},
		{"2026-03-29", "2026-03-29", "2026-03-30", "2026-03-28"},
		{"2026-03-30", "2026-04-01", "2026-04-02", "2026-03-27"},
		{"2026-06-10", "2026-06-11", "2026-06-12", "2026-06-08"},
	} {
		day := func(s string) time.Time {
			d, err := time.ParseInLocation("2006-01-02", s, london)
			if err != nil {
				t.Fatal(err)
			}
			return d
		}
		f, err := parseHistoryFilter(HistoryQuery{From: c.from, To: c.to, TZ: "Europe/London"})
		if err != nil || !f.Since.Equal(day(c.from)) || !f.Until.Equal(day(c.until)) {
			t.Errorf("%s to %s = %v until %v (%v)", c.from, c.to, f.Since, f.Until, err)
		}
		prev, ok := previousHistoryFilter(f)
		if !ok || !prev.Since.Equal(day(c.prevSince)) || !prev.Until.Equal(f.Since) {
			t.Errorf("before %s to %s = %v until %v", c.from, c.to, prev.Since, prev.Until)
		}
	}
}
