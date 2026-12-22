package ratings

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

var ErrAlreadyRunning = errors.New("ratings sync already in progress")

// Options configures a ratings Service instance.
type Options struct {
	DataDir        string
	EnvMDBListKey  string
	IMDbDatasetURL string
	MDBListBaseURL string
	HTTPClient     *http.Client
	Logger         *slog.Logger
}

// RatingsSyncReport summarizes the outcome of an external ratings sync pass.
type RatingsSyncReport struct {
	StartedAt          time.Time `json:"started_at"`
	FinishedAt         time.Time `json:"finished_at"`
	DurationMS         int64     `json:"duration_ms"`
	IMDbDownloaded     bool      `json:"imdb_downloaded,omitempty"`
	IMDbNotModified    bool      `json:"imdb_not_modified,omitempty"`
	IMDbMatched        int       `json:"imdb_matched"`
	IMDbError          string    `json:"imdb_error,omitempty"`
	MDBListFetched     int       `json:"mdblist_fetched"`
	MDBListRateLimited bool      `json:"mdblist_rate_limited,omitempty"`
	MDBListError       string    `json:"mdblist_error,omitempty"`
}

// Err reports the provider failures recorded in the report.
func (r RatingsSyncReport) Err() error {
	var errs []error
	if r.IMDbError != "" {
		errs = append(errs, errors.New("imdb: "+r.IMDbError))
	}
	if r.MDBListError != "" {
		errs = append(errs, errors.New("mdblist: "+r.MDBListError))
	}
	return errors.Join(errs...)
}

// refreshed reports whether the sync worked. Stopping at MDBList's daily limit is normal on a free
// key and is not a failure, but a sync that the limit left with nothing done did not refresh anything.
func (r RatingsSyncReport) refreshed() bool {
	if r.Err() != nil {
		return false
	}
	return !r.MDBListRateLimited || r.MDBListFetched > 0 || r.IMDbMatched > 0 || r.IMDbDownloaded || r.IMDbNotModified
}

// RatingsStatus is returned by GET /api/v1/admin/ratings and PUT /api/v1/admin/ratings/config.
type RatingsStatus struct {
	Config           RatingsConfig              `json:"config"`
	AvailableSources []string                   `json:"available_sources"`
	Running          bool                       `json:"running"`
	Stats            store.ExternalRatingsStats `json:"stats"`
	LastSync         *RatingsSyncReport         `json:"last_sync,omitempty"`
	LastSuccessfulAt *time.Time                 `json:"last_successful_at,omitempty"`
}

// Service manages syncing external ratings from IMDb's non-commercial dataset and optional MDBList.
type Service struct {
	store         *store.Store
	dataDir       string
	envMDBListKey string
	imdbURL       string
	mdblistURL    string
	httpClient    *http.Client
	logger        *slog.Logger

	mu      sync.Mutex
	running bool

	warm discoverWarmer // on-demand ratings for Requests Discover titles (discover.go)
}

// NewService constructs a ratings Service.
func NewService(st *store.Store, opts Options) *Service {
	imdbURL := strings.TrimSpace(opts.IMDbDatasetURL)
	if imdbURL == "" {
		imdbURL = DefaultIMDbDatasetURL
	}
	mdblistURL := strings.TrimSpace(opts.MDBListBaseURL)
	if mdblistURL == "" {
		mdblistURL = DefaultMDBListBaseURL
	}
	client := opts.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}
	return &Service{
		store:         st,
		dataDir:       strings.TrimSpace(opts.DataDir),
		envMDBListKey: strings.TrimSpace(opts.EnvMDBListKey),
		imdbURL:       imdbURL,
		mdblistURL:    mdblistURL,
		httpClient:    client,
		logger:        opts.Logger,
	}
}

// Config returns the masked ratings configuration.
func (s *Service) Config(ctx context.Context) RatingsConfig {
	return s.loadConfig(ctx).Masked()
}

// AvailableSources returns the rating sources enabled on this server for user preferences UI.
func (s *Service) AvailableSources(ctx context.Context) []string {
	return s.loadConfig(ctx).AvailableSources()
}

// Status returns the full admin ratings status including config, stats, and last sync report.
func (s *Service) Status(ctx context.Context) RatingsStatus {
	cfg := s.loadConfig(ctx)
	var stats store.ExternalRatingsStats
	if s.store != nil {
		if st, err := s.store.GetExternalRatingsStats(ctx); err == nil {
			stats = st
		}
	}
	s.mu.Lock()
	running := s.running
	s.mu.Unlock()

	lastSync := s.loadLastSync(ctx)
	lastSuccess := s.loadLastSuccessAt(ctx)
	if lastSuccess == nil && lastSync != nil && lastSync.refreshed() && !lastSync.FinishedAt.IsZero() {
		t := lastSync.FinishedAt.UTC()
		lastSuccess = &t
	}
	if lastSuccess == nil && s.store != nil {
		if ts, err := s.store.GetLastExternalRatingUpdate(ctx); err == nil && ts != nil {
			t := ts.UTC()
			lastSuccess = &t
		}
	}

	return RatingsStatus{
		Config:           cfg.Masked(),
		AvailableSources: cfg.AvailableSources(),
		Running:          running,
		Stats:            stats,
		LastSync:         lastSync,
		LastSuccessfulAt: lastSuccess,
	}
}

