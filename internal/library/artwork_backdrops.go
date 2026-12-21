package library

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// ErrArtworkTMDBUnavailable reports that full-resolution backdrop downloads cannot run
// because no TMDB client is configured.
var ErrArtworkTMDBUnavailable = errors.New("TMDB is not configured; set LUNE_TMDB_API_KEY to download full-resolution backdrops")

const (
	// Default per-backdrop estimate range when fewer than minObservedBackdropSample
	// full-resolution backdrops are already cached on disk (~1.5–2.5 MB each, aligned
	// with binary MB formatting in the web UI).
	defaultBackdropMinBytes int64 = 1536 << 10 // 1.5 MiB
	defaultBackdropMaxBytes int64 = 2560 << 10 // 2.5 MiB
	// minObservedBackdropSample is the minimum number of cached original backdrops
	// required before deriving the estimate range from this server's observed average.
	minObservedBackdropSample = 25

	backfillConcurrency          = 2
	backfillMaxConsecutiveErrors = 10
)

// Tunables overridden in unit tests to keep execution fast.
var (
	backfillRequestDelay = 150 * time.Millisecond
	backfillBackoffBase  = 1 * time.Second
	backfillBackoffMax   = 30 * time.Second
)

// BackdropStorageEstimate summarizes how many library titles (movies, series, collections)
// have full-resolution TMDB backdrops on disk versus how many still need downloading, along
// with an estimated additional disk-space range.
type BackdropStorageEstimate struct {
	TotalTitles           int   `json:"total_titles" doc:"Distinct library titles (movies, series, collections) with TMDB backdrops"`
	DownloadedTitles      int   `json:"downloaded_titles" doc:"Titles that already have a full-resolution backdrop stored on disk"`
	RemainingTitles       int   `json:"remaining_titles" doc:"Titles that do not yet have a full-resolution backdrop stored on disk"`
	CurrentBytes          int64 `json:"current_bytes" doc:"Bytes currently used on disk by cached full-resolution backdrops for these titles"`
	EstimatedMinBytes     int64 `json:"estimated_min_bytes" doc:"Lower bound of estimated additional disk space for remaining titles"`
	EstimatedMaxBytes     int64 `json:"estimated_max_bytes" doc:"Upper bound of estimated additional disk space for remaining titles"`
	ObservedSampleCount   int   `json:"observed_sample_count" doc:"Number of cached full-resolution backdrops sampled for the size estimate"`
	EstimatedFromObserved bool  `json:"estimated_from_observed" doc:"True when the estimate range is derived from this server's observed average backdrop size"`
}

// BackdropBackfillStatus tracks live or last-completed background backfill progress.
type BackdropBackfillStatus struct {
	Running    bool       `json:"running"`
	Total      int        `json:"total"`
	Processed  int        `json:"processed"`
	Downloaded int        `json:"downloaded"`
	Skipped    int        `json:"skipped"`
	Failed     int        `json:"failed"`
	LastError  string     `json:"last_error,omitempty"`
	Canceled   bool       `json:"canceled,omitempty"`
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
}

// ArtworkStatus is the admin view of server-wide artwork download settings,
// storage estimates, and background backfill status.
type ArtworkStatus struct {
	Config         store.ArtworkConfig     `json:"config"`
	TMDBConfigured bool                    `json:"tmdb_configured"`
	Estimate       BackdropStorageEstimate `json:"estimate"`
	Backfill       BackdropBackfillStatus  `json:"backfill"`
}

func (s *Service) getArtworkDir() string {
	s.mu.Lock()
	dir := s.artworkDir
	s.mu.Unlock()
	return dir
}

func (s *Service) lazyArtFetcher() (metadata.LazyArtFetcher, bool) {
	s.mu.Lock()
	e := s.enricher
	s.mu.Unlock()
	f, ok := e.(metadata.LazyArtFetcher)
	return f, ok && f != nil
}

// FullResBackdrops reports whether eager full-resolution backdrop downloads are enabled.
func (s *Service) FullResBackdrops() bool {
	if s == nil {
		return false
	}
	return s.fullResBackdrops.Load()
}

