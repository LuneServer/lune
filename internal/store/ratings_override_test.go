package store

import (
	"context"
	"path/filepath"
	"testing"
)

// A locked series content rating must decide access for every per-item path (detail, playback,
// Continue Watching, Next Up, marks), not just the series list and episode list.
func TestSeriesOverrideContentRatingAppliesToEpisodes(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer db.Close()

	if err := db.CreateLibrary(ctx, Library{ID: "lib-tv", Name: "Shows", Kind: "shows", RootPath: "/shows"}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	kid := User{ID: "kid", Username: "kid", DisplayName: "Kid", Role: "member", IsKids: true, MaxContentRating: "PG", AllLibraries: true}
	if err := db.CreateUser(ctx, kid); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	s1, e1 := 1, 1
	unrated := MediaItem{ID: "ep-unrated", LibraryID: "lib-tv", Kind: "episode", Title: "Ep", SortTitle: "Ep", SeriesTitle: "Gentle Show", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: "/shows/gentle1.mkv", DurationMS: 1000}
	mild := MediaItem{ID: "ep-mild", LibraryID: "lib-tv", Kind: "episode", Title: "Ep", SortTitle: "Ep", SeriesTitle: "Grim Show", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: "/shows/grim1.mkv", ContentRating: "TV-PG", DurationMS: 1000}
	for _, it := range []MediaItem{unrated, mild} {
		if err := db.UpsertMediaItem(ctx, it); err != nil {
			t.Fatalf("UpsertMediaItem: %v", err)
		}
		if _, err := db.UpsertPlaybackProgress(ctx, kid.ID, it.ID, 300, 1000, nil); err != nil {
			t.Fatalf("UpsertPlaybackProgress: %v", err)
		}
	}

	// Without overrides the unrated episode is hidden (fail closed) and the TV-PG one is visible.
	assertAccess := func(item MediaItem, want bool) {
		t.Helper()
		got, err := db.CanUserAccessItemRating(ctx, kid, item)
		if err != nil {
			t.Fatalf("CanUserAccessItemRating: %v", err)
		}
		if got != want {
			t.Fatalf("CanUserAccessItemRating(%s) = %v, want %v", item.ID, got, want)
		}
	}
	assertAccess(unrated, false)
	assertAccess(mild, true)

	// Lock the gentle show to TV-G and the grim show to TV-MA.
	for _, o := range []SeriesOverride{
		{LibraryID: "lib-tv", SeriesTitle: "Gentle Show", ContentRating: "TV-G", LockedFields: []string{"content_rating"}},
		{LibraryID: "lib-tv", SeriesTitle: "Grim Show", ContentRating: "TV-MA", LockedFields: []string{"content_rating"}},
	} {
		if _, err := db.SaveSeriesOverride(ctx, o); err != nil {
			t.Fatalf("SaveSeriesOverride: %v", err)
		}
	}
	assertAccess(unrated, true)
	assertAccess(mild, false)

	cw, err := db.ListContinueWatching(ctx, kid.ID, 20, nil, false, kid.EffectiveMaxContentRating())
	if err != nil {
		t.Fatalf("ListContinueWatching: %v", err)
	}
	if len(cw) != 1 || cw[0].Item.ID != unrated.ID {
		t.Fatalf("Continue Watching should follow the locked series ratings, got %+v", cw)
	}

	eps, err := db.ListSeriesEpisodes(ctx, "lib-tv", "Grim Show", kid.ID, nil, false, kid.EffectiveMaxContentRating())
	if err != nil {
		t.Fatalf("ListSeriesEpisodes: %v", err)
	}
	if len(eps) != 0 {
		t.Fatalf("episode list should hide a series locked to TV-MA, got %d", len(eps))
	}

	if err := db.AddUserMediaMark(ctx, kid.ID, mild.ID, "watchlist"); err != nil {
		t.Fatalf("AddUserMediaMark: %v", err)
	}
	marks, _, err := db.ListUserMediaMarks(ctx, kid.ID, "watchlist", nil, false, 50, 0, kid.EffectiveMaxContentRating())
	if err != nil {
		t.Fatalf("ListUserMediaMarks: %v", err)
	}
	if len(marks) != 0 {
		t.Fatalf("watchlist should hide an episode of a series locked to TV-MA, got %d", len(marks))
	}

	// Unlocking the field restores the episode's own rating.
	o, err := db.GetSeriesOverride(ctx, "lib-tv", "Grim Show")
	if err != nil {
		t.Fatalf("GetSeriesOverride: %v", err)
	}
	o.LockedFields = []string{}
	if _, err := db.SaveSeriesOverride(ctx, o); err != nil {
		t.Fatalf("SaveSeriesOverride unlock: %v", err)
	}
	assertAccess(mild, true)
}