// UpdateConfig persists changes to the admin ratings configuration.
func (s *Service) UpdateConfig(ctx context.Context, in UpdateRatingsConfig) (RatingsStatus, error) {
	existing := s.loadConfig(ctx)
	next := existing
	next.IMDbEnabled = in.IMDbEnabled

	if in.ClearMDBListAPIKey {
		next.MDBListAPIKey = ""
	} else {
		trimmed := strings.TrimSpace(in.MDBListAPIKey)
		if trimmed != "" && trimmed != maskedAPIKeyValue {
			next.MDBListAPIKey = trimmed
		}
	}
	if err := s.saveConfig(ctx, next); err != nil {
		return RatingsStatus{}, err
	}
	return s.Status(ctx), nil
}

// Sync runs a ratings sync for all enabled providers (IMDb dataset and optional MDBList).
func (s *Service) Sync(ctx context.Context, force bool) (RatingsSyncReport, error) {
	if s.store == nil {
		return RatingsSyncReport{}, nil
	}
	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		return RatingsSyncReport{}, ErrAlreadyRunning
	}
	s.running = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.running = false
		s.mu.Unlock()
	}()

	started := time.Now().UTC()
	rep := RatingsSyncReport{StartedAt: started}
	cfg := s.loadConfig(ctx)

	targets, err := s.store.ListDistinctRatingTargets(ctx)
	if err != nil {
		return rep, err
	}

	if cfg.IMDbEnabled {
		res, err := s.syncIMDb(ctx, targets, force)
		rep.IMDbDownloaded = res.Downloaded
		rep.IMDbNotModified = res.NotMod
		rep.IMDbMatched = res.Matched
		if err != nil {
			rep.IMDbError = err.Error()
			if s.logger != nil {
				s.logger.Warn("ratings.imdb_sync_failed", "error", err)
			}
		}
	}

	if strings.TrimSpace(cfg.MDBListAPIKey) != "" {
		res, err := s.syncMDBList(ctx, cfg.MDBListAPIKey, targets, force)
		rep.MDBListFetched = res.Fetched
		rep.MDBListRateLimited = res.RateLimited
		if err != nil {
			rep.MDBListError = err.Error()
			if s.logger != nil {
				s.logger.Warn("ratings.mdblist_sync_failed", "error", err)
			}
		}
	}

	rep.FinishedAt = time.Now().UTC()
	rep.DurationMS = rep.FinishedAt.Sub(started).Milliseconds()
	s.saveLastSync(ctx, rep)
	if rep.refreshed() && (cfg.IMDbEnabled || strings.TrimSpace(cfg.MDBListAPIKey) != "") {
		s.saveLastSuccessAt(ctx, rep.FinishedAt)
	}

	if s.logger != nil {
		s.logger.Info("ratings.sync_finished",
			"imdb_matched", rep.IMDbMatched,
			"imdb_downloaded", rep.IMDbDownloaded,
			"mdblist_fetched", rep.MDBListFetched,
			"duration_ms", rep.DurationMS,
		)
	}
	return rep, nil
}

// syncRetryInterval is how often a requested sync checks whether the running one has finished.
const syncRetryInterval = 2 * time.Second

// SyncWhenFree runs Sync, first waiting for any sync already in progress: that one may have
// started before the settings or catalog change the caller wants applied.
func (s *Service) SyncWhenFree(ctx context.Context) (RatingsSyncReport, error) {
	for {
		rep, err := s.Sync(ctx, false)
		if !errors.Is(err, ErrAlreadyRunning) {
			return rep, err
		}
		select {
		case <-ctx.Done():
			return rep, ctx.Err()
		case <-time.After(syncRetryInterval):
		}
	}
}

// SyncNewMedia applies IMDb ratings to newly added catalog items from the dataset cached on
// disk. When nothing is cached yet (the first sync of a fresh install runs before any library
// is scanned, and downloads nothing) it runs a sync to fetch it.
func (s *Service) SyncNewMedia(ctx context.Context) (int, error) {
	if s.store == nil {
		return 0, nil
	}
	cfg := s.loadConfig(ctx)
	cachePath := s.imdbCachePath()
	if !cfg.IMDbEnabled || cachePath == "" {
		return 0, nil
	}
	targets, err := s.store.ListDistinctRatingTargets(ctx)
	if err != nil {
		return 0, err
	}
	needed := make(map[string]struct{}, len(targets))
	for _, t := range targets {
		if t.IMDBID != "" {
			needed[t.IMDBID] = struct{}{}
		}
	}
	if len(needed) == 0 {
		return 0, nil
	}
	if st, err := os.Stat(cachePath); err == nil && st.Size() > 0 {
		return s.applyIMDbFile(ctx, cachePath, needed)
	}
	rep, err := s.SyncWhenFree(ctx)
	if err == nil && rep.IMDbError != "" {
		err = errors.New(rep.IMDbError)
	}
	return rep.IMDbMatched, err
}
