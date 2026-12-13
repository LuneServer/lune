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
	ep := MediaItem{ID: "e1", LibraryID: "lib1", Kind: "episode", Title: "Pilot", SeriesTitle: "Show", DurationMS: 1_200_000, VideoWidth: 1920, VideoHeight: 800} // 2.40:1 1080p
	movie := MediaItem{ID: "m1", LibraryID: "lib2", Kind: "movie", Title: "Arrival", DurationMS: 7_000_000}
	t0 := time.Date(2026, 12, 1, 20, 0, 0, 0, time.UTC)

	ip := "192.168.0.5"
	beat := func(session string, item MediaItem, mode string, pos int64, at time.Time, done bool) {
		t.Helper()
		if err := s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: session, UserID: "u1", Item: item, Mode: mode, ClientName: "web", ClientIP: ip, VideoHDR: "", PositionMS: pos, At: at, Completed: done}); err != nil {
			t.Fatalf("heartbeat: %v", err)
		}
	}
	// Session A: three 10s heartbeats while playing, then a beat at the same position (paused,
	// not counted) and a two-hour gap, which counts only the 10s the position advanced.
	beat("a", ep, "direct", 0, t0, false)
	beat("a", ep, "direct", 10_000, t0.Add(10*time.Second), false)
	beat("a", ep, "direct", 20_000, t0.Add(20*time.Second), false)
	beat("a", ep, "direct", 20_000, t0.Add(30*time.Second), false)
	beat("a", ep, "direct", 30_000, t0.Add(2*time.Hour), true)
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
	if a.WatchedMS != 30_000 || !a.Completed || a.Username != "dan" || a.Title != "Pilot" || a.VideoWidth != 1920 {
		t.Fatalf("session a = %+v, want watched 30000 completed", a)
	}

	st, err := s.PlaybackHistoryStats(ctx, all, true)
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	if st.Plays != 1 || st.WatchedMS != 30_000 || st.UniqueItems != 1 {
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
	// Daily runs from the first session to today, zero-filled.
	if len(st.Daily) < 1 || st.Daily[0].Day != "2026-12-01" || st.Daily[0].WatchedMS != 30_000 ||
		st.Daily[len(st.Daily)-1].Day != time.Now().UTC().Format("2006-01-02") {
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
	if st.UniqueUsers != 1 || st.CompletedPlays != 1 || st.AvgSessionMS != 30_000 || st.PeakConcurrent != 1 {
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
	shifted, _ := s.PlaybackHistoryStats(ctx, HistoryFilter{Location: time.FixedZone("plus2", 7200)}, false)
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

func TestHistoryWatchedCredit(t *testing.T) {
	for name, tc := range map[string]struct {
		gap        time.Duration
		delta      int64
		prevPaused bool
		want       int64
	}{
		"playing":            {5 * time.Second, 5_000, false, 5_000},
		"double speed":       {5 * time.Second, 10_000, false, 5_000},
		"stalled":            {5 * time.Second, 1_000, false, 1_000},
		"forward seek":       {5 * time.Second, 600_000, false, 5_000},
		"backward seek":      {5 * time.Second, -60_000, false, 0},
		"was paused":         {5 * time.Second, 5_000, true, 0},
		"long gap is capped": {10 * time.Minute, 600_000, false, historyMaxGap.Milliseconds()},
		"clock went back":    {-time.Second, 1_000, false, 0},
	} {
		if got := historyWatchedCredit(tc.gap, tc.delta, tc.prevPaused); got != tc.want {
			t.Errorf("%s: got %d, want %d", name, got, tc.want)
		}
	}
}

func TestRecordHistoryHeartbeatGuardsAndPromotion(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	if err := s.CreateInitialAdmin(ctx, User{ID: "u1", Username: "dan", PasswordHash: "x", Role: "admin"}); err != nil {
		t.Fatalf("CreateInitialAdmin: %v", err)
	}
	movie := MediaItem{ID: "m1", LibraryID: "lib", Kind: "movie", Title: "Arrival", DurationMS: 7_000_000}
	other := MediaItem{ID: "m2", LibraryID: "lib", Kind: "movie", Title: "Dune", DurationMS: 9_000_000}
	t0 := time.Date(2026, 12, 1, 20, 0, 0, 0, time.UTC)
	beat := func(hb HistoryHeartbeat) {
		t.Helper()
		if err := s.RecordHistoryHeartbeat(ctx, hb); err != nil {
			t.Fatalf("heartbeat: %v", err)
		}
	}
	// First written without session details (e.g. after a restart), then filled in.
	beat(HistoryHeartbeat{SessionID: "s", UserID: "u1", Item: movie, PositionMS: 0, At: t0})
	beat(HistoryHeartbeat{SessionID: "s", UserID: "u1", Item: movie, Mode: "direct", ClientName: "web", ClientIP: "10.0.0.2",
		PositionMS: 5_000, At: t0.Add(5 * time.Second)})
	// The viewing switches to a transcode: the row is promoted.
	beat(HistoryHeartbeat{SessionID: "s", UserID: "u1", Item: movie, Mode: "transcode", HWAccel: "vaapi", ClientName: "web",
		PositionMS: 10_000, At: t0.Add(10 * time.Second), Paused: true})
	// Paused for a minute: the next report adds nothing.
	beat(HistoryHeartbeat{SessionID: "s", UserID: "u1", Item: movie, Mode: "direct", PositionMS: 40_000, At: t0.Add(70 * time.Second)})
	// Reports for another item, or by another user, never touch the row.
	beat(HistoryHeartbeat{SessionID: "s", UserID: "u1", Item: other, PositionMS: 1, At: t0.Add(75 * time.Second)})
	beat(HistoryHeartbeat{SessionID: "s", UserID: "intruder", Item: movie, PositionMS: 2, At: t0.Add(80 * time.Second)})

	entries, total, err := s.ListPlaybackHistory(ctx, HistoryFilter{}, HistorySort{}, 10, 0)
	if err != nil || total != 1 {
		t.Fatalf("list: %v total=%d", err, total)
	}
	e := entries[0]
	if e.Mode != "transcode" || e.HWAccel != "vaapi" || e.ClientName != "web" || e.ClientIP != "10.0.0.2" {
		t.Fatalf("details = %+v", e)
	}
	if e.WatchedMS != 10_000 || e.PositionMS != 40_000 || e.ItemID != "m1" {
		t.Fatalf("progress = watched %d position %d item %s", e.WatchedMS, e.PositionMS, e.ItemID)
	}
}

func TestPlaybackHistoryStatsBucketsAndGrouping(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	if err := s.CreateInitialAdmin(ctx, User{ID: "u1", Username: "dan", PasswordHash: "x", Role: "admin"}); err != nil {
		t.Fatalf("CreateInitialAdmin: %v", err)
	}
	ep := func(id, lib string, n int) MediaItem {
		return MediaItem{ID: id, LibraryID: lib, Kind: "episode", Title: "Ep " + id, SeriesTitle: "Show", EpisodeNumber: &n, DurationMS: 1_800_000}
	}
	thing51 := MediaItem{ID: "t51", LibraryID: "movies", Kind: "movie", Title: "The Thing", DurationMS: 5_000_000}
	thing82 := MediaItem{ID: "t82", LibraryID: "movies", Kind: "movie", Title: "The Thing", DurationMS: 6_000_000}
	// play records a session watched for 60s at start, played over a minute of 5s beats.
	play := func(session, ip string, item MediaItem, start time.Time) {
		t.Helper()
		for i := 0; i <= 12; i++ {
			if err := s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: session, UserID: "u1", Item: item, ClientIP: ip,
				PositionMS: int64(i) * 5_000, At: start.Add(time.Duration(i) * 5 * time.Second)}); err != nil {
				t.Fatalf("heartbeat: %v", err)
			}
		}
	}
	summer := time.Date(2026, 7, 1, 20, 30, 0, 0, time.UTC)  // 21:30 BST in London
	winter := time.Date(2026, 1, 10, 20, 30, 0, 0, time.UTC) // 20:30 GMT in London
	play("w", "100.101.1.2", thing51, winter)                // Tailscale counts as local
	play("s1", "203.0.113.9", thing82, summer)
	play("s2", "203.0.113.9", ep("e1", "tv", 1), summer.Add(30*time.Second)) // overlaps s1
	play("s3", "203.0.113.9", ep("e2", "tv", 2), summer.Add(2*time.Hour))
	play("s4", "203.0.113.9", ep("e9", "tv-uk", 1), summer.Add(3*time.Hour)) // same title, other library

	london, err := time.LoadLocation("Europe/London")
	if err != nil {
		t.Skipf("no tzdata: %v", err)
	}
	st, err := s.PlaybackHistoryStats(ctx, HistoryFilter{Location: london}, false)
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	if st.Heatmap[int(time.Saturday)][20] != 1 || st.Heatmap[int(time.Wednesday)][21] != 2 {
		t.Fatalf("heatmap across DST = sat20 %d wed21 %d", st.Heatmap[int(time.Saturday)][20], st.Heatmap[int(time.Wednesday)][21])
	}
	if st.LocalPlays != 1 || st.RemotePlays != 4 {
		t.Fatalf("network = local %d remote %d", st.LocalPlays, st.RemotePlays)
	}
	if st.PeakConcurrent != 2 {
		t.Fatalf("peak = %d, want 2", st.PeakConcurrent)
	}
	if st.FirstPlayedAt != winter || st.LastPlayedAt.Before(summer.Add(3*time.Hour)) {
		t.Fatalf("first/last = %v %v", st.FirstPlayedAt, st.LastPlayedAt)
	}
	// Two different movies titled "The Thing", and same-named series in two libraries, stay apart.
	kinds := map[string]int{}
	for _, tt := range st.TopTitles {
		kinds[tt.Kind]++
		if tt.Kind == "series" && (tt.Title != "Show" || tt.LibraryID == "") {
			t.Fatalf("series row = %+v", tt)
		}
	}
	if len(st.TopTitles) != 4 || kinds["movie"] != 2 || kinds["series"] != 2 {
		t.Fatalf("top titles = %+v", st.TopTitles)
	}

	// One series lists its episodes.
	one, err := s.PlaybackHistoryStats(ctx, HistoryFilter{SeriesLibraryID: "tv", SeriesTitle: "Show"}, false)
	if err != nil || one.Plays != 2 || len(one.TopTitles) != 2 || one.TopTitles[0].Kind != "episode" {
		t.Fatalf("series stats = %+v err=%v", one.TopTitles, err)
	}
	if n, _ := s.PlaybackHistoryStats(ctx, HistoryFilter{ItemID: "t51"}, false); n.Plays != 1 {
		t.Fatalf("item stats plays = %d", n.Plays)
	}

	// Daily is zero-filled across the requested range.
	week, err := s.PlaybackHistoryStats(ctx, HistoryFilter{
		Since: time.Date(2026, 6, 28, 0, 0, 0, 0, time.UTC), Until: time.Date(2026, 7, 5, 0, 0, 0, 0, time.UTC),
	}, false)
	if err != nil || len(week.Daily) != 7 || week.Daily[0].Day != "2026-06-28" || week.Daily[3].Plays != 4 || week.Daily[2].Plays != 0 {
		t.Fatalf("daily = %+v err=%v", week.Daily, err)
	}
}

func TestPlaybackHistoryPlaysOnly(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	if err := s.CreateInitialAdmin(ctx, User{ID: "u1", Username: "dan", PasswordHash: "x", Role: "admin"}); err != nil {
		t.Fatalf("CreateInitialAdmin: %v", err)
	}
	movie := MediaItem{ID: "m1", LibraryID: "lib", Kind: "movie", Title: "Arrival", DurationMS: 7_000_000}
	t0 := time.Date(2026, 12, 1, 20, 0, 0, 0, time.UTC)
	_ = s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: "short", UserID: "u1", Item: movie, At: t0})
	_ = s.RecordHistoryHeartbeat(ctx, HistoryHeartbeat{SessionID: "done", UserID: "u1", Item: movie, At: t0.Add(time.Hour), Completed: true})
	if _, n, _ := s.ListPlaybackHistory(ctx, HistoryFilter{PlaysOnly: true}, HistorySort{}, 10, 0); n != 1 {
		t.Fatalf("plays only = %d, want 1", n)
	}
	sum, err := s.PlaybackHistorySummary(ctx, HistoryFilter{Since: t0.Add(30 * time.Minute)})
	if err != nil || sum.Plays != 1 {
		t.Fatalf("summary = %+v err=%v", sum, err)
	}
}

