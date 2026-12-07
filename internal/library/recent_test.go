package library

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func TestRecentlyAddedGroupsEpisodeBatches(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "lune.db")
	db, err := store.Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer db.Close()
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib", Name: "Anime", Kind: "anime", RootPath: "/a"}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	if err := db.CreateLibrary(ctx, store.Library{ID: "other", Name: "Shows", Kind: "shows", RootPath: "/s"}); err != nil {
		t.Fatalf("CreateLibrary other: %v", err)
	}

	now := time.Now().UTC()
	ep := func(id, series string, season, episode int, ago time.Duration) (store.MediaItem, time.Time) {
		s, e := season, episode
		return store.MediaItem{
			ID: id, LibraryID: "lib", Kind: "episode", Title: id, SortTitle: id,
			SeriesTitle: series, SeasonNumber: &s, EpisodeNumber: &e, FilePath: "/a/" + id + ".mkv",
		}, now.Add(-ago)
	}
	type row struct {
		item  store.MediaItem
		added time.Time
	}
	var rows []row
	add := func(it store.MediaItem, at time.Time) { rows = append(rows, row{it, at}) }

	// Weekly show: this week's episode alone, last week's is an older batch.
	add(ep("weekly-e5", "Weekly", 1, 5, 1*time.Hour))
	add(ep("weekly-e4", "Weekly", 1, 4, 7*24*time.Hour))
	// Season drop: three episodes within a few minutes, plus an episode from a month ago.
	add(ep("drop-e3", "Season Drop", 2, 3, 2*time.Hour))
	add(ep("drop-e2", "Season Drop", 2, 2, 2*time.Hour+time.Minute))
	add(ep("drop-e1", "season drop", 2, 1, 2*time.Hour+2*time.Minute))
	add(ep("drop-old", "Season Drop", 1, 1, 30*24*time.Hour))
	// An anime film between them.
	add(store.MediaItem{ID: "film", LibraryID: "lib", Kind: "movie", Title: "Film", SortTitle: "Film", FilePath: "/a/film.mkv"}, now.Add(-3*time.Hour))
	// Another library's episode never shows.
	other, otherAt := ep("other-e1", "Elsewhere", 1, 1, time.Minute)
	other.LibraryID = "other"
	add(other, otherAt)

	for _, r := range rows {
		if err := db.UpsertMediaItem(ctx, r.item); err != nil {
			t.Fatalf("UpsertMediaItem %s: %v", r.item.ID, err)
		}
	}
	raw, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatalf("open raw: %v", err)
	}
	defer raw.Close()
	for _, r := range rows {
		if _, err := raw.ExecContext(ctx, `UPDATE media_items SET created_at = ? WHERE id = ?`,
			r.added.Format("2006-01-02T15:04:05.000Z"), r.item.ID); err != nil {
			t.Fatalf("set created_at %s: %v", r.item.ID, err)
		}
	}

	svc := NewService(db, nil, nil)
	got, err := svc.RecentlyAdded(ctx, store.MediaListFilter{LibraryID: "lib"}, 20)
	if err != nil {
		t.Fatalf("RecentlyAdded: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("expected 3 cards (weekly episode, season drop series, film), got %d: %+v", len(got), got)
	}
	if got[0].Item == nil || got[0].Item.ID != "weekly-e5" || got[0].Series != nil {
		t.Fatalf("card 0: expected the single weekly episode, got %+v", got[0])
	}
	if got[1].Series == nil || got[1].Item != nil {
		t.Fatalf("card 1: expected the Season Drop series, got %+v", got[1])
	}
	if len(got[1].Episodes) != 3 || got[1].Episodes[0].ID != "drop-e3" {
		t.Fatalf("card 1: expected 3 new episodes, newest drop-e3, got %+v", got[1].Episodes)
	}
	if got[1].Series.EpisodeCount != 4 {
		t.Fatalf("card 1: series summary should count all 4 episodes, got %d", got[1].Series.EpisodeCount)
	}
	if got[2].Item == nil || got[2].Item.ID != "film" {
		t.Fatalf("card 2: expected the film, got %+v", got[2])
	}

	// The limit counts cards.
	two, err := svc.RecentlyAdded(ctx, store.MediaListFilter{LibraryID: "lib"}, 2)
	if err != nil {
		t.Fatalf("RecentlyAdded limit 2: %v", err)
	}
	if len(two) != 2 || two[1].Series == nil || len(two[1].Episodes) != 3 {
		t.Fatalf("expected the first 2 cards with a complete batch, got %+v", two)
	}

	// A member without access to the library sees nothing.
	none, err := svc.RecentlyAdded(ctx, store.MediaListFilter{LibraryID: "lib", RestrictLibraries: true, AllowedLibraryIDs: []string{"other"}}, 20)
	if err != nil {
		t.Fatalf("RecentlyAdded restricted: %v", err)
	}
	if len(none) != 0 {
		t.Fatalf("expected no cards outside the member's libraries, got %+v", none)
	}
}

