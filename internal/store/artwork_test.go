package store

import (
	"context"
	"path/filepath"
	"slices"
	"testing"
)

func TestArtworkConfigDefaultsAndPersistence(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer db.Close()

	// Default must be off (false).
	cfg, err := db.GetArtworkConfig(ctx)
	if err != nil {
		t.Fatalf("GetArtworkConfig default: %v", err)
	}
	if cfg.FullResBackdrops {
		t.Fatalf("expected FullResBackdrops=false by default, got true")
	}

	// Enable and verify persistence.
	if err := db.SaveArtworkConfig(ctx, ArtworkConfig{FullResBackdrops: true}); err != nil {
		t.Fatalf("SaveArtworkConfig(true): %v", err)
	}
	got, err := db.GetArtworkConfig(ctx)
	if err != nil || !got.FullResBackdrops {
		t.Fatalf("GetArtworkConfig after true = (%+v, %v), want true", got, err)
	}

	// Disable and verify persistence.
	if err := db.SaveArtworkConfig(ctx, ArtworkConfig{FullResBackdrops: false}); err != nil {
		t.Fatalf("SaveArtworkConfig(false): %v", err)
	}
	got, err = db.GetArtworkConfig(ctx)
	if err != nil || got.FullResBackdrops {
		t.Fatalf("GetArtworkConfig after false = (%+v, %v), want false", got, err)
	}

	// Malformed stored JSON falls back safely to default (false).
	if err := db.SetSetting(ctx, ArtworkConfigSettingKey, "{bad-json"); err != nil {
		t.Fatalf("SetSetting malformed: %v", err)
	}
	got, err = db.GetArtworkConfig(ctx)
	if err != nil || got.FullResBackdrops {
		t.Fatalf("GetArtworkConfig malformed = (%+v, %v), want default false", got, err)
	}
}