// GetArtworkConfig loads the persisted ArtworkConfig from the store.
func (s *Service) GetArtworkConfig(ctx context.Context) (store.ArtworkConfig, error) {
	if s == nil || s.store == nil {
		return store.DefaultArtworkConfig(), nil
	}
	return s.store.GetArtworkConfig(ctx)
}

// UpdateArtworkConfig persists ArtworkConfig and applies it live to the TMDB enricher.
// Turning full-resolution backdrops off also cancels any in-progress backfill job.
func (s *Service) UpdateArtworkConfig(ctx context.Context, cfg store.ArtworkConfig) (ArtworkStatus, error) {
	if s.store != nil {
		if err := s.store.SaveArtworkConfig(ctx, cfg); err != nil {
			return ArtworkStatus{}, err
		}
	}
	s.applyFullResBackdrops(cfg.FullResBackdrops)
	if !cfg.FullResBackdrops {
		s.CancelBackdropBackfill()
	}
	return s.GetArtworkStatus(ctx)
}

func (s *Service) applyFullResBackdrops(enabled bool) {
	s.fullResBackdrops.Store(enabled)
	s.mu.Lock()
	e := s.enricher
	s.mu.Unlock()
	if configurable, ok := e.(metadata.BackdropQualityConfigurable); ok && configurable != nil {
		configurable.SetFullResBackdrops(enabled)
	}
}

// GetArtworkStatus returns the current artwork config, TMDB availability, live storage
// estimate, and background backfill progress. While a backfill is actively running, the
// incrementally maintained estimate is returned in O(1) so frequent UI polls avoid
// repeated full-catalog SQL and os.Stat passes on large libraries.
func (s *Service) GetArtworkStatus(ctx context.Context) (ArtworkStatus, error) {
	cfg, err := s.GetArtworkConfig(ctx)
	if err != nil {
		return ArtworkStatus{}, err
	}
	s.backfillMu.Lock()
	bf := s.backfillStatus
	cachedEst := s.backfillEst
	useCachedEst := bf.Running && s.backfillEstValid
	s.backfillMu.Unlock()

	var est BackdropStorageEstimate
	if useCachedEst {
		est = cachedEst
	} else {
		est, err = s.EstimateBackdropStorage(ctx)
		if err != nil {
			return ArtworkStatus{}, err
		}
	}
	_, hasTMDB := s.lazyArtFetcher()
	return ArtworkStatus{
		Config:         cfg,
		TMDBConfigured: hasTMDB,
		Estimate:       est,
		Backfill:       bf,
	}, nil
}

// GetBackdropBackfillStatus returns a snapshot of the background backfill job status.
func (s *Service) GetBackdropBackfillStatus() BackdropBackfillStatus {
	s.backfillMu.Lock()
	defer s.backfillMu.Unlock()
	return s.backfillStatus
}

// EstimateBackdropStorage inspects all distinct title backdrops (movies, series, collections)
// and computes how many lack a cached TMDB original on disk plus an estimated size range.
func (s *Service) EstimateBackdropStorage(ctx context.Context) (BackdropStorageEstimate, error) {
	est, _, err := s.scanBackdropStorage(ctx, false)
	return est, err
}

func (s *Service) scanBackdropStorage(ctx context.Context, collectMissing bool) (BackdropStorageEstimate, []string, error) {
	var est BackdropStorageEstimate
	if s == nil || s.store == nil {
		return est, nil, nil
	}
	mapper, ok := s.newTMDBBackdropMapper()
	if !ok {
		return est, nil, nil
	}
	paths, err := s.store.ListTitleBackdropPaths(ctx)
	if err != nil {
		return est, nil, err
	}
	seen := make(map[string]struct{}, len(paths))
	var missing []string
	for _, p := range paths {
		origPath, ok := mapper.originalPath(p)
		if !ok {
			continue
		}
		if _, dup := seen[origPath]; dup {
			continue
		}
		seen[origPath] = struct{}{}
		est.TotalTitles++
		if info, statErr := os.Stat(origPath); statErr == nil && !info.IsDir() && info.Size() > 0 {
			est.DownloadedTitles++
			est.CurrentBytes += info.Size()
		} else {
			est.RemainingTitles++
			if collectMissing {
				missing = append(missing, origPath)
			}
		}
	}
	est.ObservedSampleCount = est.DownloadedTitles
	est.EstimatedMinBytes, est.EstimatedMaxBytes, est.EstimatedFromObserved = computeBackdropEstimateRange(
		est.RemainingTitles, est.DownloadedTitles, est.CurrentBytes,
	)
	return est, missing, nil
}

