package library

import (
	"context"
	"path/filepath"
	"sync"
	"testing"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type collectionFinderStub struct {
	mu    sync.Mutex
	calls map[string]int
	cols  map[string]*metadata.TMDBCollection
}

func (f *collectionFinderStub) EnrichMovie(context.Context, string, string, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (f *collectionFinderStub) EnrichEpisode(context.Context, string, string, int, int, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (f *collectionFinderStub) MovieCollection(_ context.Context, tmdbID string) (*metadata.TMDBCollection, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls[tmdbID]++
	return f.cols[tmdbID], nil
}

func TestBackfillTMDBCollectionsForIndexedMovies(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()
	if err := db.CreateLibrary(ctx, store.Library{ID: "lib", Name: "Movies", Kind: "movies", RootPath: "/m"}); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	for _, it := range []store.MediaItem{
		{ID: "alien-4k", LibraryID: "lib", Kind: "movie", Title: "Alien", SortTitle: "Alien", TMDBID: "348", FilePath: "/m/alien-4k.mkv"},
		{ID: "alien-hd", LibraryID: "lib", Kind: "movie", Title: "Alien", SortTitle: "Alien", TMDBID: "348", FilePath: "/m/alien-hd.mkv"},
		{ID: "solo", LibraryID: "lib", Kind: "movie", Title: "Solo Film", SortTitle: "Solo Film", TMDBID: "999", FilePath: "/m/solo.mkv"},
		{ID: "unmatched", LibraryID: "lib", Kind: "movie", Title: "Home Video", SortTitle: "Home Video", FilePath: "/m/home.mkv"},
	} {
		if err := db.UpsertMediaItem(ctx, it); err != nil {
			t.Fatalf("UpsertMediaItem: %v", err)
		}
	}
	stub := &collectionFinderStub{calls: map[string]int{}, cols: map[string]*metadata.TMDBCollection{
		"348": {ID: 8091, Name: "Alien Collection"},
	}}
	svc := NewService(db, nil, nil)
	svc.SetEnricher(stub)

	// Disabled: nothing happens.
	if n, err := svc.BackfillTMDBCollections(ctx); err != nil || n != 0 || len(stub.calls) != 0 {
		t.Fatalf("disabled backfill: n=%d err=%v calls=%v", n, err, stub.calls)
	}

	if err := db.SaveCollectionsConfig(ctx, store.CollectionsConfig{Enabled: true, AutoTMDBCollections: true}); err != nil {
		t.Fatalf("SaveCollectionsConfig: %v", err)
	}
	n, err := svc.BackfillTMDBCollections(ctx)
	if err != nil || n != 2 {
		t.Fatalf("backfill: n=%d err=%v", n, err)
	}
	if stub.calls["348"] != 1 || stub.calls["999"] != 1 || len(stub.calls) != 2 {
		t.Fatalf("expected one lookup per distinct TMDB ID, got %v", stub.calls)
	}
	cols, _, err := db.ListCollections(ctx, "", nil, false, 50, 0)
	if err != nil {
		t.Fatalf("ListCollections: %v", err)
	}
	if len(cols) != 1 || cols[0].Name != "Alien Collection" {
		t.Fatalf("expected the Alien collection, got %+v", cols)
	}

	// A second run skips movies already in a TMDB collection.
	if _, err := svc.BackfillTMDBCollections(ctx); err != nil {
		t.Fatalf("second backfill: %v", err)
	}
	if stub.calls["348"] != 1 {
		t.Fatalf("movies already in a collection should not be looked up again, got %v", stub.calls)
	}
}
