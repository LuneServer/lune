package store

import (
	"context"
	"testing"
	"time"
)

func TestPlaybackHistoryHeartbeatAndStats(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	if err := s.CreateInitialAdmin(ctx, User{ID: "u1", Username: "dan", DisplayName: "Dan", PasswordHash: "x", Role: "admin"}); err != nil {
		t.Fatalf("CreateInitialAdmin: %v", err)
	}
	ep := MediaItem{ID: "e1", LibraryID: "lib1", Kind: "episode", Title: "Pilot", SeriesTitle: "Show", DurationMS: 1_200_000}
	movie := MediaItem{ID: "m1", LibraryID: "lib2", Kind: "movie", Title: "Arrival", DurationMS: 7_000_000}
	t0 := time.Date(2026, 12, 1, 20, 0, 0, 0, time.UTC)

	beat := func(session string, item MediaItem, mode string, pos int64, at time.Time, done bool) {
		t.Helper()
		if err := s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: session, UserID: "u1", Item: item, Mode: mode, ClientName: "web", PositionMS: pos, At: at, Completed: done}); err != nil {
			t.Fatalf("heartbeat: %v", err)
		}
	}
	// Session A: three 10s heartbeats while playing, then a paused beat (same position) and a
	// two-hour gap that must be capped.
	beat("a", ep, "direct", 0, t0, false)
	beat("a", ep, "direct", 10_000, t0.Add(10*time.Second), false)
	beat("a", ep, "direct", 20_000, t0.Add(20*time.Second), false)
	beat("a", ep, "direct", 20_000, t0.Add(30*time.Second), false) // paused: not counted
	beat("a", ep, "direct", 30_000, t0.Add(2*time.Hour), true)     // capped at 60s
	// Session B: opened and abandoned immediately — not a play.
	beat("b", movie, "transcode", 0, t0.Add(time.Hour), false)

	all := HistoryFilter{}
	entries, total, err := s.ListPlaybackHistory(ctx, all, 10, 0)
	if err != nil || total != 2 || len(entries) != 2 {
		t.Fatalf("list: %v total=%d entries=%d", err, total, len(entries))
	}
	var a PlaybackHistoryEntry
	for _, e := range entries {
		if e.SessionID == "a" {
			a = e
		}
	}
	if a.WatchedMS != 80_000 || !a.Completed || a.Username != "dan" || a.Title != "Pilot" {
		t.Fatalf("session a = %+v, want watched 80000 completed", a)
	}

	st, err := s.PlaybackHistoryStats(ctx, all, true)
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	if st.Plays != 1 || st.WatchedMS != 80_000 || st.UniqueItems != 1 {
		t.Fatalf("totals = %+v", st)
	}
	if len(st.TopTitles) != 1 || st.TopTitles[0].Title != "Show" || st.TopTitles[0].Kind != "series" {
		t.Fatalf("top titles = %+v", st.TopTitles)
	}
	if len(st.ByMode) != 2 || st.ByMode[0].Mode != "direct" {
		t.Fatalf("by mode = %+v", st.ByMode)
	}
	if len(st.ByUser) != 1 || st.ByUser[0].Username != "dan" {
		t.Fatalf("by user = %+v", st.ByUser)
	}
	if len(st.Daily) != 1 || st.Daily[0].Day != "2026-12-01" {
		t.Fatalf("daily = %+v", st.Daily)
	}

	// Library restriction hides other libraries; an empty allow-list hides everything.
	_, total, _ = s.ListPlaybackHistory(ctx, HistoryFilter{RestrictLibraries: true, LibraryIDs: []string{"lib2"}}, 10, 0)
	if total != 1 {
		t.Fatalf("restricted total = %d, want 1", total)
	}
	_, total, _ = s.ListPlaybackHistory(ctx, HistoryFilter{RestrictLibraries: true}, 10, 0)
	if total != 0 {
		t.Fatalf("empty allow-list total = %d, want 0", total)
	}
	// Since filter.
	_, total, _ = s.ListPlaybackHistory(ctx, HistoryFilter{Since: t0.Add(30 * time.Minute)}, 10, 0)
	if total != 1 {
		t.Fatalf("since total = %d, want 1", total)
	}
}
