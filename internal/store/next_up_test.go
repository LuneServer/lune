package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestUserPreferencesCombineNextUp(t *testing.T) {
	if !DefaultUserPreferences().CombineNextUp {
		t.Fatal("expected DefaultUserPreferences().CombineNextUp == true")
	}
	if !ParseUserPreferences("{}").CombineNextUp {
		t.Fatal("expected ParseUserPreferences(\"{}\").CombineNextUp == true")
	}
	if !ParseUserPreferences("").CombineNextUp {
		t.Fatal("expected ParseUserPreferences(\"\").CombineNextUp == true")
	}
	if !ParseUserPreferences(`{"autoplay_next":false}`).CombineNextUp {
		t.Fatal("expected ParseUserPreferences without combine_next_up key to default to true")
	}
	if ParseUserPreferences(`{"combine_next_up":false}`).CombineNextUp {
		t.Fatal("expected ParseUserPreferences({\"combine_next_up\":false}).CombineNextUp == false")
	}
}

func TestListNextUp(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "lune.db")
	s, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	// Create user and two libraries.
	user := User{
		ID:           "user-1",
		Username:     "dan",
		DisplayName:  "Dan",
		PasswordHash: "hash",
		Role:         "member",
		AllLibraries: true,
	}
	if err := s.CreateUserWithLibraries(ctx, user, nil); err != nil {
		t.Fatalf("CreateUserWithLibraries: %v", err)
	}
	lib1 := Library{ID: "lib-shows", Name: "Shows", Kind: "shows", RootPath: "/media/shows"}
	lib2 := Library{ID: "lib-anime", Name: "Anime", Kind: "anime", RootPath: "/media/anime"}
	if err := s.CreateLibrary(ctx, lib1); err != nil {
		t.Fatalf("CreateLibrary lib1: %v", err)
	}
	if err := s.CreateLibrary(ctx, lib2); err != nil {
		t.Fatalf("CreateLibrary lib2: %v", err)
	}

	intPtr := func(v int) *int { return &v }
	boolPtr := func(v bool) *bool { return &v }

	items := []MediaItem{
		// Show A (lib1): S01E01 completed -> S01E02 should be Next Up.
		{ID: "a-s1e1", LibraryID: lib1.ID, Kind: "episode", Title: "Pilot", SortTitle: "pilot", SeriesTitle: "Show A", SeasonNumber: intPtr(1), EpisodeNumber: intPtr(1), FilePath: "/media/shows/a1.mkv", DurationMS: 1000},
		{ID: "a-s1e2", LibraryID: lib1.ID, Kind: "episode", Title: "Second", SortTitle: "second", SeriesTitle: "Show A", SeasonNumber: intPtr(1), EpisodeNumber: intPtr(2), FilePath: "/media/shows/a2.mkv", DurationMS: 1000},
		// Show B (lib1): Entire series completed -> omitted from Next Up.
		{ID: "b-s1e1", LibraryID: lib1.ID, Kind: "episode", Title: "Only Ep", SortTitle: "only ep", SeriesTitle: "Show B", SeasonNumber: intPtr(1), EpisodeNumber: intPtr(1), FilePath: "/media/shows/b1.mkv", DurationMS: 1000},
		// Show C (lib1): S01E01 completed, S01E02 in-progress -> not duplicated in Next Up.
		{ID: "c-s1e1", LibraryID: lib1.ID, Kind: "episode", Title: "Ep 1", SortTitle: "ep 1", SeriesTitle: "Show C", SeasonNumber: intPtr(1), EpisodeNumber: intPtr(1), FilePath: "/media/shows/c1.mkv", DurationMS: 1000},
		{ID: "c-s1e2", LibraryID: lib1.ID, Kind: "episode", Title: "Ep 2", SortTitle: "ep 2", SeriesTitle: "Show C", SeasonNumber: intPtr(1), EpisodeNumber: intPtr(2), FilePath: "/media/shows/c2.mkv", DurationMS: 1000},
		{ID: "c-s1e3", LibraryID: lib1.ID, Kind: "episode", Title: "Ep 3", SortTitle: "ep 3", SeriesTitle: "Show C", SeasonNumber: intPtr(1), EpisodeNumber: intPtr(3), FilePath: "/media/shows/c3.mkv", DurationMS: 1000},
		// Show D (lib2): S01E01 completed, bridges to S02E01 -> S02E01 should be Next Up (and tests library ACL).
		{ID: "d-s1e1", LibraryID: lib2.ID, Kind: "episode", Title: "S1 Finale", SortTitle: "s1 finale", SeriesTitle: "Show D", SeasonNumber: intPtr(1), EpisodeNumber: intPtr(1), FilePath: "/media/anime/d1.mkv", DurationMS: 1000},
		{ID: "d-s2e1", LibraryID: lib2.ID, Kind: "episode", Title: "S2 Premiere", SortTitle: "s2 premiere", SeriesTitle: "Show D", SeasonNumber: intPtr(2), EpisodeNumber: intPtr(1), FilePath: "/media/anime/d2.mkv", DurationMS: 1000},
	}
	if err := s.UpsertMediaItemsBatch(ctx, items); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	// Mark Show A S01E01 completed first.
	progA, err := s.UpsertPlaybackProgress(ctx, user.ID, "a-s1e1", 1000, 1000, boolPtr(true))
	if err != nil {
		t.Fatalf("progress a-s1e1: %v", err)
	}
	// Mark Show B S01E01 completed.
	if _, err := s.UpsertPlaybackProgress(ctx, user.ID, "b-s1e1", 1000, 1000, boolPtr(true)); err != nil {
		t.Fatalf("progress b-s1e1: %v", err)
	}
	// Mark Show C S01E01 completed and S01E02 in-progress.
	if _, err := s.UpsertPlaybackProgress(ctx, user.ID, "c-s1e1", 1000, 1000, boolPtr(true)); err != nil {
		t.Fatalf("progress c-s1e1: %v", err)
	}
	if _, err := s.UpsertPlaybackProgress(ctx, user.ID, "c-s1e2", 400, 1000, boolPtr(false)); err != nil {
		t.Fatalf("progress c-s1e2: %v", err)
	}
	// Sleep briefly so Show D has a strictly newer last_played_at timestamp.
	time.Sleep(15 * time.Millisecond)
	progD, err := s.UpsertPlaybackProgress(ctx, user.ID, "d-s1e1", 1000, 1000, boolPtr(true))
	if err != nil {
		t.Fatalf("progress d-s1e1: %v", err)
	}

	// Unrestricted (allowedLibraryIDs == nil): Show D (S02E01) first, then Show A (S01E02).
	entries, err := s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp unrestricted: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 next-up entries, got %d: %+v", len(entries), entries)
	}
	if entries[0].Item.ID != "d-s2e1" {
		t.Fatalf("expected first next-up to be d-s2e1, got %s", entries[0].Item.ID)
	}
	if !entries[0].LastPlayedAt.Equal(progD.LastPlayedAt) {
		t.Fatalf("expected d-s2e1 LastPlayedAt %v, got %v", progD.LastPlayedAt, entries[0].LastPlayedAt)
	}
	if entries[1].Item.ID != "a-s1e2" {
		t.Fatalf("expected second next-up to be a-s1e2, got %s", entries[1].Item.ID)
	}
	if !entries[1].LastPlayedAt.Equal(progA.LastPlayedAt) {
		t.Fatalf("expected a-s1e2 LastPlayedAt %v, got %v", progA.LastPlayedAt, entries[1].LastPlayedAt)
	}

	// Restricted to lib1 only: only Show A (S01E02) returned.
	restricted, err := s.ListNextUp(ctx, user.ID, []string{lib1.ID}, 20)
	if err != nil {
		t.Fatalf("ListNextUp restricted lib1: %v", err)
	}
	if len(restricted) != 1 || restricted[0].Item.ID != "a-s1e2" {
		t.Fatalf("expected only a-s1e2 for lib1 ACL, got %+v", restricted)
	}

	// Hiding Show A removes it until one of its episodes is played again.
	if err := s.HideSeriesFromNextUp(ctx, user.ID, lib1.ID, "show a"); err != nil {
		t.Fatalf("HideSeriesFromNextUp: %v", err)
	}
	hidden, err := s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp after hide: %v", err)
	}
	if len(hidden) != 1 || hidden[0].Item.ID != "d-s2e1" {
		t.Fatalf("expected only d-s2e1 after hiding Show A, got %+v", hidden)
	}
	time.Sleep(15 * time.Millisecond)
	if _, err := s.UpsertPlaybackProgress(ctx, user.ID, "a-s1e1", 1000, 1000, boolPtr(true)); err != nil {
		t.Fatalf("replay a-s1e1: %v", err)
	}
	unhidden, err := s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp after replay: %v", err)
	}
	if len(unhidden) != 2 || unhidden[0].Item.ID != "a-s1e2" {
		t.Fatalf("expected a-s1e2 back (first) after replay, got %+v", unhidden)
	}

	// Restricted to empty slice: empty result.
	empty, err := s.ListNextUp(ctx, user.ID, []string{}, 20)
	if err != nil {
		t.Fatalf("ListNextUp empty ACL: %v", err)
	}
	if len(empty) != 0 {
		t.Fatalf("expected 0 entries for empty ACL, got %d", len(empty))
	}
}

