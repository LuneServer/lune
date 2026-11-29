package library

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestSeriesMetadataLocksKeepMergingIntact(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	root := t.TempDir()
	write := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), []byte("video "+name), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// Two releases spell the show differently; they merge into one series.
	write("Re Zero - S01E01.mkv")
	write("Re-Zero - S01E02.mkv")
	write("Frieren - S01E01.mkv")

	svc := NewService(db, noopMatchProber{}, nil)
	lib, err := svc.CreateLibrary(ctx, "Shows", "shows", root)
	if err != nil {
		t.Fatal(err)
	}
	scan := func(force bool) {
		t.Helper()
		if _, err := svc.ScanSync(ctx, lib.ID, force); err != nil {
			t.Fatal(err)
		}
	}
	seriesByTitle := func() map[string]store.SeriesSummary {
		t.Helper()
		list, err := svc.ListSeries(ctx, lib.ID, "", "", nil, false)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]store.SeriesSummary{}
		for _, ss := range list {
			out[ss.Title] = ss
		}
		return out
	}
	scan(false)
	before := seriesByTitle()
	if len(before) != 2 {
		t.Fatalf("want 2 series after first scan, got %+v", before)
	}
	var reZero string
	for title, ss := range before {
		if ss.EpisodeCount == 2 {
			reZero = title
		}
	}
	if reZero == "" {
		t.Fatalf("spellings did not merge: %+v", before)
	}

	// Rename and annotate the series.
	newTitle := "Re:ZERO -Starting Life in Another World-"
	year := 2016
	genres := []string{"Fantasy", "Drama"}
	o, title, err := svc.UpdateSeriesMetadata(ctx, lib.ID, reZero, SeriesMetadataEdit{
		Title: &newTitle, Year: &year, Overview: strPtr("Subaru keeps dying."), Genres: &genres,
	})
	if err != nil {
		t.Fatalf("UpdateSeriesMetadata: %v", err)
	}
	if title != newTitle || !reflect.DeepEqual(o.LockedFields, []string{FieldTitle, FieldYear, FieldOverview, FieldGenres}) {
		t.Fatalf("title %q, locks %v", title, o.LockedFields)
	}
	check := func(stage string, wantEpisodes int) {
		t.Helper()
		got := seriesByTitle()
		ss, ok := got[newTitle]
		if len(got) != 2 || !ok || ss.EpisodeCount != wantEpisodes {
			t.Fatalf("%s: series = %+v", stage, got)
		}
		if ss.Overview != "Subaru keeps dying." || ss.Year == nil || *ss.Year != 2016 || ss.GenresJSON != `["Fantasy","Drama"]` {
			t.Fatalf("%s: locked fields not shown: %+v", stage, ss)
		}
	}
	check("after edit", 2)

	// A new episode under the old spelling joins the renamed series.
	write("Re Zero - S01E03.mkv")
	scan(false)
	check("new episode", 3)

	// A force re-scan re-parses every filename back to the old spellings; they still merge
	// and the locked title wins.
	scan(true)
	check("force re-scan", 3)

	// Filters and sorting see the locked values.
	filtered, err := svc.ListSeriesFiltered(ctx, store.SeriesListFilter{LibraryID: lib.ID, Genre: "Fantasy"})
	if err != nil || len(filtered) != 1 || filtered[0].Title != newTitle {
		t.Fatalf("genre filter: %v %+v", err, filtered)
	}
	filtered, err = svc.ListSeriesFiltered(ctx, store.SeriesListFilter{LibraryID: lib.ID, Year: 2016})
	if err != nil || len(filtered) != 1 || filtered[0].Title != newTitle {
		t.Fatalf("year filter: %v %+v", err, filtered)
	}

	// Renaming onto another series' title is refused rather than merging two shows.
	frieren := "frieren"
	if _, _, err := svc.UpdateSeriesMetadata(ctx, lib.ID, newTitle, SeriesMetadataEdit{Title: &frieren}); !errors.Is(err, ErrSeriesTitleTaken) {
		t.Fatalf("collision err = %v", err)
	}
	// So is a near-duplicate: a title the merge would treat as the same spelling as another
	// series' would make its spelling lookup ambiguous and strand that show's episodes.
	for _, near := range []string{"The Frieren!", "FRIEREN"} {
		near := near
		if _, _, err := svc.UpdateSeriesMetadata(ctx, lib.ID, newTitle, SeriesMetadataEdit{Title: &near}); !errors.Is(err, ErrSeriesTitleTaken) {
			t.Fatalf("near-duplicate %q err = %v", near, err)
		}
	}
	check("after refused renames", 3)
	if _, _, err := svc.UpdateSeriesMetadata(ctx, lib.ID, newTitle, SeriesMetadataEdit{LockedFields: &[]string{"sort_title"}}); !errors.Is(err, ErrInvalidMetadata) {
		t.Fatalf("bad lock err = %v", err)
	}

	// Identifying the series on TMDB keeps the locked title; the override follows the new ID.
	enricher := &stubMatchingEnricher{}
	svc.SetEnricher(enricher)
	n, resolved, err := svc.RefreshSeries(ctx, lib.ID, newTitle, "", nil, "999")
	if err != nil || n != 3 || resolved != newTitle {
		t.Fatalf("RefreshSeries = %d %q %v", n, resolved, err)
	}
	check("identify", 3)
	if o, ok, _ := svc.GetSeriesOverride(ctx, lib.ID, newTitle); !ok || o.TMDBID != "999" {
		t.Fatalf("override after identify = %+v (ok %v)", o, ok)
	}
	scan(true)
	check("force re-scan after identify", 3)
	svc.SetEnricher(nil)

	// Unlocking the title renames the series back; other locks stay.
	o, title, err = svc.UpdateSeriesMetadata(ctx, lib.ID, newTitle, SeriesMetadataEdit{LockedFields: &[]string{FieldOverview}})
	if err != nil {
		t.Fatal(err)
	}
	if title != reZero || !reflect.DeepEqual(o.LockedFields, []string{FieldOverview}) {
		t.Fatalf("unlock title: %q %v", title, o.LockedFields)
	}
	got := seriesByTitle()
	if ss := got[reZero]; len(got) != 2 || ss.EpisodeCount != 3 || ss.Overview != "Subaru keeps dying." || ss.GenresJSON == `["Fantasy","Drama"]` {
		t.Fatalf("after title unlock: %+v", got)
	}

	// Unlocking everything removes the override.
	if _, _, err := svc.UpdateSeriesMetadata(ctx, lib.ID, reZero, SeriesMetadataEdit{LockedFields: &[]string{}}); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := svc.GetSeriesOverride(ctx, lib.ID, reZero); ok {
		t.Fatal("override should be gone once nothing is locked")
	}

	// Re-spelling a series' own name (same normalised key, no other series) is fine.
	respelled := "RE: ZERO"
	if store.NormalizeSeriesKey(respelled) != store.NormalizeSeriesKey(reZero) {
		t.Fatalf("test setup: %q and %q should share a key", respelled, reZero)
	}
	if _, title, err := svc.UpdateSeriesMetadata(ctx, lib.ID, reZero, SeriesMetadataEdit{Title: &respelled}); err != nil || title != respelled {
		t.Fatalf("own re-spelling: %q %v", title, err)
	}
	if got := seriesByTitle(); len(got) != 2 || got[respelled].EpisodeCount != 3 {
		t.Fatalf("after own re-spelling: %+v", got)
	}
}

