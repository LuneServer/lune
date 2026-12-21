package library

import (
	"context"
	"errors"
	"fmt"
	"image"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type stubBackdropEnricher struct {
	mu              sync.Mutex
	ensureFn        func(ctx context.Context, localPath string) (string, error)
	enrichMovieFn   func(ctx context.Context, itemID, title string, year *int) (metadata.EnrichedInfo, error)
	enrichEpisodeFn func(ctx context.Context, itemID, seriesTitle string, season, episode int, year *int) (metadata.EnrichedInfo, error)
}

func (s *stubBackdropEnricher) EnrichMovie(ctx context.Context, itemID, title string, year *int) (metadata.EnrichedInfo, error) {
	if s.enrichMovieFn != nil {
		return s.enrichMovieFn(ctx, itemID, title, year)
	}
	return metadata.EnrichedInfo{Title: title}, nil
}

func (s *stubBackdropEnricher) EnrichEpisode(ctx context.Context, itemID, seriesTitle string, season, episode int, year *int) (metadata.EnrichedInfo, error) {
	if s.enrichEpisodeFn != nil {
		return s.enrichEpisodeFn(ctx, itemID, seriesTitle, season, episode, year)
	}
	return metadata.EnrichedInfo{}, nil
}

func (s *stubBackdropEnricher) EnsureArtwork(ctx context.Context, localPath string) (string, error) {
	s.mu.Lock()
	fn := s.ensureFn
	s.mu.Unlock()
	if fn != nil {
		return fn(ctx, localPath)
	}
	if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(localPath, []byte("original-backdrop-bytes"), 0o644); err != nil {
		return "", err
	}
	return localPath, nil
}

func TestResolveArtworkSizedUsesCachedOriginalWithoutW1280(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	svc := NewService(nil, nil, nil)
	svc.SetArtworkDir(artDir)

	// Only tmdb/original exists on disk (as after a scan or refresh);
	// tmdb/w1280 does NOT exist and no enricher is needed.
	w1280Path := filepath.Join(artDir, "tmdb", "w1280", "hi", "HiResScan.jpg")
	origPath := filepath.Join(artDir, "tmdb", "original", "hi", "HiResScan.jpg")
	if err := os.MkdirAll(filepath.Dir(origPath), 0o755); err != nil {
		t.Fatal(err)
	}
	writeTestImage(t, origPath, image.NewRGBA(image.Rect(0, 0, 3840, 2160)))

	// First high-res view (w=2560) serves sharp 2560x1440 thumb immediately with fallback=false.
	got2560, fb, err := svc.ResolveArtworkSized(ctx, w1280Path, 2560)
	if err != nil || fb || got2560 == w1280Path {
		t.Fatalf("first w=2560 = (%q, fb=%v, err=%v), want sharp cached thumb with fallback=false", got2560, fb, err)
	}
	f, err := os.Open(got2560)
	if err != nil {
		t.Fatal(err)
	}
	cfg, _, err := image.DecodeConfig(f)
	_ = f.Close()
	if err != nil || cfg.Width != 2560 || cfg.Height != 1440 {
		t.Fatalf("w=2560 dims = %dx%d err=%v, want 2560x1440", cfg.Width, cfg.Height, err)
	}

	// Smaller bucket (w=1280) also downsamples locally from cached original with zero network fetch.
	got1280, fb1280, err := svc.ResolveArtworkSized(ctx, w1280Path, 1280)
	if err != nil || fb1280 || got1280 == w1280Path {
		t.Fatalf("w=1280 = (%q, fb=%v, err=%v), want local thumb from original", got1280, fb1280, err)
	}
}

func TestScanAlwaysDownloadsSeriesHeroOnlyNotEpisodeStills(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	mediaRoot := filepath.Join(dataDir, "shows")
	showDir := filepath.Join(mediaRoot, "Andor", "Season 01")
	if err := os.MkdirAll(showDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Andor S01E01.mkv", "Andor S01E02.mkv"} {
		if err := os.WriteFile(filepath.Join(showDir, name), []byte("fake-mkv"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	svc := NewService(db, noopProber{}, nil)
	svc.SetArtworkDir(artDir)

	var ensured []string
	var mu sync.Mutex
	enricher := &stubBackdropEnricher{
		enrichEpisodeFn: func(_ context.Context, _, seriesTitle string, season, episode int, _ *int) (metadata.EnrichedInfo, error) {
			return metadata.EnrichedInfo{
				Title:        fmt.Sprintf("Ep %d", episode),
				SeriesTitle:  seriesTitle,
				BackdropPath: filepath.Join(artDir, "tmdb", "w1280", fmt.Sprintf("e%d", episode), fmt.Sprintf("E%dStill.jpg", episode)),
			}, nil
		},
		ensureFn: func(_ context.Context, localPath string) (string, error) {
			mu.Lock()
			ensured = append(ensured, localPath)
			mu.Unlock()
			if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
				return "", err
			}
			if err := os.WriteFile(localPath, []byte("orig"), 0o644); err != nil {
				return "", err
			}
			return localPath, nil
		},
	}
	svc.SetEnricher(enricher)

	lib, err := svc.CreateLibrary(ctx, "Shows", "shows", mediaRoot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatalf("ScanSync: %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(ensured) != 1 || !strings.HasSuffix(ensured[0], filepath.Join("tmdb", "original", "e1", "E1Still.jpg")) {
		t.Fatalf("expected only series hero backdrop (S01E01) downloaded at original, got %v", ensured)
	}
	nonHeroOrig := filepath.Join(artDir, "tmdb", "original", "e2", "E2Still.jpg")
	if _, err := os.Stat(nonHeroOrig); !os.IsNotExist(err) {
		t.Fatalf("expected non-hero episode still original not downloaded, stat err=%v", err)
	}
}

func TestScanMovieAndCollectionUseCachedOriginalBackdrops(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	mediaRoot := filepath.Join(dataDir, "movies")
	if err := os.MkdirAll(mediaRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mediaRoot, "Dune (2021).mkv"), []byte("fake-mkv"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mediaRoot, "Dune Part Two (2024).mkv"), []byte("fake-mkv"), 0o644); err != nil {
		t.Fatal(err)
	}

	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.SaveCollectionsConfig(ctx, store.CollectionsConfig{Enabled: true, AutoTMDBCollections: true}); err != nil {
		t.Fatal(err)
	}

	svc := NewService(db, noopProber{}, nil)
	svc.SetArtworkDir(artDir)

	movieW1280 := filepath.Join(artDir, "tmdb", "w1280", "du", "DuneBG.jpg")
	movieOrig := filepath.Join(artDir, "tmdb", "original", "du", "DuneBG.jpg")
	colW1280 := filepath.Join(artDir, "tmdb", "w1280", "co", "ColBG.jpg")
	colOrig := filepath.Join(artDir, "tmdb", "original", "co", "ColBG.jpg")

	svc.SetEnricher(&stubBackdropEnricher{
		enrichMovieFn: func(_ context.Context, _, title string, _ *int) (metadata.EnrichedInfo, error) {
			for _, p := range []string{movieOrig, colOrig} {
				if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
					return metadata.EnrichedInfo{}, err
				}
				writeTestImage(t, p, image.NewRGBA(image.Rect(0, 0, 3840, 2160)))
			}
			tmdbID := "438631"
			if strings.Contains(title, "Two") {
				tmdbID = "693134"
			}
			return metadata.EnrichedInfo{
				Title:        title,
				TMDBID:       tmdbID,
				BackdropPath: movieW1280,
				Collection: &metadata.TMDBCollection{
					ID:           77,
					Name:         "Dune Collection",
					BackdropPath: colW1280,
				},
			}, nil
		},
	})

	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", mediaRoot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatalf("ScanSync: %v", err)
	}

	// Both the movie and its synced collection serve sharp 2560px thumbnails on first view
	// straight from their cached originals with fallback=false.
	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 2 {
		t.Fatalf("ListMediaItems = (%d, %v), want 2", len(items), err)
	}
	if items[0].BackdropPath != movieW1280 {
		t.Fatalf("movie BackdropPath = %q, want %q", items[0].BackdropPath, movieW1280)
	}
	gotMovie, fbMovie, err := svc.ResolveArtworkSized(ctx, items[0].BackdropPath, 2560)
	if err != nil || fbMovie || gotMovie == movieW1280 {
		t.Fatalf("movie ResolveArtworkSized(2560) = (%q, fb=%v, err=%v), want sharp cached thumb", gotMovie, fbMovie, err)
	}

	cols, _, err := db.ListCollections(ctx, "", nil, false, 10, 0)
	if err != nil || len(cols) != 1 {
		t.Fatalf("ListCollections = (%d, %v), want 1", len(cols), err)
	}
	if cols[0].BackdropPath != colW1280 {
		t.Fatalf("collection BackdropPath = %q, want %q", cols[0].BackdropPath, colW1280)
	}
	gotCol, fbCol, err := svc.ResolveArtworkSized(ctx, cols[0].BackdropPath, 2560)
	if err != nil || fbCol || gotCol == colW1280 {
		t.Fatalf("collection ResolveArtworkSized(2560) = (%q, fb=%v, err=%v), want sharp cached thumb", gotCol, fbCol, err)
	}
}

func TestScopedSeriesHeroBackdropDownloadOnScanAndRefresh(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	mediaRoot := filepath.Join(dataDir, "shows")

	// Start with Severance on disk and pre-indexed without an original backdrop on disk
	// (simulating a pre-existing library title or one scanned when TMDB was unavailable).
	sevDir := filepath.Join(mediaRoot, "Severance", "Season 01")
	if err := os.MkdirAll(sevDir, 0o755); err != nil {
		t.Fatal(err)
	}
	sevPath := filepath.Join(sevDir, "Severance S01E01.mkv")
	if err := os.WriteFile(sevPath, []byte("sev-ep1"), 0o644); err != nil {
		t.Fatal(err)
	}

	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	svc := NewService(db, noopProber{}, nil)
	svc.SetArtworkDir(artDir)

	var ensured []string
	var mu sync.Mutex
	var failEnsure bool
	takeEnsured := func() []string {
		mu.Lock()
		defer mu.Unlock()
		out := append([]string(nil), ensured...)
		ensured = nil
		return out
	}

	enricher := &stubBackdropEnricher{
		enrichEpisodeFn: func(_ context.Context, _, seriesTitle string, season, episode int, _ *int) (metadata.EnrichedInfo, error) {
			prefix := strings.ToLower(seriesTitle[:2])
			return metadata.EnrichedInfo{
				Title:        fmt.Sprintf("%s Ep %d", seriesTitle, episode),
				SeriesTitle:  seriesTitle,
				BackdropPath: filepath.Join(artDir, "tmdb", "w1280", prefix, fmt.Sprintf("%sS%02dE%02d.jpg", seriesTitle, season, episode)),
			}, nil
		},
		ensureFn: func(_ context.Context, localPath string) (string, error) {
			mu.Lock()
			shouldFail := failEnsure
			if !shouldFail {
				ensured = append(ensured, localPath)
			}
			mu.Unlock()
			if shouldFail {
				return "", errors.New("temporary tmdb failure")
			}
			if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
				return "", err
			}
			if err := os.WriteFile(localPath, []byte("orig"), 0o644); err != nil {
				return "", err
			}
			return localPath, nil
		},
	}

	lib, err := svc.CreateLibrary(ctx, "Shows", "shows", mediaRoot)
	if err != nil {
		t.Fatal(err)
	}
	// Initial scan indexes Severance at the current metadata version while original backdrop
	// fetch fails transiently, leaving Severance indexed without an original backdrop on disk.
	mu.Lock()
	failEnsure = true
	mu.Unlock()
	svc.SetEnricher(enricher)
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatalf("initial ScanSync: %v", err)
	}
	sevHeroOrig := filepath.Join(artDir, "tmdb", "original", "se", "SeveranceS01E01.jpg")
	if _, err := os.Stat(sevHeroOrig); !os.IsNotExist(err) {
		t.Fatalf("expected Severance original backdrop absent after initial transient failure, stat err=%v", err)
	}

	// Now TMDB recovers; add Andor episodes and run an incremental scan.
	// Severance is untouched, so only Andor's hero backdrop should be downloaded.
	mu.Lock()
	failEnsure = false
	mu.Unlock()
	andorDir := filepath.Join(mediaRoot, "Andor", "Season 01")
	if err := os.MkdirAll(andorDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Andor S01E01.mkv", "Andor S01E02.mkv"} {
		if err := os.WriteFile(filepath.Join(andorDir, name), []byte("andor-ep"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatalf("incremental ScanSync: %v", err)
	}
	gotScan := takeEnsured()
	andorHeroOrig := filepath.Join(artDir, "tmdb", "original", "an", "AndorS01E01.jpg")
	if len(gotScan) != 1 || gotScan[0] != andorHeroOrig {
		t.Fatalf("incremental scan downloaded %v, want only touched series hero [%s]", gotScan, andorHeroOrig)
	}

	// Refreshing a single episode of Andor downloads only Andor's hero, not untouched Severance.
	if err := os.Remove(andorHeroOrig); err != nil {
		t.Fatal(err)
	}
	eps, err := db.ListSeriesEpisodes(ctx, lib.ID, "Andor", "", nil, false)
	if err != nil || len(eps) != 2 {
		t.Fatalf("ListSeriesEpisodes(Andor) = (%d, %v), want 2", len(eps), err)
	}
	if _, err := svc.RefreshItem(ctx, eps[1].Item.ID, "", nil); err != nil {
		t.Fatalf("RefreshItem: %v", err)
	}
	gotItem := takeEnsured()
	if len(gotItem) != 1 || gotItem[0] != andorHeroOrig {
		t.Fatalf("RefreshItem downloaded %v, want only [%s]", gotItem, andorHeroOrig)
	}

	// Refreshing the Andor series downloads Andor's hero once, never untouched Severance.
	if err := os.Remove(andorHeroOrig); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.RefreshSeries(ctx, lib.ID, "Andor", "", nil); err != nil {
		t.Fatalf("RefreshSeries: %v", err)
	}
	gotSeries := takeEnsured()
	if len(gotSeries) != 1 || gotSeries[0] != andorHeroOrig {
		t.Fatalf("RefreshSeries downloaded %v, want only [%s]", gotSeries, andorHeroOrig)
	}

	// Untouched Severance must still not have an original backdrop on disk.
	if _, err := os.Stat(sevHeroOrig); !os.IsNotExist(err) {
		t.Fatalf("expected untouched Severance original backdrop to remain absent, stat err=%v", err)
	}
}

func TestScanAndRefreshGracefulWithoutTMDBOrOnFailure(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	mediaRoot := filepath.Join(dataDir, "shows")
	showDir := filepath.Join(mediaRoot, "Silo", "Season 01")
	if err := os.MkdirAll(showDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(showDir, "Silo S01E01.mkv"), []byte("silo-ep1"), 0o644); err != nil {
		t.Fatal(err)
	}

	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	svc := NewService(db, noopProber{}, nil)
	svc.SetArtworkDir(artDir)

	lib, err := svc.CreateLibrary(ctx, "Shows", "shows", mediaRoot)
	if err != nil {
		t.Fatal(err)
	}

	// 1. No TMDB key / nil enricher: scan & refresh succeed cleanly without errors.
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatalf("ScanSync without enricher: %v", err)
	}
	eps, err := db.ListSeriesEpisodes(ctx, lib.ID, "Silo", "", nil, false)
	if err != nil || len(eps) != 1 {
		t.Fatalf("ListSeriesEpisodes(Silo) = (%d, %v), want 1", len(eps), err)
	}
	if _, err := svc.RefreshItem(ctx, eps[0].Item.ID, "", nil); err != nil {
		t.Fatalf("RefreshItem without enricher: %v", err)
	}
	if _, _, err := svc.RefreshSeries(ctx, lib.ID, "Silo", "", nil); err != nil {
		t.Fatalf("RefreshSeries without enricher: %v", err)
	}

	// 2. TMDB configured but original backdrop download fails: scan/refresh still succeed,
	// canonical w1280 BackdropPath is stored, and no partial original file is left behind.
	w1280Path := filepath.Join(artDir, "tmdb", "w1280", "si", "SiloBG.jpg")
	origPath := filepath.Join(artDir, "tmdb", "original", "si", "SiloBG.jpg")
	svc.SetEnricher(&stubBackdropEnricher{
		enrichEpisodeFn: func(_ context.Context, _, seriesTitle string, season, episode int, _ *int) (metadata.EnrichedInfo, error) {
			return metadata.EnrichedInfo{
				Title:        "Freedom Day",
				SeriesTitle:  seriesTitle,
				BackdropPath: w1280Path,
			}, nil
		},
		ensureFn: func(_ context.Context, _ string) (string, error) {
			return "", errors.New("tmdb upstream 502")
		},
	})

	refreshed, err := svc.RefreshItem(ctx, eps[0].Item.ID, "", nil)
	if err != nil {
		t.Fatalf("RefreshItem when original fetch fails: %v", err)
	}
	if refreshed.BackdropPath != w1280Path {
		t.Fatalf("BackdropPath = %q, want canonical %q", refreshed.BackdropPath, w1280Path)
	}
	if _, err := os.Stat(origPath); !os.IsNotExist(err) {
		t.Fatalf("expected no original backdrop on disk after failed fetch, stat err=%v", err)
	}
}
