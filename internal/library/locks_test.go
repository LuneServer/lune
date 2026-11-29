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

func strPtr(s string) *string { return &s }

func TestLockedMetadataSurvivesScansAndRefresh(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	root := t.TempDir()
	path := filepath.Join(root, "Wrong Name (2016).mkv")
	if err := os.WriteFile(path, []byte("video"), 0o644); err != nil {
		t.Fatal(err)
	}
	enricher := &stubMatchingEnricher{}
	svc := NewService(db, noopMatchProber{}, nil)
	svc.SetEnricher(enricher)
	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, err := svc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 1 {
		t.Fatalf("ListItems: %v %+v", err, items)
	}
	id := items[0].ID

	year := 1999
	genres := []string{"Drama", " drama ", "Sci-Fi", ""}
	edited, err := svc.UpdateItemMetadata(ctx, id, MetadataEdit{
		Title:    strPtr("  The Right Name "),
		Year:     &year,
		Overview: strPtr("Written by hand."),
		Genres:   &genres,
	})
	if err != nil {
		t.Fatalf("UpdateItemMetadata: %v", err)
	}
	if edited.Title != "The Right Name" || edited.SortTitle != "Right Name" || edited.Year == nil || *edited.Year != 1999 || edited.GenresJSON != `["Drama","Sci-Fi"]` {
		t.Fatalf("unexpected edit result %+v", edited)
	}
	wantLocks := []string{FieldTitle, FieldYear, FieldOverview, FieldGenres}
	if !reflect.DeepEqual(edited.LockedFields, wantLocks) {
		t.Fatalf("locks = %v, want %v", edited.LockedFields, wantLocks)
	}

	check := func(stage string) store.MediaItem {
		t.Helper()
		got, err := svc.GetItem(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if got.Title != "The Right Name" || got.Overview != "Written by hand." || got.Year == nil || *got.Year != 1999 || got.GenresJSON != `["Drama","Sci-Fi"]` {
			t.Fatalf("%s: locked fields overwritten: %+v", stage, got)
		}
		if !reflect.DeepEqual(got.LockedFields, wantLocks) {
			t.Fatalf("%s: locks = %v", stage, got.LockedFields)
		}
		return got
	}

	if _, err := svc.ScanSync(ctx, lib.ID, true); err != nil {
		t.Fatal(err)
	}
	check("force scan")

	// A changed file is re-parsed from its name; the locks still hold.
	if err := os.WriteFile(path, []byte("video, re-encoded"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	check("changed file scan")

	// Identifying by TMDB ID rebinds the item; unlocked fields follow TMDB, locked ones stay.
	refreshed, err := svc.RefreshItem(ctx, id, "", nil, "329865")
	if err != nil {
		t.Fatal(err)
	}
	if refreshed.TMDBID != "329865" {
		t.Fatalf("tmdb binding not updated: %q", refreshed.TMDBID)
	}
	check("refresh")

	// Unlocking everything lets the next refresh replace the edits.
	if _, err := svc.UpdateItemMetadata(ctx, id, MetadataEdit{LockedFields: &[]string{}}); err != nil {
		t.Fatal(err)
	}
	refreshed, err = svc.RefreshItem(ctx, id, "", nil, "329865")
	if err != nil {
		t.Fatal(err)
	}
	if refreshed.Title != "Pinned Movie 329865" || refreshed.Overview != "matched directly by id 329865" || len(refreshed.LockedFields) != 0 {
		t.Fatalf("unlocked refresh kept edits: %+v", refreshed)
	}
}

func TestUpdateItemMetadataValidation(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	root := t.TempDir()
	_ = os.WriteFile(filepath.Join(root, "Film (2020).mkv"), []byte("v"), 0o644)
	svc := NewService(db, noopMatchProber{}, nil)
	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, _ := svc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	id := items[0].ID

	badYear, badRating := 1700, 11.0
	for name, edit := range map[string]MetadataEdit{
		"empty title":  {Title: strPtr("  ")},
		"year":         {Year: &badYear},
		"rating":       {Rating: &badRating},
		"release date": {ReleaseDate: strPtr("2020-13-01")},
		"unknown lock": {LockedFields: &[]string{"file_path"}},
	} {
		if _, err := svc.UpdateItemMetadata(ctx, id, edit); !errors.Is(err, ErrInvalidMetadata) {
			t.Errorf("%s: err = %v, want ErrInvalidMetadata", name, err)
		}
	}
	if _, err := svc.UpdateItemMetadata(ctx, "missing", MetadataEdit{Title: strPtr("x")}); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing item: err = %v", err)
	}

	// Year 0 clears; an explicit lock list replaces the edited-field default.
	zero := 0
	got, err := svc.UpdateItemMetadata(ctx, id, MetadataEdit{Year: &zero, Tagline: strPtr("Hi"), LockedFields: &[]string{"TAGLINE", "tagline"}})
	if err != nil {
		t.Fatal(err)
	}
	if got.Year != nil || got.Tagline != "Hi" || !reflect.DeepEqual(got.LockedFields, []string{FieldTagline}) {
		t.Fatalf("unexpected %+v", got)
	}
}
