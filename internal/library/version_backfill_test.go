package library

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestBackfillVersionGroupsFromPathsOnly(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()
	root := "/movies"
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib", Name: "Movies", Kind: "movies", RootPath: root}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	year := 1982
	items := []store.MediaItem{
		// Indexed before editions existed: empty edition and key.
		{ID: "br-final", LibraryID: "lib", Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner", Year: &year, TMDBID: "78", FilePath: root + "/Blade Runner (1982)/Blade Runner (1982) {edition-Final Cut}.mkv"},
		{ID: "br-dc", LibraryID: "lib", Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner", Year: &year, TMDBID: "78", FilePath: root + "/Blade Runner (1982)/Blade Runner (1982) [Director's Cut].mkv", LockedFields: []string{FieldEdition}, Edition: "My Cut"},
		// Unidentified movie with a stale title-based key from the earlier rules.
		{ID: "home", LibraryID: "lib", Kind: "movie", Title: "Holiday", SortTitle: "Holiday", Year: &year, FilePath: root + "/Holiday (1982).mkv", VersionGroupKey: "movie:title:holiday:1982"},
	}
	for _, it := range items {
		if err := db.UpsertMediaItem(ctx, it); err != nil {
			t.Fatalf("UpsertMediaItem: %v", err)
		}
		if len(it.LockedFields) > 0 {
			if err := db.UpdateMediaItemMetadata(ctx, it); err != nil {
				t.Fatalf("UpdateMediaItemMetadata: %v", err)
			}
		}
	}

	svc := NewService(db, nil, nil)
	if err := svc.BackfillVersionGroups(ctx); err != nil {
		t.Fatalf("BackfillVersionGroups: %v", err)
	}
	get := func(id string) store.MediaItem {
		it, err := db.GetMediaItem(ctx, id)
		if err != nil {
			t.Fatalf("GetMediaItem %s: %v", id, err)
		}
		return it
	}
	final, dc, home := get("br-final"), get("br-dc"), get("home")
	if final.Edition != "Final Cut" || final.VersionGroupKey != "movie:tmdb:78" {
		t.Fatalf("final cut not backfilled: edition=%q key=%q", final.Edition, final.VersionGroupKey)
	}
	if dc.Edition != "My Cut" || dc.VersionGroupKey != "movie:tmdb:78" {
		t.Fatalf("locked edition must be kept: edition=%q key=%q", dc.Edition, dc.VersionGroupKey)
	}
	if home.VersionGroupKey != "" {
		t.Fatalf("unidentified movie should lose its title-based key, got %q", home.VersionGroupKey)
	}
	if rev, _ := db.GetSetting(ctx, versionGroupsBackfillKey); rev != versionGroupsBackfillRev {
		t.Fatalf("backfill revision not recorded, got %q", rev)
	}
}