func TestListTitleBackdropPaths(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer db.Close()

	moviesLib := Library{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: "/movies"}
	if err := db.CreateLibrary(ctx, moviesLib); err != nil {
		t.Fatalf("CreateLibrary movies: %v", err)
	}
	showsLib := Library{ID: "lib-shows", Name: "Shows", Kind: "shows", RootPath: "/shows"}
	if err := db.CreateLibrary(ctx, showsLib); err != nil {
		t.Fatalf("CreateLibrary shows: %v", err)
	}

	intPtr := func(v int) *int { return &v }

	// Two editions of the same movie sharing one TMDB backdrop -> deduplicated to 1.
	for i, path := range []string{"/movies/Dune.mkv", "/movies/Dune.IMAX.mkv"} {
		if err := db.UpsertMediaItem(ctx, MediaItem{
			ID:           "movie-" + string(rune('a'+i)),
			LibraryID:    moviesLib.ID,
			Kind:         "movie",
			Title:        "Dune",
			SortTitle:    "Dune",
			FilePath:     path,
			BackdropPath: "data/artwork/tmdb/w1280/du/DuneBG.jpg",
		}); err != nil {
			t.Fatalf("UpsertMediaItem movie: %v", err)
		}
	}

	// Series A (unlocked): 2 episodes with distinct stills -> only S01E01 hero included.
	if err := db.UpsertMediaItem(ctx, MediaItem{
		ID:            "ep-a-2",
		LibraryID:     showsLib.ID,
		Kind:          "episode",
		Title:         "Episode 2",
		SortTitle:     "Episode 2",
		SeriesTitle:   "Andor",
		SeasonNumber:  intPtr(1),
		EpisodeNumber: intPtr(2),
		FilePath:      "/shows/Andor/S01E02.mkv",
		BackdropPath:  "data/artwork/tmdb/w1280/a2/AndorEp2.jpg",
	}); err != nil {
		t.Fatalf("UpsertMediaItem ep-a-2: %v", err)
	}
	if err := db.UpsertMediaItem(ctx, MediaItem{
		ID:            "ep-a-1",
		LibraryID:     showsLib.ID,
		Kind:          "episode",
		Title:         "Episode 1",
		SortTitle:     "Episode 1",
		SeriesTitle:   "Andor",
		SeasonNumber:  intPtr(1),
		EpisodeNumber: intPtr(1),
		FilePath:      "/shows/Andor/S01E01.mkv",
		BackdropPath:  "data/artwork/tmdb/w1280/a1/AndorEp1.jpg",
	}); err != nil {
		t.Fatalf("UpsertMediaItem ep-a-1: %v", err)
	}

	// Series B (locked backdrop override): override replaces episode still.
	if err := db.UpsertMediaItem(ctx, MediaItem{
		ID:            "ep-b-1",
		LibraryID:     showsLib.ID,
		Kind:          "episode",
		Title:         "Pilot",
		SortTitle:     "Pilot",
		SeriesTitle:   "Severance",
		SeasonNumber:  intPtr(1),
		EpisodeNumber: intPtr(1),
		FilePath:      "/shows/Severance/S01E01.mkv",
		BackdropPath:  "data/artwork/tmdb/w1280/s1/SevEp1.jpg",
	}); err != nil {
		t.Fatalf("UpsertMediaItem ep-b-1: %v", err)
	}
	if _, err := db.SaveSeriesOverride(ctx, SeriesOverride{
		LibraryID:    showsLib.ID,
		SeriesTitle:  "Severance",
		BackdropPath: "data/artwork/tmdb/w1280/sv/SevLockedBG.jpg",
		LockedFields: []string{"backdrop"},
		Aliases:      []string{"severance"},
	}); err != nil {
		t.Fatalf("SaveSeriesOverride: %v", err)
	}

	// Detached/orphaned series_overrides (no active episodes, empty series_title, or NULL series_title)
	// must all be excluded from title and series hero backdrop queries.
	if _, err := db.SaveSeriesOverride(ctx, SeriesOverride{
		LibraryID:    showsLib.ID,
		SeriesTitle:  "GhostShow",
		BackdropPath: "data/artwork/tmdb/w1280/gh/GhostLockedBG.jpg",
		LockedFields: []string{"backdrop"},
		Aliases:      []string{"ghostshow"},
	}); err != nil {
		t.Fatalf("SaveSeriesOverride detached: %v", err)
	}
	if _, err := db.db.ExecContext(ctx, `
		INSERT INTO series_overrides (id, library_id, series_title, backdrop_path, locked_fields)
		VALUES
			('ov-empty', ?, '', 'data/artwork/tmdb/w1280/em/EmptyTitleBG.jpg', '["backdrop"]'),
			('ov-null', ?, NULL, 'data/artwork/tmdb/w1280/nu/NullTitleBG.jpg', '["backdrop"]')`,
		showsLib.ID, showsLib.ID,
	); err != nil {
		t.Fatalf("insert empty/null series_overrides: %v", err)
	}

	// Collection with TMDB backdrop.
	if _, err := db.UpsertTMDBCollection(ctx, 100, "Dune Collection", "", "data/artwork/tmdb/w1280/dc/DuneColBG.jpg"); err != nil {
		t.Fatalf("UpsertTMDBCollection: %v", err)
	}

	got, err := db.ListTitleBackdropPaths(ctx)
	if err != nil {
		t.Fatalf("ListTitleBackdropPaths: %v", err)
	}
	want := []string{
		"data/artwork/tmdb/w1280/a1/AndorEp1.jpg",
		"data/artwork/tmdb/w1280/dc/DuneColBG.jpg",
		"data/artwork/tmdb/w1280/du/DuneBG.jpg",
		"data/artwork/tmdb/w1280/sv/SevLockedBG.jpg",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("ListTitleBackdropPaths = %v, want %v", got, want)
	}

	// GetSeriesHeroBackdropPath returns locked override for active series, first episode for unlocked,
	// and "" for detached/empty series.
	if p, err := db.GetSeriesHeroBackdropPath(ctx, showsLib.ID, "Andor"); err != nil || p != "data/artwork/tmdb/w1280/a1/AndorEp1.jpg" {
		t.Fatalf("GetSeriesHeroBackdropPath(Andor) = (%q, %v), want AndorEp1", p, err)
	}
	if p, err := db.GetSeriesHeroBackdropPath(ctx, showsLib.ID, "Severance"); err != nil || p != "data/artwork/tmdb/w1280/sv/SevLockedBG.jpg" {
		t.Fatalf("GetSeriesHeroBackdropPath(Severance) = (%q, %v), want SevLockedBG", p, err)
	}
	if p, err := db.GetSeriesHeroBackdropPath(ctx, showsLib.ID, "GhostShow"); err != nil || p != "" {
		t.Fatalf("GetSeriesHeroBackdropPath(GhostShow) = (%q, %v), want empty for detached override", p, err)
	}
	if p, err := db.GetSeriesHeroBackdropPath(ctx, showsLib.ID, ""); err != nil || p != "" {
		t.Fatalf("GetSeriesHeroBackdropPath(empty) = (%q, %v), want empty", p, err)
	}

	// ListSeriesHeroBackdropPathsForItems returns hero backdrops ONLY for the touched series.
	andorOnly, err := db.ListSeriesHeroBackdropPathsForItems(ctx, showsLib.ID, []string{"ep-a-2"})
	if err != nil {
		t.Fatalf("ListSeriesHeroBackdropPathsForItems(ep-a-2): %v", err)
	}
	if !slices.Equal(andorOnly, []string{"data/artwork/tmdb/w1280/a1/AndorEp1.jpg"}) {
		t.Fatalf("ListSeriesHeroBackdropPathsForItems(ep-a-2) = %v, want only AndorEp1", andorOnly)
	}
	bothSeries, err := db.ListSeriesHeroBackdropPathsForItems(ctx, showsLib.ID, []string{"ep-a-2", "ep-b-1"})
	if err != nil {
		t.Fatalf("ListSeriesHeroBackdropPathsForItems(both): %v", err)
	}
	wantBoth := []string{
		"data/artwork/tmdb/w1280/a1/AndorEp1.jpg",
		"data/artwork/tmdb/w1280/sv/SevLockedBG.jpg",
	}
	if !slices.Equal(bothSeries, wantBoth) {
		t.Fatalf("ListSeriesHeroBackdropPathsForItems(both) = %v, want %v", bothSeries, wantBoth)
	}
}
