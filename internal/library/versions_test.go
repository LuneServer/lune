package library

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestParseMediaPath_Editions(t *testing.T) {
	root := "/media/movies"
	cases := []struct {
		relPath     string
		wantTitle   string
		wantYear    int
		wantEdition string
	}{
		{
			relPath:     "Blade Runner (1982)/Blade Runner (1982) {edition-Final Cut} 2160p.mkv",
			wantTitle:   "Blade Runner",
			wantYear:    1982,
			wantEdition: "Final Cut",
		},
		{
			relPath:     "Blade Runner (1982)/Blade Runner (1982) [Director's Cut] [1080p].mkv",
			wantTitle:   "Blade Runner",
			wantYear:    1982,
			wantEdition: "Director's Cut",
		},
		{
			relPath:     "Blade Runner (1982)/Blade.Runner.1982.Directors.Cut.2160p.UHD.BluRay.mkv",
			wantTitle:   "Blade Runner",
			wantYear:    1982,
			wantEdition: "Director's Cut",
		},
		{
			relPath:     "Lord of the Rings/The.Lord.of.the.Rings.2001.Extended.Edition.1080p.BluRay.mkv",
			wantTitle:   "The Lord of the Rings",
			wantYear:    2001,
			wantEdition: "Extended Edition",
		},
		{
			relPath:     "Interstellar (2014)/Interstellar (2014) (IMAX) 2160p.mkv",
			wantTitle:   "Interstellar",
			wantYear:    2014,
			wantEdition: "IMAX",
		},
		{
			relPath:     "Deadpool 2 (2018)/Deadpool.2.2018.Unrated.1080p.mkv",
			wantTitle:   "Deadpool 2",
			wantYear:    2018,
			wantEdition: "Unrated",
		},
		{
			relPath:     "Watchmen (2009)/Watchmen (2009) [Ultimate Cut].mkv",
			wantTitle:   "Watchmen",
			wantYear:    2009,
			wantEdition: "Ultimate Cut",
		},
		{
			relPath:     "Alien (1979)/Alien.1979.Remastered.1080p.mkv",
			wantTitle:   "Alien",
			wantYear:    1979,
			wantEdition: "Remastered",
		},
		{
			relPath:     "Blade Runner (1982)/Blade Runner (1982) [Theatrical].mkv",
			wantTitle:   "Blade Runner",
			wantYear:    1982,
			wantEdition: "Theatrical",
		},
		{
			relPath:     "The Matrix (1999) {edition-Anniversary Edition}/The Matrix (1999) 2160p.mkv",
			wantTitle:   "The Matrix",
			wantYear:    1999,
			wantEdition: "Anniversary Edition",
		},
		{
			relPath:     "Final Destination (2000)/Final Destination (2000) 1080p.mkv",
			wantTitle:   "Final Destination",
			wantYear:    2000,
			wantEdition: "",
		},
		{
			relPath:     "Inception (2010)/Inception (2010) 2160p Remux.mkv",
			wantTitle:   "Inception",
			wantYear:    2010,
			wantEdition: "",
		},
	}

	for _, tc := range cases {
		got := ParseMediaPath(root, filepath.Join(root, tc.relPath), "movies")
		if got.Title != tc.wantTitle {
			t.Errorf("%s: Title = %q, want %q", tc.relPath, got.Title, tc.wantTitle)
		}
		gotYear := 0
		if got.Year != nil {
			gotYear = *got.Year
		}
		if gotYear != tc.wantYear {
			t.Errorf("%s: Year = %d, want %d", tc.relPath, gotYear, tc.wantYear)
		}
		if got.Edition != tc.wantEdition {
			t.Errorf("%s: Edition = %q, want %q", tc.relPath, got.Edition, tc.wantEdition)
		}
	}

	// Two editions of the same movie must compute the same version_group_key.
	p1 := ParseMediaPath(root, filepath.Join(root, "Blade Runner (1982)/Blade Runner (1982) {edition-Final Cut} 2160p.mkv"), "movies")
	p2 := ParseMediaPath(root, filepath.Join(root, "Blade Runner (1982)/Blade Runner (1982) [Director's Cut] [1080p].mkv"), "movies")
	k1 := store.ComputeVersionGroupKey(store.MediaItem{Kind: p1.Kind, Title: p1.Title, Year: p1.Year, TMDBID: "78"})
	k2 := store.ComputeVersionGroupKey(store.MediaItem{Kind: p2.Kind, Title: p2.Title, Year: p2.Year, TMDBID: "78"})
	if k1 == "" || k1 != k2 {
		t.Fatalf("expected matching version_group_key for editions, got %q vs %q", k1, k2)
	}
	// Without a TMDB/IMDb ID, a shared title and year is not enough to group movies.
	if k := store.ComputeVersionGroupKey(store.MediaItem{Kind: p1.Kind, Title: p1.Title, Year: p1.Year}); k != "" {
		t.Fatalf("expected no version_group_key for an unidentified movie, got %q", k)
	}
}

func TestEditionLockingPersistsAcrossScanAndRefresh(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	root := t.TempDir()
	movieDir := filepath.Join(root, "Blade Runner (1982)")
	if err := os.MkdirAll(movieDir, 0o755); err != nil {
		t.Fatal(err)
	}
	filePath := filepath.Join(movieDir, "Blade Runner (1982) {edition-Final Cut} 2160p.mkv")
	if err := os.WriteFile(filePath, []byte("video-payload"), 0o644); err != nil {
		t.Fatal(err)
	}

	svc := NewService(db, fixedDurationProber{durationMS: 7000000}, nil)
	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}

	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 1 {
		t.Fatalf("expected 1 item, got %d, err=%v", len(items), err)
	}
	if items[0].Edition != "Final Cut" {
		t.Fatalf("initial edition = %q, want Final Cut", items[0].Edition)
	}

	// Admin edits and locks edition.
	customEdition := "Workprint"
	updated, err := svc.UpdateItemMetadata(ctx, items[0].ID, MetadataEdit{Edition: &customEdition})
	if err != nil {
		t.Fatalf("UpdateItemMetadata: %v", err)
	}
	if updated.Edition != "Workprint" {
		t.Fatalf("updated edition = %q, want Workprint", updated.Edition)
	}
	if !slices.Contains(updated.LockedFields, FieldEdition) {
		t.Fatalf("expected edition in LockedFields, got %v", updated.LockedFields)
	}

	// Force re-scan must keep locked edition.
	if _, err := svc.ScanSync(ctx, lib.ID, true); err != nil {
		t.Fatal(err)
	}
	afterScan, err := svc.GetItem(ctx, items[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if afterScan.Edition != "Workprint" {
		t.Fatalf("after force scan edition = %q, want Workprint", afterScan.Edition)
	}

	// RefreshItem must also keep locked edition.
	afterRefresh, err := svc.RefreshItem(ctx, items[0].ID, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if afterRefresh.Edition != "Workprint" {
		t.Fatalf("after refresh edition = %q, want Workprint", afterRefresh.Edition)
	}

	// Unlocking edition lets refresh re-parse from filename.
	emptyLocks := []string{}
	if _, err := svc.UpdateItemMetadata(ctx, items[0].ID, MetadataEdit{LockedFields: &emptyLocks}); err != nil {
		t.Fatal(err)
	}
	afterUnlockRefresh, err := svc.RefreshItem(ctx, items[0].ID, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if afterUnlockRefresh.Edition != "Final Cut" {
		t.Fatalf("after unlock refresh edition = %q, want Final Cut", afterUnlockRefresh.Edition)
	}
}