func computeBackdropEstimateRange(remaining, observedCount int, observedBytes int64) (minBytes, maxBytes int64, fromObserved bool) {
	if remaining <= 0 {
		return 0, 0, false
	}
	if observedCount >= minObservedBackdropSample && observedBytes > 0 {
		avg := float64(observedBytes) / float64(observedCount)
		minPer := max(int64(1), int64(math.Round(avg*0.8)))
		maxPer := max(minPer, int64(math.Round(avg*1.2)))
		return int64(remaining) * minPer, int64(remaining) * maxPer, true
	}
	return int64(remaining) * defaultBackdropMinBytes, int64(remaining) * defaultBackdropMaxBytes, false
}

// StartBackdropBackfill launches an asynchronous background job to download full-resolution
// TMDB backdrops for existing library titles that do not yet have them on disk.
// Calling StartBackdropBackfill while a job is already running is safe and idempotent:
// it returns the active status with started=false without launching a duplicate job.
func (s *Service) StartBackdropBackfill(ctx context.Context) (ArtworkStatus, bool, error) {
	fetcher, ok := s.lazyArtFetcher()
	if !ok {
		return ArtworkStatus{}, false, ErrArtworkTMDBUnavailable
	}

	s.backfillMu.Lock()
	if s.backfillStatus.Running {
		s.backfillMu.Unlock()
		st, err := s.GetArtworkStatus(ctx)
		return st, false, err
	}
	// Reserve the slot before scanning paths so concurrent triggers cannot both start.
	now := time.Now().UTC()
	s.backfillRunID++
	runID := s.backfillRunID
	bgCtx, cancel := context.WithCancel(context.Background())
	s.backfillCancel = cancel
	s.backfillEstValid = false
	s.backfillStatus = BackdropBackfillStatus{
		Running:   true,
		StartedAt: &now,
	}
	s.backfillMu.Unlock()

	est, paths, err := s.scanBackdropStorage(ctx, true)
	if err != nil {
		s.finishBackfill(runID, func(st *BackdropBackfillStatus) {
			st.LastError = err.Error()
		})
		return ArtworkStatus{}, false, err
	}
	if len(paths) == 0 {
		s.finishBackfill(runID, nil)
		st, stErr := s.GetArtworkStatus(ctx)
		return st, false, stErr
	}

	s.backfillMu.Lock()
	if s.backfillRunID == runID {
		s.backfillStatus.Total = len(paths)
		s.backfillEst = est
		s.backfillEstValid = true
	}
	s.backfillMu.Unlock()

	go s.runBackdropBackfill(bgCtx, runID, fetcher, paths)
	st, stErr := s.GetArtworkStatus(ctx)
	return st, true, stErr
}

// CancelBackdropBackfill cancels any active backdrop backfill job and returns its status
// along with whether this call actually initiated cancellation (atomic for audit logging).
func (s *Service) CancelBackdropBackfill() (BackdropBackfillStatus, bool) {
	s.backfillMu.Lock()
	cancel := s.backfillCancel
	canceledNow := false
	if s.backfillStatus.Running && !s.backfillStatus.Canceled {
		s.backfillStatus.Canceled = true
		canceledNow = true
	}
	st := s.backfillStatus
	s.backfillMu.Unlock()
	if cancel != nil {
		cancel()
	}
	return st, canceledNow
}

func (s *Service) finishBackfill(runID uint64, mutate func(*BackdropBackfillStatus)) {
	s.backfillMu.Lock()
	defer s.backfillMu.Unlock()
	if s.backfillRunID != runID {
		return
	}
	if mutate != nil {
		mutate(&s.backfillStatus)
	}
	finished := time.Now().UTC()
	s.backfillStatus.Running = false
	s.backfillStatus.FinishedAt = &finished
	s.backfillEstValid = false
	if s.backfillCancel != nil {
		s.backfillCancel()
		s.backfillCancel = nil
	}
}

