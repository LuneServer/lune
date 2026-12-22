package store

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"
)

func TestContentRatingTiersAndNormalization(t *testing.T) {
	cases := []struct {
		raw       string
		wantTier  int
		wantOK    bool
		canonical string
	}{
		{"G", RatingTierG, true, "G"},
		{"g", RatingTierG, true, "G"},
		{"TV-Y", RatingTierG, true, "G"},
		{"TV-Y7", RatingTierG, true, "G"},
		{"TV-Y7-FV", RatingTierG, true, "G"},
		{"TV-G", RatingTierG, true, "G"},
		{"PG", RatingTierPG, true, "PG"},
		{"TV-PG", RatingTierPG, true, "PG"},
		{"PG-13", RatingTierPG13, true, "PG-13"},
		{"pg13", RatingTierPG13, true, "PG-13"},
		{"TV-14", RatingTierPG13, true, "PG-13"},
		{"R", RatingTierR, true, "R"},
		{"TV-MA", RatingTierR, true, "R"},
		{"NC-17", RatingTierNC17, true, "NC-17"},
		{"", 0, false, ""},
		{"NR", 0, false, ""},
		{"Unrated", 0, false, ""},
		{"BOGUS", 0, false, ""},
	}
	for _, tc := range cases {
		tier, ok := ContentRatingTier(tc.raw)
		if tier != tc.wantTier || ok != tc.wantOK {
			t.Errorf("ContentRatingTier(%q) = (%d, %v), want (%d, %v)", tc.raw, tier, ok, tc.wantTier, tc.wantOK)
		}
		norm, normOK := NormalizeMaxContentRating(tc.raw)
		if tc.raw == "" {
			if norm != "" || !normOK {
				t.Errorf("NormalizeMaxContentRating(\"\") = (%q, %v), want (\"\", true)", norm, normOK)
			}
		} else if norm != tc.canonical || normOK != tc.wantOK {
			t.Errorf("NormalizeMaxContentRating(%q) = (%q, %v), want (%q, %v)", tc.raw, norm, normOK, tc.canonical, tc.wantOK)
		}
	}

	// Unrestricted allows everything including unrated.
	if !IsContentRatingAllowed("", "") || !IsContentRatingAllowed("NR", "") || !IsContentRatingAllowed("NC-17", "") {
		t.Fatalf("unrestricted max rating should allow all ratings")
	}

	// PG allows G/TV-Y/TV-Y7/TV-G/PG/TV-PG, denies PG-13/TV-14/R/TV-MA/NC-17/unrated.
	for _, allowed := range []string{"G", "TV-Y", "TV-Y7", "TV-G", "PG", "TV-PG", " pg "} {
		if !IsContentRatingAllowed(allowed, "PG") {
			t.Errorf("expected %q allowed under PG", allowed)
		}
	}
	for _, denied := range []string{"PG-13", "TV-14", "R", "TV-MA", "NC-17", "", "NR", "Unrated"} {
		if IsContentRatingAllowed(denied, "PG") {
			t.Errorf("expected %q denied under PG", denied)
		}
	}
}

