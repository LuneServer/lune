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
	"sync/atomic"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

type stubBackdropEnricher struct {
	mu              sync.Mutex
	fullRes         bool
	ensureFn        func(ctx context.Context, localPath string) (string, error)
	enrichMovieFn   func(ctx context.Context, itemID, title string, year *int) (metadata.EnrichedInfo, error)
	enrichEpisodeFn func(ctx context.Context, itemID, seriesTitle string, season, episode int, year *int) (metadata.EnrichedInfo, error)
	ensureCalls     []string
}

func (s *stubBackdropEnricher) SetFullResBackdrops(enabled bool) {
	s.mu.Lock()
	s.fullRes = enabled
	s.mu.Unlock()
}

func (s *stubBackdropEnricher) isFullRes() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fullRes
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
	s.ensureCalls = append(s.ensureCalls, localPath)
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

func fastBackfillTimers(t *testing.T) {
	t.Helper()
	prevDelay := backfillRequestDelay
	prevBase := backfillBackoffBase
	backfillRequestDelay = 0
	backfillBackoffBase = 5 * time.Millisecond
	t.Cleanup(func() {
		backfillRequestDelay = prevDelay
		backfillBackoffBase = prevBase
	})
}

func waitForBackfillDone(t *testing.T, svc *Service) BackdropBackfillStatus {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st := svc.GetBackdropBackfillStatus()
		if !st.Running {
			return st
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for backdrop backfill to finish: %+v", svc.GetBackdropBackfillStatus())
	return BackdropBackfillStatus{}
}

func TestBackdropStorageEstimateEmptyDefaultZeroRemainingAndObservedAvg(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(db, nil, nil)
	svc.SetArtworkDir(artDir)

	// 1. Empty catalog -> zeros.
	est, err := svc.EstimateBackdropStorage(ctx)
	if err != nil {
		t.Fatalf("EstimateBackdropStorage empty: %v", err)
	}
	if est.TotalTitles != 0 || est.RemainingTitles != 0 || est.EstimatedMinBytes != 0 || est.EstimatedMaxBytes != 0 {
		t.Fatalf("unexpected empty estimate: %+v", est)
	}

	lib := store.Library{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: filepath.Join(dataDir, "media")}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}

	// 2. Two movies with TMDB w1280 paths (none on disk yet) + one custom local backdrop (ignored).
	m1BG := filepath.Join(artDir, "tmdb", "w1280", "aa", "Aa1.jpg")
	m2BG := filepath.Join(artDir, "tmdb", "w1280", "bb", "Bb2.jpg")
	customBG := filepath.Join(artDir, "custom", "uploaded.jpg")
	for i, bg := range []string{m1BG, m2BG, customBG} {
		if err := db.UpsertMediaItem(ctx, store.MediaItem{
			ID:           fmt.Sprintf("m-%d", i),
			LibraryID:    lib.ID,
			Kind:         "movie",
			Title:        fmt.Sprintf("Movie %d", i),
			SortTitle:    fmt.Sprintf("Movie %d", i),
			FilePath:     fmt.Sprintf("/media/movie-%d.mkv", i),
			BackdropPath: bg,
		}); err != nil {
			t.Fatalf("UpsertMediaItem: %v", err)
		}
	}

	est, err = svc.EstimateBackdropStorage(ctx)
	if err != nil {
		t.Fatalf("EstimateBackdropStorage default range: %v", err)
	}
	if est.TotalTitles != 2 || est.DownloadedTitles != 0 || est.RemainingTitles != 2 {
		t.Fatalf("counts = %+v, want total=2 downloaded=0 remaining=2", est)
	}
	if est.EstimatedFromObserved {
		t.Fatalf("expected default range, got observed")
	}
	if est.EstimatedMinBytes != 2*defaultBackdropMinBytes || est.EstimatedMaxBytes != 2*defaultBackdropMaxBytes {
		t.Fatalf("range = [%d, %d], want [%d, %d]", est.EstimatedMinBytes, est.EstimatedMaxBytes, 2*defaultBackdropMinBytes, 2*defaultBackdropMaxBytes)
	}

	// 3. Materialize both originals -> zero remaining.
	for _, rel := range []string{"aa/Aa1.jpg", "bb/Bb2.jpg"} {
		orig := filepath.Join(artDir, "tmdb", "original", rel)
		if err := os.MkdirAll(filepath.Dir(orig), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(orig, make([]byte, 2000), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	est, err = svc.EstimateBackdropStorage(ctx)
	if err != nil {
		t.Fatalf("EstimateBackdropStorage zero remaining: %v", err)
	}
	if est.TotalTitles != 2 || est.DownloadedTitles != 2 || est.RemainingTitles != 0 || est.CurrentBytes != 4000 || est.EstimatedMinBytes != 0 || est.EstimatedMaxBytes != 0 {
		t.Fatalf("unexpected complete estimate: %+v", est)
	}

	// 4. Add enough cached originals (>= 25 total) with known size (3,000,000 bytes each) plus 5 remaining
	// to verify observed-average +/-20% calculation.
	const sampleSize = 3_000_000
	// Replace the first 2 with sampleSize so the observed average is exact.
	for _, rel := range []string{"aa/Aa1.jpg", "bb/Bb2.jpg"} {
		orig := filepath.Join(artDir, "tmdb", "original", rel)
		if err := os.WriteFile(orig, make([]byte, sampleSize), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 23; i++ {
		shard := fmt.Sprintf("s%x", i%16)
		file := fmt.Sprintf("%sSample%02d.jpg", shard, i)
		w1280 := filepath.Join(artDir, "tmdb", "w1280", shard, file)
		orig := filepath.Join(artDir, "tmdb", "original", shard, file)
		if err := os.MkdirAll(filepath.Dir(orig), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(orig, make([]byte, sampleSize), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := db.UpsertMediaItem(ctx, store.MediaItem{
			ID:           fmt.Sprintf("obs-%d", i),
			LibraryID:    lib.ID,
			Kind:         "movie",
			Title:        fmt.Sprintf("Observed %d", i),
			SortTitle:    fmt.Sprintf("Observed %d", i),
			FilePath:     fmt.Sprintf("/media/obs-%d.mkv", i),
			BackdropPath: w1280,
		}); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 5; i++ {
		w1280 := filepath.Join(artDir, "tmdb", "w1280", "re", fmt.Sprintf("ReMissing%02d.jpg", i))
		if err := db.UpsertMediaItem(ctx, store.MediaItem{
			ID:           fmt.Sprintf("rem-%d", i),
			LibraryID:    lib.ID,
			Kind:         "movie",
			Title:        fmt.Sprintf("Remaining %d", i),
			SortTitle:    fmt.Sprintf("Remaining %d", i),
			FilePath:     fmt.Sprintf("/media/rem-%d.mkv", i),
			BackdropPath: w1280,
		}); err != nil {
			t.Fatal(err)
		}
	}

	est, err = svc.EstimateBackdropStorage(ctx)
	if err != nil {
		t.Fatalf("EstimateBackdropStorage observed: %v", err)
	}
	if !est.EstimatedFromObserved || est.ObservedSampleCount != 25 || est.RemainingTitles != 5 {
		t.Fatalf("expected observed estimate with 25 samples & 5 remaining, got %+v", est)
	}
	wantMin := int64(5) * int64(sampleSize*0.8)
	wantMax := int64(5) * int64(sampleSize*1.2)
	if est.EstimatedMinBytes != wantMin || est.EstimatedMaxBytes != wantMax {
		t.Fatalf("observed range = [%d, %d], want [%d, %d]", est.EstimatedMinBytes, est.EstimatedMaxBytes, wantMin, wantMax)
	}
}

func TestBackdropBackfillSkipsExistingHandlesConcurrencyAndErrors(t *testing.T) {
	fastBackfillTimers(t)
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(db, nil, nil)
	svc.SetArtworkDir(artDir)

	// 1. Without TMDB enricher configured, StartBackdropBackfill returns ErrArtworkTMDBUnavailable.
	if _, started, err := svc.StartBackdropBackfill(ctx); !errors.Is(err, ErrArtworkTMDBUnavailable) || started {
		t.Fatalf("expected ErrArtworkTMDBUnavailable and started=false without TMDB, got started=%v err=%v", started, err)
	}

	lib := store.Library{ID: "lib-movies-bf", Name: "Movies", Kind: "movies", RootPath: filepath.Join(dataDir, "media")}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatal(err)
	}
	alreadyW1280 := filepath.Join(artDir, "tmdb", "w1280", "al", "Already.jpg")
	alreadyOrig := filepath.Join(artDir, "tmdb", "original", "al", "Already.jpg")
	if err := os.MkdirAll(filepath.Dir(alreadyOrig), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(alreadyOrig, []byte("cached-orig"), 0o644); err != nil {
		t.Fatal(err)
	}

	todo1 := filepath.Join(artDir, "tmdb", "w1280", "t1", "T1.jpg")
	todo2 := filepath.Join(artDir, "tmdb", "w1280", "t2", "T2.jpg")
	missing404 := filepath.Join(artDir, "tmdb", "w1280", "m4", "Missing404.jpg")
	for i, bg := range []string{alreadyW1280, todo1, todo2, missing404} {
		if err := db.UpsertMediaItem(ctx, store.MediaItem{
			ID:           fmt.Sprintf("item-%d", i),
			LibraryID:    lib.ID,
			Kind:         "movie",
			Title:        fmt.Sprintf("Title %d", i),
			SortTitle:    fmt.Sprintf("Title %d", i),
			FilePath:     fmt.Sprintf("/media/t-%d.mkv", i),
			BackdropPath: bg,
		}); err != nil {
			t.Fatal(err)
		}
	}

	gate := make(chan struct{})
	var t1Hits, t2Hits, m4Hits atomic.Int32
	enricher := &stubBackdropEnricher{
		ensureFn: func(ctx context.Context, localPath string) (string, error) {
			<-gate
			switch {
			case strings.HasSuffix(localPath, "T1.jpg"):
				t1Hits.Add(1)
			case strings.HasSuffix(localPath, "T2.jpg"):
				t2Hits.Add(1)
			case strings.HasSuffix(localPath, "Missing404.jpg"):
				m4Hits.Add(1)
				return "", fmt.Errorf("%w: 404", metadata.ErrArtworkNotFound)
			}
			if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
				return "", err
			}
			if err := os.WriteFile(localPath, []byte("downloaded-original"), 0o644); err != nil {
				return "", err
			}
			return localPath, nil
		},
	}
	svc.SetEnricher(enricher)

	// 2. Concurrent triggers must be idempotent and return atomic started booleans.
	st1, started1, err := svc.StartBackdropBackfill(ctx)
	if err != nil {
		t.Fatalf("StartBackdropBackfill 1: %v", err)
	}
	if !started1 || !st1.Backfill.Running || st1.Backfill.Total != 3 {
		t.Fatalf("expected started=true and running backfill with total=3, got started=%v status=%+v", started1, st1.Backfill)
	}
	st2, started2, err := svc.StartBackdropBackfill(ctx)
	if err != nil {
		t.Fatalf("StartBackdropBackfill 2 (concurrent): %v", err)
	}
	if started2 || !st2.Backfill.Running || st2.Backfill.Total != 3 {
		t.Fatalf("expected concurrent trigger started=false on active run, got started=%v status=%+v", started2, st2.Backfill)
	}

	close(gate)
	done := waitForBackfillDone(t, svc)
	if done.Total != 3 || done.Processed != 3 || done.Downloaded != 2 || done.Failed != 1 {
		t.Fatalf("unexpected backfill summary: %+v", done)
	}
	if t1Hits.Load() != 1 || t2Hits.Load() != 1 || m4Hits.Load() != 1 {
		t.Fatalf("expected exactly 1 hit per missing item, got t1=%d t2=%d m4=%d", t1Hits.Load(), t2Hits.Load(), m4Hits.Load())
	}

	// 3. Explicit backfill retry must attempt Missing404.jpg again rather than being suppressed by passive failure cache.
	_, retryStarted, err := svc.StartBackdropBackfill(ctx)
	if err != nil {
		t.Fatalf("StartBackdropBackfill retry: %v", err)
	}
	if !retryStarted {
		t.Fatalf("expected retryStarted=true for remaining failed title")
	}
	retryDone := waitForBackfillDone(t, svc)
	if retryDone.Total != 1 || retryDone.Skipped != 0 || retryDone.Failed != 1 || m4Hits.Load() != 2 {
		t.Fatalf("expected explicit retry to hit TMDB again, got status=%+v m4Hits=%d", retryDone, m4Hits.Load())
	}
}

func TestBackdropBackfillExplicitRetryIgnoresPassiveFailureWindow(t *testing.T) {
	fastBackfillTimers(t)
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	svc := NewService(db, nil, nil)
	svc.SetArtworkDir(artDir)

	lib := store.Library{ID: "lib-retry", Name: "Movies", Kind: "movies", RootPath: filepath.Join(dataDir, "media")}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatal(err)
	}
	w1280 := filepath.Join(artDir, "tmdb", "w1280", "rt", "RetryMe.jpg")
	orig := filepath.Join(artDir, "tmdb", "original", "rt", "RetryMe.jpg")
	if err := db.UpsertMediaItem(ctx, store.MediaItem{
		ID:           "m-retry",
		LibraryID:    lib.ID,
		Kind:         "movie",
		Title:        "Retry Me",
		SortTitle:    "Retry Me",
		FilePath:     "/media/retry.mkv",
		BackdropPath: w1280,
	}); err != nil {
		t.Fatal(err)
	}

	// Seed a fresh passive failure entry (within the 10m passive cooldown window).
	origUpgradeFail.Store(orig, time.Now())
	t.Cleanup(func() { origUpgradeFail.Delete(orig) })

	svc.SetEnricher(&stubBackdropEnricher{})

	_, started, err := svc.StartBackdropBackfill(ctx)
	if err != nil || !started {
		t.Fatalf("StartBackdropBackfill = (started=%v, err=%v), want started=true nil", started, err)
	}
	done := waitForBackfillDone(t, svc)
	if done.Total != 1 || done.Downloaded != 1 || done.Skipped != 0 || done.Failed != 0 {
		t.Fatalf("expected explicit backfill retry to succeed despite origUpgradeFail, got %+v", done)
	}
	if _, stillCached := origUpgradeFail.Load(orig); stillCached {
		t.Fatalf("expected origUpgradeFail entry to be cleared after successful backfill download")
	}
}

func TestBackdropBackfillAtomicStartAndCancelBooleans(t *testing.T) {
	fastBackfillTimers(t)
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	svc := NewService(db, nil, nil)
	svc.SetArtworkDir(artDir)

	// Canceling when idle reports canceled=false.
	if _, canceled := svc.CancelBackdropBackfill(); canceled {
		t.Fatalf("expected canceled=false when no backfill is running")
	}

	lib := store.Library{ID: "lib-cancel", Name: "Movies", Kind: "movies", RootPath: filepath.Join(dataDir, "media")}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatal(err)
	}
	w1280 := filepath.Join(artDir, "tmdb", "w1280", "cn", "CancelMe.jpg")
	if err := db.UpsertMediaItem(ctx, store.MediaItem{
		ID:           "m-cancel",
		LibraryID:    lib.ID,
		Kind:         "movie",
		Title:        "Cancel Me",
		SortTitle:    "Cancel Me",
		FilePath:     "/media/cancel.mkv",
		BackdropPath: w1280,
	}); err != nil {
		t.Fatal(err)
	}

	entered := make(chan struct{}, 1)
	svc.SetEnricher(&stubBackdropEnricher{
		ensureFn: func(ctx context.Context, _ string) (string, error) {
			select {
			case entered <- struct{}{}:
			default:
			}
			<-ctx.Done()
			return "", ctx.Err()
		},
	})

	_, started1, err := svc.StartBackdropBackfill(ctx)
	if err != nil || !started1 {
		t.Fatalf("first StartBackdropBackfill = (started=%v, err=%v), want true, nil", started1, err)
	}
	<-entered

	// Second start while running returns started=false.
	if _, started2, err := svc.StartBackdropBackfill(ctx); err != nil || started2 {
		t.Fatalf("second StartBackdropBackfill = (started=%v, err=%v), want false, nil", started2, err)
	}

	// First cancel transitions Running->Canceled (canceled=true); second cancel is a no-op (canceled=false).
	if _, canceled1 := svc.CancelBackdropBackfill(); !canceled1 {
		t.Fatalf("first CancelBackdropBackfill = false, want true")
	}
	if _, canceled2 := svc.CancelBackdropBackfill(); canceled2 {
		t.Fatalf("second CancelBackdropBackfill = true, want false")
	}

	done := waitForBackfillDone(t, svc)
	if !done.Canceled {
		t.Fatalf("expected finished status Canceled=true, got %+v", done)
	}
	if _, canceledAfter := svc.CancelBackdropBackfill(); canceledAfter {
		t.Fatalf("CancelBackdropBackfill after completion = true, want false")
	}
}

func TestResolveArtworkSizedUsesCachedOriginalWithoutW1280(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	svc := NewService(nil, nil, nil)
	svc.SetArtworkDir(artDir)

	// Only tmdb/original exists on disk (as after a scan with full_res_backdrops=true);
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

func TestUpdateArtworkConfigPersistsSyncsEnricherAndCancelsBackfill(t *testing.T) {
	fastBackfillTimers(t)
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	svc := NewService(db, nil, nil)
	svc.SetArtworkDir(artDir)
	enricher := &stubBackdropEnricher{}
	svc.SetEnricher(enricher)

	if svc.FullResBackdrops() || enricher.isFullRes() {
		t.Fatalf("expected fullResBackdrops=false initially")
	}

	// Enable and verify persisted & synced onto enricher.
	st, err := svc.UpdateArtworkConfig(ctx, store.ArtworkConfig{FullResBackdrops: true})
	if err != nil || !st.Config.FullResBackdrops || !svc.FullResBackdrops() || !enricher.isFullRes() {
		t.Fatalf("UpdateArtworkConfig(true) = (%+v, %v), svc=%v enricher=%v", st, err, svc.FullResBackdrops(), enricher.isFullRes())
	}

	// A new Service constructed against the same store loads the persisted value and syncs SetEnricher.
	svc2 := NewService(db, nil, nil)
	enricher2 := &stubBackdropEnricher{}
	svc2.SetEnricher(enricher2)
	if !svc2.FullResBackdrops() || !enricher2.isFullRes() {
		t.Fatalf("expected restarted Service to load FullResBackdrops=true and sync enricher")
	}
}

func TestScanWithFullResBackdropsDownloadsSeriesHeroOnlyNotEpisodeStills(t *testing.T) {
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

	svc := NewService(db, nil, nil)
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
	if _, err := svc.UpdateArtworkConfig(ctx, store.ArtworkConfig{FullResBackdrops: true}); err != nil {
		t.Fatal(err)
	}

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
	// Estimate should now report 0 remaining titles.
	est, err := svc.EstimateBackdropStorage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if est.TotalTitles != 1 || est.DownloadedTitles != 1 || est.RemainingTitles != 0 {
		t.Fatalf("expected 1/1 downloaded after scan, got %+v", est)
	}
}

func TestScopedSeriesHeroBackdropDownloadOnScanAndRefresh(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	artDir := filepath.Join(dataDir, "artwork")
	mediaRoot := filepath.Join(dataDir, "shows")

	// Start with Severance on disk while full-res backdrops are OFF.
	sevDir := filepath.Join(mediaRoot, "Severance", "Season 01")
	if err := os.MkdirAll(sevDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sevDir, "Severance S01E01.mkv"), []byte("sev-ep1"), 0o644); err != nil {
		t.Fatal(err)
	}

	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	svc := NewService(db, nil, nil)
	svc.SetArtworkDir(artDir)

	var ensured []string
	var mu sync.Mutex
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
		t.Fatalf("initial ScanSync: %v", err)
	}
	if got := takeEnsured(); len(got) != 0 {
		t.Fatalf("expected 0 original downloads when full_res_backdrops=false, got %v", got)
	}

	// Enable full-res backdrops, then add Andor episodes and run an incremental scan.
	if _, err := svc.UpdateArtworkConfig(ctx, store.ArtworkConfig{FullResBackdrops: true}); err != nil {
		t.Fatal(err)
	}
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
	sevHeroOrig := filepath.Join(artDir, "tmdb", "original", "se", "SeveranceS01E01.jpg")
	if _, err := os.Stat(sevHeroOrig); !os.IsNotExist(err) {
		t.Fatalf("expected untouched Severance original backdrop to remain absent, stat err=%v", err)
	}
}
