package store

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
)

func TestCollectionsConfigDefaultsAndPersistence(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	cfg, err := s.GetCollectionsConfig(ctx)
	if err != nil {
		t.Fatalf("GetCollectionsConfig: %v", err)
	}
	if cfg.Enabled || !cfg.AutoTMDBCollections {
		t.Fatalf("unexpected default config: %+v", cfg)
	}
	if s.IsCollectionsEnabled(ctx) {
		t.Fatal("expected IsCollectionsEnabled=false by default")
	}

	want := CollectionsConfig{Enabled: true, AutoTMDBCollections: false}
	if err := s.SaveCollectionsConfig(ctx, want); err != nil {
		t.Fatalf("SaveCollectionsConfig: %v", err)
	}
	got, err := s.GetCollectionsConfig(ctx)
	if err != nil {
		t.Fatalf("GetCollectionsConfig after save: %v", err)
	}
	if got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if !s.IsCollectionsEnabled(ctx) {
		t.Fatal("expected IsCollectionsEnabled=true after save")
	}
}

func TestCollectionsCRUDAndACL(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	libA := Library{ID: "lib-a", Name: "Movies A", Kind: "movies", RootPath: "/media/a"}
	if err := s.CreateLibrary(ctx, libA); err != nil {
		t.Fatalf("CreateLibrary A: %v", err)
	}
	libB := Library{ID: "lib-b", Name: "Movies B", Kind: "movies", RootPath: "/media/b"}
	if err := s.CreateLibrary(ctx, libB); err != nil {
		t.Fatalf("CreateLibrary B: %v", err)
	}

	y2001, y2002, y2003 := 2001, 2002, 2003
	items := []MediaItem{
		{ID: "m1", LibraryID: libA.ID, Kind: "movie", Title: "Fellowship", SortTitle: "Fellowship", Year: &y2001, FilePath: "/media/a/1.mkv", PosterPath: "/art/m1.jpg"},
		{ID: "m2", LibraryID: libA.ID, Kind: "movie", Title: "Two Towers", SortTitle: "Two Towers", Year: &y2002, FilePath: "/media/a/2.mkv"},
		{ID: "m3", LibraryID: libB.ID, Kind: "movie", Title: "Return of the King", SortTitle: "Return of the King", Year: &y2003, FilePath: "/media/b/3.mkv"},
	}
	if err := s.UpsertMediaItemsBatch(ctx, items); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	// TMDB upsert deduplicates by tmdb_collection_id and fills empty artwork without clobbering name.
	tmdbCol, err := s.UpsertTMDBCollection(ctx, 119, "The Lord of the Rings Collection", "", "/art/lotr-bg.jpg")
	if err != nil {
		t.Fatalf("UpsertTMDBCollection 1: %v", err)
	}
	if tmdbCol.SortName != "Lord of the Rings Collection" || tmdbCol.Source != "tmdb" {
		t.Fatalf("unexpected tmdbCol: %+v", tmdbCol)
	}
	tmdbCol2, err := s.UpsertTMDBCollection(ctx, 119, "Ignored Rename", "/art/lotr-poster.jpg", "/art/ignored-bg.jpg")
	if err != nil {
		t.Fatalf("UpsertTMDBCollection 2: %v", err)
	}
	if tmdbCol2.ID != tmdbCol.ID || tmdbCol2.Name != "The Lord of the Rings Collection" || tmdbCol2.PosterPath != "/art/lotr-poster.jpg" || tmdbCol2.BackdropPath != "/art/lotr-bg.jpg" {
		t.Fatalf("unexpected second upsert result: %+v", tmdbCol2)
	}

	// Verify ListReferencedArtworkPaths preserves collection artwork.
	refFiles, _, err := s.ListReferencedArtworkPaths(ctx)
	if err != nil {
		t.Fatalf("ListReferencedArtworkPaths: %v", err)
	}
	if _, ok := refFiles["/art/lotr-poster.jpg"]; !ok {
		t.Fatalf("expected collection poster in referenced artwork paths: %v", refFiles)
	}
	if _, ok := refFiles["/art/lotr-bg.jpg"]; !ok {
		t.Fatalf("expected collection backdrop in referenced artwork paths: %v", refFiles)
	}

	if err := s.AddItemsToCollection(ctx, tmdbCol.ID, []string{"m1", "m2", "m3"}); err != nil {
		t.Fatalf("AddItemsToCollection: %v", err)
	}

	// Manual collection containing only libB item.
	secretCol, err := s.CreateCollection(ctx, Collection{Name: "Secret Lib B", Source: "manual", CreatedBy: "admin"})
	if err != nil {
		t.Fatalf("CreateCollection: %v", err)
	}
	if err := s.AddItemsToCollection(ctx, secretCol.ID, []string{"m3"}); err != nil {
		t.Fatalf("AddItemsToCollection secret: %v", err)
	}

	// Unrestricted list sees both collections with full counts.
	allCols, total, err := s.ListCollections(ctx, "", nil, false, 50, 0)
	if err != nil || total != 2 || len(allCols) != 2 {
		t.Fatalf("ListCollections unrestricted: total=%d len=%d err=%v", total, len(allCols), err)
	}

	// Restricted user with only libA sees only tmdbCol with ItemCount=2.
	aclCols, aclTotal, err := s.ListCollections(ctx, "", []string{libA.ID}, true, 50, 0)
	if err != nil || aclTotal != 1 || len(aclCols) != 1 {
		t.Fatalf("ListCollections ACL: total=%d len=%d err=%v", aclTotal, len(aclCols), err)
	}
	if aclCols[0].ID != tmdbCol.ID || aclCols[0].ItemCount != 2 {
		t.Fatalf("unexpected ACL collection: %+v", aclCols[0])
	}

	// Restricted user's ListCollectionItems excludes m3.
	aclItems, err := s.ListCollectionItems(ctx, tmdbCol.ID, []string{libA.ID}, true)
	if err != nil || len(aclItems) != 2 {
		t.Fatalf("ListCollectionItems ACL: len=%d err=%v", len(aclItems), err)
	}

	// Reorder items and verify order.
	if err := s.ReorderCollectionItems(ctx, tmdbCol.ID, []string{"m2", "m1"}); err != nil {
		t.Fatalf("ReorderCollectionItems: %v", err)
	}
	ordered, err := s.ListCollectionItems(ctx, tmdbCol.ID, nil, false)
	if err != nil || len(ordered) != 3 {
		t.Fatalf("ListCollectionItems ordered: len=%d err=%v", len(ordered), err)
	}
	if ordered[0].ID != "m2" || ordered[1].ID != "m1" || ordered[2].ID != "m3" {
		t.Fatalf("unexpected order: %s, %s, %s", ordered[0].ID, ordered[1].ID, ordered[2].ID)
	}

	// ListCollectionsForItem respects ACL counts.
	forM1, err := s.ListCollectionsForItem(ctx, "m1", []string{libA.ID}, true)
	if err != nil || len(forM1) != 1 || forM1[0].ItemCount != 2 {
		t.Fatalf("ListCollectionsForItem ACL: %+v err=%v", forM1, err)
	}

	// Update, remove item, delete.
	newName := "Middle-earth Saga"
	updated, err := s.UpdateCollection(ctx, tmdbCol.ID, &newName, nil, nil)
	if err != nil || updated.Name != newName {
		t.Fatalf("UpdateCollection: %+v err=%v", updated, err)
	}
	if err := s.RemoveItemFromCollection(ctx, tmdbCol.ID, "m2"); err != nil {
		t.Fatalf("RemoveItemFromCollection: %v", err)
	}
	afterRemove, _ := s.ListCollectionItems(ctx, tmdbCol.ID, nil, false)
	if len(afterRemove) != 2 {
		t.Fatalf("expected 2 items after remove, got %d", len(afterRemove))
	}
	if err := s.DeleteCollection(ctx, secretCol.ID); err != nil {
		t.Fatalf("DeleteCollection: %v", err)
	}
	if _, err := s.GetCollection(ctx, secretCol.ID); err != ErrNotFound {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}

func TestTMDBCollectionsNeedTwoTitles(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	lib := Library{ID: "lib", Name: "Movies", Kind: "movies", RootPath: "/media"}
	if err := s.CreateLibrary(ctx, lib); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	// Two versions of one film, plus its sequel and an unrelated film.
	items := []MediaItem{
		{ID: "br-4k", LibraryID: lib.ID, Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner", FilePath: "/media/br-4k.mkv", VersionGroupKey: "movie:tmdb:78"},
		{ID: "br-hd", LibraryID: lib.ID, Kind: "movie", Title: "Blade Runner", SortTitle: "Blade Runner", FilePath: "/media/br-hd.mkv", VersionGroupKey: "movie:tmdb:78"},
		{ID: "br2049", LibraryID: lib.ID, Kind: "movie", Title: "Blade Runner 2049", SortTitle: "Blade Runner 2049", FilePath: "/media/br2049.mkv", VersionGroupKey: "movie:tmdb:335984"},
		{ID: "solo", LibraryID: lib.ID, Kind: "movie", Title: "Solo", SortTitle: "Solo", FilePath: "/media/solo.mkv"},
	}
	if err := s.UpsertMediaItemsBatch(ctx, items); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	tmdbCol, err := s.UpsertTMDBCollection(ctx, 422837, "Blade Runner Collection", "", "")
	if err != nil {
		t.Fatalf("UpsertTMDBCollection: %v", err)
	}
	manual, err := s.CreateCollection(ctx, Collection{Name: "Favourite", Source: "manual", CreatedBy: "admin"})
	if err != nil {
		t.Fatalf("CreateCollection: %v", err)
	}
	if err := s.AddItemsToCollection(ctx, manual.ID, []string{"solo"}); err != nil {
		t.Fatal(err)
	}

	listIDs := func() []string {
		t.Helper()
		cols, total, err := s.ListCollections(ctx, "", nil, false, 50, 0)
		if err != nil || total != len(cols) {
			t.Fatalf("ListCollections: total=%d len=%d err=%v", total, len(cols), err)
		}
		ids := make([]string, 0, len(cols))
		for _, c := range cols {
			ids = append(ids, c.ID)
		}
		return ids
	}
	forItem := func(id string) int {
		t.Helper()
		cols, err := s.ListCollectionsForItem(ctx, id, nil, false)
		if err != nil {
			t.Fatalf("ListCollectionsForItem: %v", err)
		}
		return len(cols)
	}

	// Two files of one film are still one title: the TMDB collection stays hidden, while a
	// one-film manual collection shows.
	if err := s.AddItemsToCollection(ctx, tmdbCol.ID, []string{"br-4k", "br-hd"}); err != nil {
		t.Fatal(err)
	}
	if ids := listIDs(); len(ids) != 1 || ids[0] != manual.ID {
		t.Fatalf("expected only the manual collection, got %v", ids)
	}
	if n := forItem("br-4k"); n != 0 {
		t.Fatalf("expected no collections on a lone film, got %d", n)
	}
	if n := forItem("solo"); n != 1 {
		t.Fatalf("expected the manual collection on solo, got %d", n)
	}

	// The sequel makes it a collection.
	if err := s.AddItemsToCollection(ctx, tmdbCol.ID, []string{"br2049"}); err != nil {
		t.Fatal(err)
	}
	if ids := listIDs(); len(ids) != 2 {
		t.Fatalf("expected both collections, got %v", ids)
	}
	if n := forItem("br-4k"); n != 1 {
		t.Fatalf("expected the TMDB collection on br-4k, got %d", n)
	}

	// Losing the sequel hides it again.
	if err := s.RemoveItemFromCollection(ctx, tmdbCol.ID, "br2049"); err != nil {
		t.Fatal(err)
	}
	if ids := listIDs(); len(ids) != 1 || ids[0] != manual.ID {
		t.Fatalf("expected only the manual collection after removal, got %v", ids)
	}
}

func TestTMDBCollectionItemsSortByReleaseDate(t *testing.T) {
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer s.Close()

	lib := Library{ID: "lib", Name: "Movies", Kind: "movies", RootPath: "/media"}
	if err := s.CreateLibrary(ctx, lib); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	y1995, y1999, y2010, y2019 := 1995, 1999, 2010, 2019
	items := []MediaItem{
		{ID: "ts3", LibraryID: lib.ID, Kind: "movie", Title: "Toy Story 3", SortTitle: "Toy Story 3", Year: &y2010, ReleaseDate: "2010-06-16", FilePath: "/media/ts3.mkv", PosterPath: "/art/ts3.jpg"},
		{ID: "ts4", LibraryID: lib.ID, Kind: "movie", Title: "Toy Story 4", SortTitle: "Toy Story 4", Year: &y2019, FilePath: "/media/ts4.mkv", PosterPath: "/art/ts4.jpg"},
		{ID: "ts1", LibraryID: lib.ID, Kind: "movie", Title: "Toy Story", SortTitle: "Toy Story", Year: &y1995, ReleaseDate: "1995-11-22", FilePath: "/media/ts1.mkv", PosterPath: "/art/ts1.jpg"},
		{ID: "ts2", LibraryID: lib.ID, Kind: "movie", Title: "Toy Story 2", SortTitle: "Toy Story 2", Year: &y1999, ReleaseDate: "1999-11-24", FilePath: "/media/ts2.mkv", PosterPath: "/art/ts2.jpg"},
		{ID: "undated", LibraryID: lib.ID, Kind: "movie", Title: "Toy Story Short", SortTitle: "Toy Story Short", FilePath: "/media/short.mkv"},
	}
	if err := s.UpsertMediaItemsBatch(ctx, items); err != nil {
		t.Fatalf("UpsertMediaItemsBatch: %v", err)
	}

	col, err := s.UpsertTMDBCollection(ctx, 10194, "Toy Story Collection", "", "")
	if err != nil {
		t.Fatalf("UpsertTMDBCollection: %v", err)
	}
	// Scan order: the sequels arrive before the original.
	for _, id := range []string{"ts3", "undated", "ts4", "ts1", "ts2"} {
		if err := s.AddItemsToCollection(ctx, col.ID, []string{id}); err != nil {
			t.Fatal(err)
		}
	}
	manual, err := s.CreateCollection(ctx, Collection{Name: "Picks", Source: "manual", CreatedBy: "admin"})
	if err != nil {
		t.Fatalf("CreateCollection: %v", err)
	}
	if err := s.AddItemsToCollection(ctx, manual.ID, []string{"ts3", "ts1"}); err != nil {
		t.Fatal(err)
	}

	order := func(id string) string {
		t.Helper()
		got, err := s.ListCollectionItems(ctx, id, nil, false)
		if err != nil {
			t.Fatalf("ListCollectionItems: %v", err)
		}
		ids := make([]string, 0, len(got))
		for _, it := range got {
			ids = append(ids, it.ID)
		}
		return strings.Join(ids, ",")
	}
	fallbackPoster := func(id string) string {
		t.Helper()
		cols, _, err := s.ListCollections(ctx, "", nil, false, 50, 0)
		if err != nil {
			t.Fatalf("ListCollections: %v", err)
		}
		for _, c := range cols {
			if c.ID == id {
				return c.FallbackPosterItemID
			}
		}
		t.Fatalf("collection %s not listed", id)
		return ""
	}

	// Release date first, a year-only title by its year, an undated one last.
	if got, want := order(col.ID), "ts1,ts2,ts3,ts4,undated"; got != want {
		t.Fatalf("TMDB order = %s, want %s", got, want)
	}
	if got := fallbackPoster(col.ID); got != "ts1" {
		t.Fatalf("TMDB fallback poster = %s, want ts1", got)
	}
	// Manual collections keep the order items were added in.
	if got, want := order(manual.ID), "ts3,ts1"; got != want {
		t.Fatalf("manual order = %s, want %s", got, want)
	}

	// An admin reorder wins over release dates; unlisted titles follow in their shown order.
	if err := s.ReorderCollectionItems(ctx, col.ID, []string{"ts4", "ts2"}); err != nil {
		t.Fatalf("ReorderCollectionItems: %v", err)
	}
	if got, want := order(col.ID), "ts4,ts2,ts1,ts3,undated"; got != want {
		t.Fatalf("reordered TMDB order = %s, want %s", got, want)
	}
	// A title joining later goes to the end of the admin's order.
	y2022 := 2022
	if err := s.UpsertMediaItemsBatch(ctx, []MediaItem{{ID: "ly", LibraryID: lib.ID, Kind: "movie", Title: "Lightyear", SortTitle: "Lightyear", Year: &y2022, ReleaseDate: "2022-06-17", FilePath: "/media/ly.mkv"}}); err != nil {
		t.Fatal(err)
	}
	if err := s.AddItemsToCollection(ctx, col.ID, []string{"ly"}); err != nil {
		t.Fatal(err)
	}
	if got, want := order(col.ID), "ts4,ts2,ts1,ts3,undated,ly"; got != want {
		t.Fatalf("TMDB order after add = %s, want %s", got, want)
	}
}