func TestStoreEnforcesMaxContentRatingAcrossCatalogAndCollections(t *testing.T) {
	ctx := context.Background()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer db.Close()

	if err := db.CreateLibrary(ctx, Library{ID: "lib-mov", Name: "Movies", Kind: "movies", RootPath: "/movies"}); err != nil {
		t.Fatalf("CreateLibrary movies: %v", err)
	}
	if err := db.CreateLibrary(ctx, Library{ID: "lib-tv", Name: "Shows", Kind: "shows", RootPath: "/shows"}); err != nil {
		t.Fatalf("CreateLibrary shows: %v", err)
	}
	if err := db.CreateUser(ctx, User{ID: "u-kid", Username: "kid", DisplayName: "Kid", PasswordHash: "h", Role: "member"}); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	movies := []MediaItem{
		{ID: "m-g", LibraryID: "lib-mov", Kind: "movie", Title: "Toy Film", SortTitle: "Toy Film", FilePath: "/movies/toy.mkv", ContentRating: "G", GenresJSON: `["Animation","Family"]`},
		{ID: "m-pg", LibraryID: "lib-mov", Kind: "movie", Title: "Adventure", SortTitle: "Adventure", FilePath: "/movies/adv.mkv", ContentRating: "PG", GenresJSON: `["Animation","Family"]`},
		{ID: "m-pg13", LibraryID: "lib-mov", Kind: "movie", Title: "SciFi", SortTitle: "SciFi", FilePath: "/movies/scifi.mkv", ContentRating: "PG-13", GenresJSON: `["Animation","Family"]`},
		{ID: "m-r", LibraryID: "lib-mov", Kind: "movie", Title: "Slasher", SortTitle: "Slasher", FilePath: "/movies/slasher.mkv", ContentRating: "R", GenresJSON: `["Animation","Family"]`},
		{ID: "m-nr", LibraryID: "lib-mov", Kind: "movie", Title: "Unrated Indie", SortTitle: "Unrated Indie", FilePath: "/movies/nr.mkv", ContentRating: "", GenresJSON: `["Animation","Family"]`},
	}
	for _, m := range movies {
		if err := db.UpsertMediaItem(ctx, m); err != nil {
			t.Fatalf("UpsertMediaItem %s: %v", m.ID, err)
		}
	}

	s1, e1, e2 := 1, 1, 2
	episodes := []MediaItem{
		{ID: "ep-kid-1", LibraryID: "lib-tv", Kind: "episode", Title: "Bluey 1", SortTitle: "Bluey 1", SeriesTitle: "Bluey", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: "/shows/bluey1.mkv", ContentRating: "TV-Y", GenresJSON: `["Animation"]`},
		{ID: "ep-kid-2", LibraryID: "lib-tv", Kind: "episode", Title: "Bluey 2", SortTitle: "Bluey 2", SeriesTitle: "Bluey", SeasonNumber: &s1, EpisodeNumber: &e2, FilePath: "/shows/bluey2.mkv", ContentRating: "TV-Y", GenresJSON: `["Animation"]`},
		{ID: "ep-ma-1", LibraryID: "lib-tv", Kind: "episode", Title: "Dark 1", SortTitle: "Dark 1", SeriesTitle: "Dark Show", SeasonNumber: &s1, EpisodeNumber: &e1, FilePath: "/shows/dark1.mkv", ContentRating: "TV-MA", GenresJSON: `["Animation"]`},
		{ID: "ep-ma-2", LibraryID: "lib-tv", Kind: "episode", Title: "Dark 2", SortTitle: "Dark 2", SeriesTitle: "Dark Show", SeasonNumber: &s1, EpisodeNumber: &e2, FilePath: "/shows/dark2.mkv", ContentRating: "TV-MA", GenresJSON: `["Animation"]`},
	}
	for _, ep := range episodes {
		if err := db.UpsertMediaItem(ctx, ep); err != nil {
			t.Fatalf("UpsertMediaItem %s: %v", ep.ID, err)
		}
	}

	// 1. ListMediaItems with PG cap -> only G and PG movies.
	got, total, err := db.ListMediaItems(ctx, MediaListFilter{LibraryID: "lib-mov", MaxContentRating: "PG", Limit: 20})
	if err != nil {
		t.Fatalf("ListMediaItems: %v", err)
	}
	if total != 2 || len(got) != 2 {
		t.Fatalf("expected 2 movies under PG, got total=%d len=%d", total, len(got))
	}

	// The library counts and filter values follow the cap too, so neither gives away a hidden title.
	for _, tc := range []struct {
		cap        string
		movies, tv int
	}{{"", 5, 4}, {"PG", 2, 2}, {"nonsense", 0, 0}} {
		libs, err := db.ListLibrariesFiltered(ctx, []string{"lib-mov", "lib-tv"}, true, tc.cap)
		if err != nil {
			t.Fatalf("ListLibrariesFiltered: %v", err)
		}
		if len(libs) != 2 || libs[0].ItemCount != tc.movies || libs[1].ItemCount != tc.tv {
			t.Fatalf("cap %q: library counts = %+v, want %d and %d", tc.cap, libs, tc.movies, tc.tv)
		}
	}
	facets, err := db.GetLibraryFacets(ctx, "lib-mov", "PG")
	if err != nil {
		t.Fatalf("GetLibraryFacets: %v", err)
	}
	if want := []string{"G", "PG"}; !reflect.DeepEqual(facets.ContentRatings, want) {
		t.Fatalf("facet ratings under PG = %v, want %v", facets.ContentRatings, want)
	}

	// 2. ListSeriesFiltered & ListSeriesEpisodes with PG cap -> only Bluey (TV-Y).
	ser, err := db.ListSeriesFiltered(ctx, SeriesListFilter{MaxContentRating: "PG"})
	if err != nil {
		t.Fatalf("ListSeriesFiltered: %v", err)
	}
	if len(ser) != 1 || ser[0].Title != "Bluey" {
		t.Fatalf("expected only Bluey under PG, got %+v", ser)
	}
	maEps, err := db.ListSeriesEpisodes(ctx, "lib-tv", "Dark Show", "u-kid", nil, false, "PG")
	if err != nil {
		t.Fatalf("ListSeriesEpisodes: %v", err)
	}
	if len(maEps) != 0 {
		t.Fatalf("expected 0 episodes for TV-MA show under PG, got %d", len(maEps))
	}

	// 3. FindSimilarMedia with PG cap -> only PG movie similar to G movie, never PG-13/R/unrated.
	simMovies, _, err := db.FindSimilarMedia(ctx, movies[0], nil, false, 10, "PG")
	if err != nil {
		t.Fatalf("FindSimilarMedia movies: %v", err)
	}
	if len(simMovies) != 1 || simMovies[0].ID != "m-pg" {
		t.Fatalf("expected only m-pg in similar movies under PG, got %+v", simMovies)
	}
	_, simSeries, err := db.FindSimilarMedia(ctx, episodes[0], nil, false, 10, "PG")
	if err != nil {
		t.Fatalf("FindSimilarMedia series: %v", err)
	}
	if len(simSeries) != 0 {
		t.Fatalf("expected 0 similar series under PG (TV-MA excluded), got %+v", simSeries)
	}

	// 4. ListContinueWatching & ListNextUp with PG cap.
	f, tr := false, true
	_, _ = db.UpsertPlaybackProgress(ctx, "u-kid", "m-pg", 1000, 10000, &f)
	_, _ = db.UpsertPlaybackProgress(ctx, "u-kid", "m-r", 1000, 10000, &f)
	cw, err := db.ListContinueWatching(ctx, "u-kid", 10, nil, false, "PG")
	if err != nil {
		t.Fatalf("ListContinueWatching: %v", err)
	}
	if len(cw) != 1 || cw[0].Item.ID != "m-pg" {
		t.Fatalf("expected only m-pg in Continue Watching under PG, got %+v", cw)
	}

	_, _ = db.UpsertPlaybackProgress(ctx, "u-kid", "ep-kid-1", 10000, 10000, &tr)
	_, _ = db.UpsertPlaybackProgress(ctx, "u-kid", "ep-ma-1", 10000, 10000, &tr)
	nu, err := db.ListNextUp(ctx, "u-kid", nil, 10, "PG")
	if err != nil {
		t.Fatalf("ListNextUp: %v", err)
	}
	if len(nu) != 1 || nu[0].Item.ID != "ep-kid-2" {
		t.Fatalf("expected only ep-kid-2 in Next Up under PG, got %+v", nu)
	}

	// 5. Collections with PG cap: mixed collection shows only allowed items; R-only collection hidden.
	mixedCol, err := db.CreateCollection(ctx, Collection{ID: "c-mix", Name: "Mixed"})
	if err != nil {
		t.Fatalf("CreateCollection mixed: %v", err)
	}
	if err := db.AddItemsToCollection(ctx, mixedCol.ID, []string{"m-g", "m-r"}); err != nil {
		t.Fatalf("AddItemsToCollection mixed: %v", err)
	}
	rOnlyCol, err := db.CreateCollection(ctx, Collection{ID: "c-r", Name: "Adult Only"})
	if err != nil {
		t.Fatalf("CreateCollection adult: %v", err)
	}
	if err := db.AddItemsToCollection(ctx, rOnlyCol.ID, []string{"m-r"}); err != nil {
		t.Fatalf("AddItemsToCollection adult: %v", err)
	}

	cols, colTotal, err := db.ListCollections(ctx, "", nil, false, 20, 0, "PG")
	if err != nil {
		t.Fatalf("ListCollections: %v", err)
	}
	if colTotal != 1 || len(cols) != 1 || cols[0].ID != mixedCol.ID || cols[0].ItemCount != 1 {
		t.Fatalf("expected only mixed collection with 1 item under PG, got total=%d cols=%+v", colTotal, cols)
	}
	mixItems, err := db.ListCollectionItems(ctx, mixedCol.ID, nil, false, "PG")
	if err != nil || len(mixItems) != 1 || mixItems[0].ID != "m-g" {
		t.Fatalf("expected only m-g in mixed collection under PG, got %+v err=%v", mixItems, err)
	}
	hasAccess, err := db.CollectionHasAccessibleItems(ctx, rOnlyCol.ID, nil, false, "PG")
	if err != nil || hasAccess {
		t.Fatalf("expected adult collection inaccessible under PG, got hasAccess=%v err=%v", hasAccess, err)
	}
}