func TestRecentlyAddedWatchedState(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "lune.db")
	db, err := store.Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer db.Close()
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib", Name: "Shows", Kind: "shows", RootPath: "/s"}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	if err := db.CreateUser(ctx, store.User{ID: "u1", Username: "alice", Role: "member", PasswordHash: "x"}); err != nil {
		t.Fatalf("CreateUser u1: %v", err)
	}
	if err := db.CreateUser(ctx, store.User{ID: "u2", Username: "bob", Role: "member", PasswordHash: "x"}); err != nil {
		t.Fatalf("CreateUser u2: %v", err)
	}

	now := time.Now().UTC()
	s1, e1, e2, e3 := 1, 1, 2, 3
	items := []struct {
		item  store.MediaItem
		added time.Time
	}{
		{store.MediaItem{ID: "single-ep", LibraryID: "lib", Kind: "episode", Title: "Ep 1", SortTitle: "Ep 1", SeriesTitle: "Solo", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: "/s/solo1.mkv"}, now.Add(-1 * time.Hour)},
		{store.MediaItem{ID: "batch-e2", LibraryID: "lib", Kind: "episode", Title: "Ep 2", SortTitle: "Ep 2", SeriesTitle: "Batch", SeasonNumber: &s1, EpisodeNumber: &e2, FilePath: "/s/b2.mkv"}, now.Add(-2 * time.Hour)},
		{store.MediaItem{ID: "batch-e3", LibraryID: "lib", Kind: "episode", Title: "Ep 3", SortTitle: "Ep 3", SeriesTitle: "Batch", SeasonNumber: &s1, EpisodeNumber: &e3, FilePath: "/s/b3.mkv"}, now.Add(-2*time.Hour - time.Minute)},
		{store.MediaItem{ID: "batch-old", LibraryID: "lib", Kind: "episode", Title: "Ep 1", SortTitle: "Ep 1", SeriesTitle: "Batch", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: "/s/b1.mkv"}, now.Add(-10 * 24 * time.Hour)},
		{store.MediaItem{ID: "mov-4k", LibraryID: "lib", Kind: "movie", Title: "Movie", SortTitle: "Movie", VersionGroupKey: "movie-1", VideoWidth: 3840, VideoHeight: 2160, FilePath: "/s/m4k.mkv"}, now.Add(-3 * time.Hour)},
		{store.MediaItem{ID: "mov-1080", LibraryID: "lib", Kind: "movie", Title: "Movie", SortTitle: "Movie", VersionGroupKey: "movie-1", VideoWidth: 1920, VideoHeight: 1080, FilePath: "/s/m1080.mkv"}, now.Add(-3*time.Hour - time.Minute)},
	}
	for _, r := range items {
		if err := db.UpsertMediaItem(ctx, r.item); err != nil {
			t.Fatalf("UpsertMediaItem %s: %v", r.item.ID, err)
		}
	}
	raw, err := sql.Open("sqlite", dbPath+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatalf("open raw: %v", err)
	}
	defer raw.Close()
	for _, r := range items {
		if _, err := raw.ExecContext(ctx, `UPDATE media_items SET created_at = ? WHERE id = ?`,
			r.added.Format("2006-01-02T15:04:05.000Z"), r.item.ID); err != nil {
			t.Fatalf("set created_at %s: %v", r.item.ID, err)
		}
	}

	completed := true
	// u1 completes single-ep, only one episode of the Batch drop, and the 1080p sibling of Movie.
	for _, id := range []string{"single-ep", "batch-e2", "mov-1080"} {
		if _, err := db.UpsertPlaybackProgress(ctx, "u1", id, 1000, 1000, &completed); err != nil {
			t.Fatalf("UpsertPlaybackProgress %s: %v", id, err)
		}
	}

	svc := NewService(db, nil, nil)
	got, err := svc.RecentlyAdded(ctx, store.MediaListFilter{LibraryID: "lib", UserID: "u1"}, 20)
	if err != nil {
		t.Fatalf("RecentlyAdded u1: %v", err)
	}
	if len(got) != 3 {
		t.Fatalf("expected 3 cards, got %d", len(got))
	}
	if !got[0].Watched {
		t.Fatalf("expected single-ep to be watched")
	}
	if got[1].Watched {
		t.Fatalf("expected partially watched Batch drop to be unwatched")
	}
	if !got[2].Watched {
		t.Fatalf("expected Movie to be watched via completed sibling version")
	}

	// Completing the second episode in the batch marks the series card watched even though batch-old is unwatched.
	if _, err := db.UpsertPlaybackProgress(ctx, "u1", "batch-e3", 1000, 1000, &completed); err != nil {
		t.Fatalf("UpsertPlaybackProgress batch-e3: %v", err)
	}
	got, err = svc.RecentlyAdded(ctx, store.MediaListFilter{LibraryID: "lib", UserID: "u1"}, 20)
	if err != nil {
		t.Fatalf("RecentlyAdded u1 after batch complete: %v", err)
	}
	if !got[1].Watched {
		t.Fatalf("expected fully watched Batch drop to be watched")
	}

	// u2 has watched nothing.
	gotU2, err := svc.RecentlyAdded(ctx, store.MediaListFilter{LibraryID: "lib", UserID: "u2"}, 20)
	if err != nil {
		t.Fatalf("RecentlyAdded u2: %v", err)
	}
	for i, e := range gotU2 {
		if e.Watched {
			t.Fatalf("expected u2 card %d to be unwatched", i)
		}
	}
}
