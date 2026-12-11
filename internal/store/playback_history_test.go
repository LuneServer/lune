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
	ep := MediaItem{ID: "e1", LibraryID: "lib1", Kind: "episode", Title: "Pilot", SeriesTitle: "Show", DurationMS: 1_200_000, VideoHeight: 1080}
	movie := MediaItem{ID: "m1", LibraryID: "lib2", Kind: "movie", Title: "Arrival", DurationMS: 7_000_000}
	t0 := time.Date(2026, 12, 1, 20, 0, 0, 0, time.UTC)

	ip := "192.168.0.5"
	beat := func(session string, item MediaItem, mode string, pos int64, at time.Time, done bool) {
		t.Helper()
		if err := s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: session, UserID: "u1", Item: item, Mode: mode, ClientName: "web", ClientIP: ip, VideoHDR: "", PositionMS: pos, At: at, Completed: done}); err != nil {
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
	ip = "8.8.8.8"
	beat("b", movie, "transcode", 0, t0.Add(time.Hour), false)

	all := HistoryFilter{}
	entries, total, err := s.ListPlaybackHistory(ctx, all, HistorySort{Desc: true}, 10, 0)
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
	_, total, _ = s.ListPlaybackHistory(ctx, HistoryFilter{RestrictLibraries: true, LibraryIDs: []string{"lib2"}}, HistorySort{}, 10, 0)
	if total != 1 {
		t.Fatalf("restricted total = %d, want 1", total)
	}
	_, total, _ = s.ListPlaybackHistory(ctx, HistoryFilter{RestrictLibraries: true}, HistorySort{}, 10, 0)
	if total != 0 {
		t.Fatalf("empty allow-list total = %d, want 0", total)
	}
	// Search, filters and sorting.
	count := func(f HistoryFilter) int {
		t.Helper()
		_, n, err := s.ListPlaybackHistory(ctx, f, HistorySort{}, 10, 0)
		if err != nil {
			t.Fatalf("list %+v: %v", f, err)
		}
		return n
	}
	for name, tc := range map[string]struct {
		f    HistoryFilter
		want int
	}{
		"search title":     {HistoryFilter{Search: "arriv"}, 1},
		"search series":    {HistoryFilter{Search: "show"}, 1},
		"search user":      {HistoryFilter{Search: "DAN"}, 2},
		"search ip":        {HistoryFilter{Search: "192.168"}, 1},
		"search wildcard":  {HistoryFilter{Search: "%"}, 0},
		"mode transcode":   {HistoryFilter{Mode: "transcode"}, 1},
		"kind episode":     {HistoryFilter{Kind: "episode"}, 1},
		"client":           {HistoryFilter{Client: "web"}, 2},
		"status watched":   {HistoryFilter{Status: "watched"}, 1},
		"status abandoned": {HistoryFilter{Status: "abandoned"}, 1},
		"until excludes b": {HistoryFilter{Until: t0.Add(30 * time.Minute)}, 1},
	} {
		if got := count(tc.f); got != tc.want {
			t.Errorf("%s: got %d, want %d", name, got, tc.want)
		}
	}
	byContent, _, _ := s.ListPlaybackHistory(ctx, all, HistorySort{Field: "content"}, 10, 0)
	if byContent[0].Title != "Arrival" {
		t.Fatalf("content sort first = %q, want Arrival", byContent[0].Title)
	}
	byDuration, _, _ := s.ListPlaybackHistory(ctx, all, HistorySort{Field: "duration", Desc: true}, 10, 0)
	if byDuration[0].SessionID != "a" {
		t.Fatalf("duration sort first = %q, want a", byDuration[0].SessionID)
	}

	// Extra statistics.
	if st.UniqueUsers != 1 || st.CompletedPlays != 1 || st.AvgSessionMS != 80_000 || st.PeakConcurrent != 1 {
		t.Fatalf("extra stats = %+v", st)
	}
	if st.LocalPlays != 1 || st.RemotePlays != 0 {
		t.Fatalf("network split local=%d remote=%d", st.LocalPlays, st.RemotePlays)
	}
	if len(st.Quality) != 1 || st.Quality[0].Label != "1080p" {
		t.Fatalf("quality = %+v", st.Quality)
	}
	if st.Heatmap[int(t0.Weekday())][20] != 1 {
		t.Fatalf("heatmap = %+v", st.Heatmap)
	}
	// A +2h viewer sees the session at 22:00.
	shifted, _ := s.PlaybackHistoryStats(ctx, HistoryFilter{TZOffsetMin: 120}, false)
	if shifted.Heatmap[int(t0.Weekday())][22] != 1 {
		t.Fatalf("shifted heatmap = %+v", shifted.Heatmap)
	}
	opts, err := s.PlaybackHistoryOptions(ctx, HistoryFilter{}, true)
	if err != nil || len(opts.Clients) != 1 || len(opts.Users) != 1 {
		t.Fatalf("options = %+v err=%v", opts, err)
	}

	// Since filter.
	_, total, _ = s.ListPlaybackHistory(ctx, HistoryFilter{Since: t0.Add(30 * time.Minute)}, HistorySort{}, 10, 0)
	if total != 1 {
		t.Fatalf("since total = %d, want 1", total)
	}
}