// TestMergeFragmentsMigration replays migration 042 over rows written the old way, where every
// renegotiation of a viewing started a new row.
func TestMergeFragmentsMigration(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t)
	if err := s.CreateInitialAdmin(ctx, User{ID: "u1", Username: "dan", PasswordHash: "x", Role: "admin"}); err != nil {
		t.Fatalf("CreateInitialAdmin: %v", err)
	}
	row := func(id string, start, end time.Time, watched, pos int64, mode, client string, completed int) {
		t.Helper()
		if _, err := s.db.ExecContext(ctx, `INSERT INTO playback_history
			(id, session_id, user_id, item_id, library_id, kind, title, mode, client_name, client_ip, started_at, ended_at,
			 watched_ms, position_ms, duration_ms, completed, hw_accel)
			VALUES (?, ?, 'u1', 'm1', 'lib', 'movie', 'Arrival', ?, ?, '10.0.0.2', ?, ?, ?, ?, 7000000, ?, ?)`,
			id, "sess-"+id, mode, client, historyTime(start), historyTime(end), watched, pos, completed, mode+"-hw"); err != nil {
			t.Fatalf("insert %s: %v", id, err)
		}
	}
	t0 := time.Date(2026, 12, 1, 20, 0, 0, 0, time.UTC)
	// One viewing in three fragments (a seek, then a quality change to transcode).
	row("a", t0, t0.Add(10*time.Minute), 600_000, 600_000, "direct", "web", 0)
	row("b", t0.Add(10*time.Minute+5*time.Second), t0.Add(20*time.Minute), 590_000, 3_000_000, "transcode", "web", 0)
	row("c", t0.Add(21*time.Minute), t0.Add(60*time.Minute), 2_340_000, 6_990_000, "remux", "web", 1)
	// Rewatched right after finishing: a new viewing.
	row("d", t0.Add(62*time.Minute), t0.Add(70*time.Minute), 480_000, 480_000, "direct", "web", 0)
	// Same time on another client: separate.
	row("e", t0.Add(10*time.Minute+10*time.Second), t0.Add(15*time.Minute), 290_000, 300_000, "direct", "tv", 0)
	// Too long a break: separate.
	row("f", t0.Add(80*time.Minute), t0.Add(90*time.Minute), 600_000, 1_080_000, "direct", "web", 0)

	sqlBytes, err := migrationsFS.ReadFile("migrations/042_playback_history_merge_fragments.sql")
	if err != nil {
		t.Fatalf("read migration: %v", err)
	}
	if _, err := s.db.ExecContext(ctx, string(sqlBytes)); err != nil {
		t.Fatalf("migration: %v", err)
	}

	entries, total, err := s.ListPlaybackHistory(ctx, HistoryFilter{}, HistorySort{}, 10, 0)
	if err != nil || total != 4 {
		t.Fatalf("after merge: %v total=%d", err, total)
	}
	var merged PlaybackHistoryEntry
	for _, e := range entries {
		if e.ID == "a" {
			merged = e
		}
	}
	if merged.SessionID != "sess-c" || merged.WatchedMS != 3_530_000 || merged.PositionMS != 6_990_000 || !merged.Completed ||
		merged.Mode != "transcode" || merged.HWAccel != "transcode-hw" || !merged.StartedAt.Equal(t0) || !merged.EndedAt.Equal(t0.Add(60*time.Minute)) {
		t.Fatalf("merged = %+v", merged)
	}
}