func (s *Service) runBackdropBackfill(ctx context.Context, runID uint64, fetcher metadata.LazyArtFetcher, targets []string) {
	var abortReason atomic.Value // string
	var consecutiveErrs atomic.Int32
	workCtx, cancelWork := context.WithCancel(ctx)
	defer cancelWork()

	defer func() {
		s.finishBackfill(runID, func(st *BackdropBackfillStatus) {
			if ctx.Err() != nil {
				st.Canceled = true
			}
			if reason, ok := abortReason.Load().(string); ok && reason != "" {
				st.LastError = reason
			}
		})
	}()

	jobs := make(chan string)
	workerCount := min(backfillConcurrency, len(targets))
	var wg sync.WaitGroup
	for i := 0; i < workerCount; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for origPath := range jobs {
				if workCtx.Err() != nil {
					return
				}
				outcome, downloadedBytes, fetchErr := s.fetchOriginalForBackfill(workCtx, fetcher, origPath)
				if workCtx.Err() != nil && outcome == backfillOutcomeCanceled {
					return
				}
				s.backfillMu.Lock()
				if s.backfillRunID == runID {
					s.backfillStatus.Processed++
					switch outcome {
					case backfillOutcomeDownloaded:
						s.backfillStatus.Downloaded++
						if s.backfillEstValid {
							s.backfillEst.DownloadedTitles++
							if s.backfillEst.RemainingTitles > 0 {
								s.backfillEst.RemainingTitles--
							}
							s.backfillEst.CurrentBytes += downloadedBytes
							s.backfillEst.ObservedSampleCount = s.backfillEst.DownloadedTitles
							s.backfillEst.EstimatedMinBytes, s.backfillEst.EstimatedMaxBytes, s.backfillEst.EstimatedFromObserved =
								computeBackdropEstimateRange(s.backfillEst.RemainingTitles, s.backfillEst.DownloadedTitles, s.backfillEst.CurrentBytes)
						}
					case backfillOutcomeSkipped:
						s.backfillStatus.Skipped++
					case backfillOutcomeFailed:
						s.backfillStatus.Failed++
						if fetchErr != nil {
							s.backfillStatus.LastError = fetchErr.Error()
						}
					}
				}
				s.backfillMu.Unlock()

				switch outcome {
				case backfillOutcomeDownloaded:
					consecutiveErrs.Store(0)
					if backfillRequestDelay > 0 {
						sleepWithContext(workCtx, backfillRequestDelay)
					}
				case backfillOutcomeFailed:
					if fetchErr != nil && !errors.Is(fetchErr, metadata.ErrArtworkNotFound) {
						n := int(consecutiveErrs.Add(1))
						if n >= backfillMaxConsecutiveErrors {
							abortReason.Store(fmt.Sprintf("Stopped after %d consecutive errors: %v", n, fetchErr))
							cancelWork()
							return
						}
						if backfillBackoffBase > 0 {
							shift := min(n-1, 4)
							delay := min(backfillBackoffBase<<shift, backfillBackoffMax)
							sleepWithContext(workCtx, delay)
						}
					} else if backfillRequestDelay > 0 {
						sleepWithContext(workCtx, backfillRequestDelay)
					}
				}
			}
		}()
	}

	for _, origPath := range targets {
		select {
		case jobs <- origPath:
		case <-workCtx.Done():
			close(jobs)
			wg.Wait()
			return
		}
	}
	close(jobs)
	wg.Wait()
}

type backfillOutcome int

const (
	backfillOutcomeDownloaded backfillOutcome = iota
	backfillOutcomeSkipped
	backfillOutcomeFailed
	backfillOutcomeCanceled
)