func TestUserPreferencesShowChapterMarkers(t *testing.T) {
	if !DefaultUserPreferences().ShowChapterMarkers {
		t.Fatal("expected DefaultUserPreferences().ShowChapterMarkers == true")
	}
	for _, raw := range []string{"", "{}", `{"combine_next_up":false}`} {
		if !ParseUserPreferences(raw).ShowChapterMarkers {
			t.Fatalf("expected ParseUserPreferences(%q).ShowChapterMarkers == true", raw)
		}
	}
	if ParseUserPreferences(`{"show_chapter_markers":false}`).ShowChapterMarkers {
		t.Fatal("expected show_chapter_markers:false to decode as false")
	}
}

func TestListNextUpNewEpisodeComesFirst(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()
	user := User{ID: "u", Username: "u", DisplayName: "U", PasswordHash: "h", Role: "member", AllLibraries: true}
	if err := s.CreateUserWithLibraries(ctx, user, nil); err != nil {
		t.Fatalf("CreateUserWithLibraries: %v", err)
	}
	if err := s.CreateLibrary(ctx, Library{ID: "lib", Name: "Shows", Kind: "shows", RootPath: "/s"}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	intPtr := func(v int) *int { return &v }
	done := true
	ep := func(id, series string, n int) MediaItem {
		return MediaItem{ID: id, LibraryID: "lib", Kind: "episode", Title: id, SortTitle: id, SeriesTitle: series,
			SeasonNumber: intPtr(1), EpisodeNumber: intPtr(n), FilePath: "/s/" + id + ".mkv", DurationMS: 1000}
	}
	setAdded := func(id string, at time.Time) {
		t.Helper()
		if _, err := s.db.ExecContext(ctx, `UPDATE media_items SET created_at = ? WHERE id = ?`, formatTime(at), id); err != nil {
			t.Fatalf("set created_at %s: %v", id, err)
		}
	}
	setPlayed := func(id string, at time.Time) {
		t.Helper()
		if _, err := s.UpsertPlaybackProgress(ctx, user.ID, id, 1000, 1000, &done); err != nil {
			t.Fatalf("progress %s: %v", id, err)
		}
		if _, err := s.db.ExecContext(ctx, `UPDATE playback_progress SET last_played_at = ? WHERE user_id = ? AND item_id = ?`, formatTime(at), user.ID, id); err != nil {
			t.Fatalf("set last_played_at %s: %v", id, err)
		}
	}

	now := time.Now().UTC()
	if err := s.UpsertMediaItemsBatch(ctx, []MediaItem{
		ep("caught-e1", "Caught Up", 1), ep("backlog-e1", "Backlog", 1), ep("backlog-e2", "Backlog", 2),
		ep("recent-e1", "Recent", 1), ep("recent-e2", "Recent", 2),
	}); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}
	for _, id := range []string{"caught-e1", "backlog-e1", "backlog-e2", "recent-e1", "recent-e2"} {
		setAdded(id, now.Add(-60*24*time.Hour))
	}
	setPlayed("caught-e1", now.Add(-7*24*time.Hour)) // caught up a week ago
	setPlayed("backlog-e1", now.Add(-5*24*time.Hour))
	setPlayed("recent-e1", now.Add(-1*time.Hour))

	before, err := s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp: %v", err)
	}
	if len(before) != 2 || before[0].Item.ID != "recent-e2" || before[1].Item.ID != "backlog-e2" || before[0].NewEpisode {
		t.Fatalf("expected recent-e2, backlog-e2 by last play, got %+v", before)
	}

	// A new episode of the caught-up show arrives: it goes to the front.
	if err := s.UpsertMediaItem(ctx, ep("caught-e2", "Caught Up", 2)); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}
	added := now.Add(-10 * time.Minute)
	setAdded("caught-e2", added)
	after, err := s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp: %v", err)
	}
	if len(after) != 3 || after[0].Item.ID != "caught-e2" || after[1].Item.ID != "recent-e2" || after[2].Item.ID != "backlog-e2" {
		t.Fatalf("expected caught-e2 first, got %+v", after)
	}
	if !after[0].NewEpisode || !after[0].ActivityAt.Equal(added.Truncate(time.Millisecond)) {
		t.Fatalf("expected caught-e2 marked new with ActivityAt %v, got %+v", added, after[0])
	}
	if after[0].LastPlayedAt.After(after[1].LastPlayedAt) {
		t.Fatalf("LastPlayedAt should stay the last play, got %+v", after[0])
	}

	// With limit 1 the walk still finds the new episode even though its series was played least recently.
	one, err := s.ListNextUp(ctx, user.ID, nil, 1)
	if err != nil {
		t.Fatalf("ListNextUp limit 1: %v", err)
	}
	if len(one) != 1 || one[0].Item.ID != "caught-e2" {
		t.Fatalf("expected caught-e2 with limit 1, got %+v", one)
	}

	// An older backlog episode added before the last play does not count as new.
	setAdded("backlog-e2", now.Add(-6*24*time.Hour))
	again, err := s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp: %v", err)
	}
	if again[2].Item.ID != "backlog-e2" || again[2].NewEpisode {
		t.Fatalf("expected backlog-e2 unchanged, got %+v", again[2])
	}
}