func TestLibraryFacetsFollowEdits(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	root := t.TempDir()
	for _, n := range []string{"Re Zero - S01E01.mkv", "Re Zero - S01E02.mkv"} {
		_ = os.WriteFile(filepath.Join(root, n), []byte(n), 0o644)
	}
	// An episode NFO gives the series a genre the admin will later replace.
	_ = os.WriteFile(filepath.Join(root, "Re Zero - S01E01.nfo"), []byte(`<episodedetails><genre>Drama</genre></episodedetails>`), 0o644)
	svc := NewService(db, noopMatchProber{}, nil)
	lib, _ := svc.CreateLibrary(ctx, "Shows", "shows", root)
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	facets := func() store.LibraryFacets {
		t.Helper()
		f, err := svc.GetLibraryFacets(ctx, lib.ID)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	series, _ := svc.ListSeries(ctx, lib.ID, "", "", nil, false)
	var title string
	for _, s := range series {
		if s.EpisodeCount == 2 {
			title = s.Title
		}
	}
	if title == "" {
		t.Fatalf("series not found: %+v", series)
	}

	// A series edit replaces its episodes' genres, rating and year in the facets.
	genres := []string{"Hello", "Isekai"}
	year := 2016
	if _, _, err := svc.UpdateSeriesMetadata(ctx, lib.ID, title, SeriesMetadataEdit{
		Genres: &genres, Year: &year, ContentRating: strPtr("TV-MA"),
	}); err != nil {
		t.Fatal(err)
	}
	f := facets()
	if !reflect.DeepEqual(f.Genres, []string{"Hello", "Isekai"}) || !reflect.DeepEqual(f.ContentRatings, []string{"TV-MA"}) {
		t.Fatalf("facets after series edit: %+v", f)
	}
	if !containsInt(f.Years, 2016) {
		t.Fatalf("years %v lack 2016", f.Years)
	}
	if got, _ := svc.ListSeriesFiltered(ctx, store.SeriesListFilter{LibraryID: lib.ID, Genre: "hello"}); len(got) != 1 {
		t.Fatalf("filtering by the new genre: %+v", got)
	}

	// Unlocking the genres brings the episodes' own genre back.
	if _, _, err := svc.UpdateSeriesMetadata(ctx, lib.ID, title, SeriesMetadataEdit{LockedFields: &[]string{FieldYear, FieldContentRating}}); err != nil {
		t.Fatal(err)
	}
	if f = facets(); !reflect.DeepEqual(f.Genres, []string{"Drama"}) {
		t.Fatalf("facets after unlock: %+v", f.Genres)
	}

	// A movie's added genre is a facet of its library too.
	movieRoot := t.TempDir()
	_ = os.WriteFile(filepath.Join(movieRoot, "Film (2020).mkv"), []byte("v"), 0o644)
	movies, _ := svc.CreateLibrary(ctx, "Movies", "movies", movieRoot)
	if _, err := svc.ScanSync(ctx, movies.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, _ := svc.ListItems(ctx, store.MediaListFilter{LibraryID: movies.ID})
	movieGenres := []string{"Hello"}
	if _, err := svc.UpdateItemMetadata(ctx, items[0].ID, MetadataEdit{Genres: &movieGenres}); err != nil {
		t.Fatal(err)
	}
	if mf, err := svc.GetLibraryFacets(ctx, movies.ID); err != nil || !reflect.DeepEqual(mf.Genres, []string{"Hello"}) {
		t.Fatalf("movie facets: %+v %v", mf.Genres, err)
	}
}

func containsInt(list []int, v int) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