func (s *Service) fetchOriginalForBackfill(ctx context.Context, fetcher metadata.LazyArtFetcher, origPath string) (backfillOutcome, int64, error) {
	// Skip if materialized on disk since the job started.
	if info, err := os.Stat(origPath); err == nil && !info.IsDir() && info.Size() > 0 {
		origUpgradeFail.Delete(origPath)
		return backfillOutcomeSkipped, 0, nil
	}
	// Deduplicate against concurrent live HiDPI view upgrades without letting passive
	// origUpgradeFail entries suppress explicit admin-triggered backfill retries.
	if _, already := origUpgradeInFlight.LoadOrStore(origPath, struct{}{}); already {
		return backfillOutcomeSkipped, 0, nil
	}
	defer origUpgradeInFlight.Delete(origPath)

	select {
	case origUpgradeSem <- struct{}{}:
		defer func() { <-origUpgradeSem }()
	case <-ctx.Done():
		return backfillOutcomeCanceled, 0, ctx.Err()
	}

	fetchCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	if _, err := fetcher.EnsureArtwork(fetchCtx, origPath); err != nil {
		if ctx.Err() != nil {
			return backfillOutcomeCanceled, 0, ctx.Err()
		}
		return backfillOutcomeFailed, 0, err
	}
	origUpgradeFail.Delete(origPath)
	var size int64
	if info, err := os.Stat(origPath); err == nil && !info.IsDir() {
		size = info.Size()
	}
	return backfillOutcomeDownloaded, size, nil
}

// ensureTMDBOriginalBackdrop best-effort downloads the original-resolution TMDB backdrop
// sibling for a sharded w1280 backdrop path. Used during scans/refreshes for touched series
// hero backdrops when full-resolution downloads are enabled.
func (s *Service) ensureTMDBOriginalBackdrop(ctx context.Context, backdropPath string) {
	if !s.FullResBackdrops() {
		return
	}
	origPath, ok := s.tmdbOriginalPathFor(backdropPath)
	if !ok {
		return
	}
	if info, err := os.Stat(origPath); err == nil && !info.IsDir() && info.Size() > 0 {
		return
	}
	fetcher, ok := s.lazyArtFetcher()
	if !ok {
		return
	}
	if _, already := origUpgradeInFlight.LoadOrStore(origPath, struct{}{}); already {
		return
	}
	defer origUpgradeInFlight.Delete(origPath)

	select {
	case origUpgradeSem <- struct{}{}:
		defer func() { <-origUpgradeSem }()
	case <-ctx.Done():
		return
	}

	fetchCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if _, err := fetcher.EnsureArtwork(fetchCtx, origPath); err == nil {
		origUpgradeFail.Delete(origPath)
	}
}

// ensureSeriesHeroBackdrop downloads the full-resolution hero backdrop for a single
// series in libraryID when full-resolution downloads are enabled.
func (s *Service) ensureSeriesHeroBackdrop(ctx context.Context, libraryID, seriesTitle string) {
	if !s.FullResBackdrops() || s.store == nil || libraryID == "" || seriesTitle == "" {
		return
	}
	p, err := s.store.GetSeriesHeroBackdropPath(ctx, libraryID, seriesTitle)
	if err != nil {
		s.logger.Warn("failed to load series hero backdrop", "library_id", libraryID, "series", seriesTitle, "error", err)
		return
	}
	if p != "" {
		s.ensureTMDBOriginalBackdrop(ctx, p)
	}
}

// ensureSeriesHeroBackdropsForItems downloads full-resolution hero backdrops for ONLY the
// distinct series touched by itemIDs in libraryID when full-resolution downloads are enabled.
func (s *Service) ensureSeriesHeroBackdropsForItems(ctx context.Context, libraryID string, itemIDs []string) {
	if !s.FullResBackdrops() || s.store == nil || len(itemIDs) == 0 {
		return
	}
	paths, err := s.store.ListSeriesHeroBackdropPathsForItems(ctx, libraryID, itemIDs)
	if err != nil {
		s.logger.Warn("failed to list touched series hero backdrops", "library_id", libraryID, "error", err)
		return
	}
	for _, p := range paths {
		if ctx.Err() != nil {
			return
		}
		s.ensureTMDBOriginalBackdrop(ctx, p)
	}
}

func sleepWithContext(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
	case <-ctx.Done():
	}
}