func TestContinueWatchingAndNextUpSeriesDedup(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	user := User{ID: "u", Username: "u", DisplayName: "U", PasswordHash: "h", Role: "member", AllLibraries: true}
	if err := s.CreateUserWithLibraries(ctx, user, nil); err != nil {
		t.Fatalf("CreateUserWithLibraries: %v", err)
	}
	if err := s.CreateLibrary(ctx, Library{ID: "lib", Name: "Shows", Kind: "shows", RootPath: "/s"}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}

	intPtr := func(v int) *int { return &v }
	ep := func(id, series string, season, num int) MediaItem {
		return MediaItem{
			ID: id, LibraryID: "lib", Kind: "episode", Title: id, SortTitle: id,
			SeriesTitle: series, SeasonNumber: intPtr(season), EpisodeNumber: intPtr(num),
			FilePath: "/s/" + id + ".mkv", DurationMS: 3600_000,
		}
	}
	if err := s.UpsertMediaItemsBatch(ctx, []MediaItem{
		ep("lotr-e4", "Rings of Power", 3, 4),
		ep("lotr-e5", "Rings of Power", 3, 5),
		ep("lotr-e6", "Rings of Power", 3, 6),
		ep("lotr-e7", "Rings of Power", 3, 7),
	}); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	setProgress := func(id string, posMS int64, completed bool, at time.Time) {
		t.Helper()
		c := completed
		if _, err := s.UpsertPlaybackProgress(ctx, user.ID, id, posMS, 3600_000, &c); err != nil {
			t.Fatalf("UpsertPlaybackProgress %s: %v", id, err)
		}
		if _, err := s.db.ExecContext(ctx, `UPDATE playback_progress SET last_played_at = ? WHERE user_id = ? AND item_id = ?`, formatTime(at), user.ID, id); err != nil {
			t.Fatalf("set last_played_at %s: %v", id, err)
		}
	}

	base := time.Now().UTC().Add(-2 * time.Hour)

	// 1. Multiple in-progress episodes of the same series collapse to the most recently played one.
	setProgress("lotr-e4", 1800_000, false, base)
	setProgress("lotr-e5", 3200_000, false, base.Add(10*time.Minute)) // ~89%, under 92% threshold

	cw, err := s.ListContinueWatching(ctx, user.ID, 20, nil, false)
	if err != nil {
		t.Fatalf("ListContinueWatching (multi in-progress): %v", err)
	}
	if len(cw) != 1 || cw[0].Item.ID != "lotr-e5" {
		t.Fatalf("expected only lotr-e5 in Continue Watching, got %+v", cw)
	}
	nu, err := s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp (multi in-progress): %v", err)
	}
	if len(nu) != 0 {
		t.Fatalf("expected 0 Next Up while in progress, got %+v", nu)
	}

	// 2. Completing S03E06 supersedes earlier pre-92% S03E05: Continue Watching drops S03E05
	//    and Next Up advances to S03E07 (no duplicate show cards).
	setProgress("lotr-e6", 3600_000, true, base.Add(20*time.Minute))

	cw, err = s.ListContinueWatching(ctx, user.ID, 20, nil, false)
	if err != nil {
		t.Fatalf("ListContinueWatching (after E6 completed): %v", err)
	}
	if len(cw) != 0 {
		t.Fatalf("expected 0 Continue Watching after E6 completed, got %+v", cw)
	}
	nu, err = s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp (after E6 completed): %v", err)
	}
	if len(nu) != 1 || nu[0].Item.ID != "lotr-e7" {
		t.Fatalf("expected only lotr-e7 in Next Up, got %+v", nu)
	}

	// Series detail helper agrees with Home (points to S03E07, not stale S03E05).
	eps, err := s.ListSeriesEpisodes(ctx, "lib", "Rings of Power", user.ID, nil, false)
	if err != nil {
		t.Fatalf("ListSeriesEpisodes: %v", err)
	}
	if idx := SelectSeriesNextUpIndex(eps); idx < 0 || eps[idx].Item.ID != "lotr-e7" {
		t.Fatalf("expected SelectSeriesNextUpIndex -> lotr-e7, got idx=%d (%+v)", idx, eps)
	}

	// 3. Marking an episode unwatched (position=0, completed=false) does not disturb Next Up.
	setProgress("lotr-e4", 0, false, base.Add(25*time.Minute))
	nu, err = s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp (after mark unwatched): %v", err)
	}
	if len(nu) != 1 || nu[0].Item.ID != "lotr-e7" {
		t.Fatalf("expected lotr-e7 still in Next Up after marking E4 unwatched, got %+v", nu)
	}

	// 4. Rewatching an earlier episode (S03E04) and pausing halfway puts ONLY S03E04 in
	//    Continue Watching and temporarily omits the series from Next Up.
	setProgress("lotr-e4", 900_000, false, base.Add(30*time.Minute))
	cw, err = s.ListContinueWatching(ctx, user.ID, 20, nil, false)
	if err != nil {
		t.Fatalf("ListContinueWatching (rewatch pause): %v", err)
	}
	if len(cw) != 1 || cw[0].Item.ID != "lotr-e4" {
		t.Fatalf("expected lotr-e4 in Continue Watching during rewatch, got %+v", cw)
	}
	nu, err = s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp (rewatch pause): %v", err)
	}
	if len(nu) != 0 {
		t.Fatalf("expected 0 Next Up while rewatching E4, got %+v", nu)
	}

	// Once the rewatch finishes, S03E04 leaves Continue Watching and Next Up resumes at S03E07.
	setProgress("lotr-e4", 3600_000, true, base.Add(40*time.Minute))
	cw, err = s.ListContinueWatching(ctx, user.ID, 20, nil, false)
	if err != nil {
		t.Fatalf("ListContinueWatching (after rewatch finished): %v", err)
	}
	if len(cw) != 0 {
		t.Fatalf("expected 0 Continue Watching after rewatch finished, got %+v", cw)
	}
	nu, err = s.ListNextUp(ctx, user.ID, nil, 20)
	if err != nil {
		t.Fatalf("ListNextUp (after rewatch finished): %v", err)
	}
	if len(nu) != 1 || nu[0].Item.ID != "lotr-e7" {
		t.Fatalf("expected lotr-e7 back in Next Up after rewatch finished, got %+v", nu)
	}
}
