package ratings

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// Requests Discover lists TMDB titles that are mostly not in the library, so the regular sync
// (which only covers catalog titles) never scores them. These "warm" calls fill external_ratings
// for such titles on demand, cheaply and within fixed bounds:
//
//   - IMDb: the dataset already cached on disk is scanned for just the requested IDs. Requests
//     arriving while a scan runs are coalesced into the next one, so at most one scan runs at a
//     time, and IDs the dataset does not have are remembered until the file changes. Nothing is
//     ever downloaded from here.
//   - MDBList: at most one batch request per media type per call, one call at a time, a daily
//     cap of MDBListDiscoverDailyBatches, and a pause after a rate limit or auth failure, so
//     Discover never eats the quota the library sync needs. Only with an MDBList key.
const (
	// MDBListDiscoverDailyBatches caps the MDBList batch requests Discover may spend per UTC day.
	MDBListDiscoverDailyBatches = 100
	// DiscoverIMDbRefreshAge is how old a Discover title's IMDb score may get before it is
	// re-read from the dataset (catalog titles are refreshed by the regular sync instead).
	DiscoverIMDbRefreshAge = 7 * 24 * time.Hour
	// DiscoverMDBListRefreshAge is how old an MDBList entry may get before it is re-fetched.
	DiscoverMDBListRefreshAge = mdblistRefreshTTL

	imdbWarmMaxPending   = 500
	imdbWarmMaxMisses    = 20000
	imdbWarmPassTimeout  = 2 * time.Minute
	mdblistWarmTimeout   = 20 * time.Second
	mdblistWarmBackoff   = time.Hour
	mdblistWarmMaxTarget = mdblistBatchSize
)

type discoverWarmer struct {
	mu sync.Mutex

	imdbPending   map[string]struct{}
	imdbWaiters   []chan struct{}
	imdbRunning   bool
	imdbMisses    map[string]struct{}
	imdbMissStamp time.Time // mtime of the dataset file the misses were measured against

	mdbBusy         bool
	mdbDay          string
	mdbBatches      int
	mdbBackoffUntil time.Time
}

func closedChan() <-chan struct{} {
	ch := make(chan struct{})
	close(ch)
	return ch
}

// WarmIMDb stores IMDb ratings for imdbIDs (tt...) from the cached IMDb dataset, in the
// background. The returned channel closes once a scan covering them has finished, or at once
// when there is nothing to do (IMDb disabled, no dataset cached yet, or every ID already known
// to be missing from the dataset). Callers wait on it only as long as they can afford.
func (s *Service) WarmIMDb(ctx context.Context, imdbIDs []string) <-chan struct{} {
	if s == nil || s.store == nil || len(imdbIDs) == 0 {
		return closedChan()
	}
	path := s.imdbCachePath()
	if path == "" || !s.loadConfig(ctx).IMDbEnabled {
		return closedChan()
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() == 0 {
		return closedChan()
	}

	w := &s.warm
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.imdbMissStamp.Equal(info.ModTime()) {
		w.imdbMisses = nil
		w.imdbMissStamp = info.ModTime()
	}
	if w.imdbPending == nil {
		w.imdbPending = make(map[string]struct{})
	}
	queued := 0
	for _, raw := range imdbIDs {
		id := strings.ToLower(strings.TrimSpace(raw))
		if !strings.HasPrefix(id, "tt") || len(id) < 3 {
			continue
		}
		if _, missing := w.imdbMisses[id]; missing {
			continue
		}
		if _, ok := w.imdbPending[id]; !ok && len(w.imdbPending) >= imdbWarmMaxPending {
			continue
		}
		w.imdbPending[id] = struct{}{}
		queued++
	}
	if queued == 0 {
		return closedChan()
	}
	done := make(chan struct{})
	w.imdbWaiters = append(w.imdbWaiters, done)
	if !w.imdbRunning {
		w.imdbRunning = true
		go s.runIMDbWarm()
	}
	return done
}

func (s *Service) runIMDbWarm() {
	w := &s.warm
	for {
		w.mu.Lock()
		if len(w.imdbPending) == 0 {
			w.imdbRunning = false
			w.mu.Unlock()
			return
		}
		batch, waiters := w.imdbPending, w.imdbWaiters
		w.imdbPending, w.imdbWaiters = nil, nil
		w.mu.Unlock()

		path := s.imdbCachePath()
		var stamp time.Time
		if info, err := os.Stat(path); err == nil {
			stamp = info.ModTime()
		}
		ctx, cancel := context.WithTimeout(context.Background(), imdbWarmPassTimeout)
		entries, err := parseIMDbGzipFile(path, batch)
		if err == nil && len(entries) > 0 {
			err = s.store.UpsertIMDbRatings(ctx, entries)
		}
		cancel()

		if err != nil {
			if s.logger != nil {
				s.logger.Debug("ratings.discover_imdb_warm_failed", "ids", len(batch), "error", err)
			}
		} else {
			found := make(map[string]struct{}, len(entries))
			for _, e := range entries {
				found[strings.TrimPrefix(e.LookupKey, "imdb:")] = struct{}{}
			}
			w.mu.Lock()
			if w.imdbMissStamp.Equal(stamp) {
				if w.imdbMisses == nil || len(w.imdbMisses) >= imdbWarmMaxMisses {
					w.imdbMisses = make(map[string]struct{})
				}
				for id := range batch {
					if _, ok := found[id]; !ok {
						w.imdbMisses[id] = struct{}{}
					}
				}
			}
			w.mu.Unlock()
		}
		for _, ch := range waiters {
			close(ch)
		}
	}
}

// WarmMDBList fetches MDBList ratings (Rotten Tomatoes, Metacritic, IMDb) for Discover titles
// by TMDB ID, in the background, storing them under each target's LookupKey
// (tmdb:movie:<id> / tmdb:tv:<id>). Targets need MediaType "movie" or "show" and a TMDBID;
// at most mdblistBatchSize per media type are sent. The returned channel closes when the
// fetch finishes, or at once when it is skipped (no key, another fetch running, daily cap
// reached, or paused after a rate limit).
func (s *Service) WarmMDBList(ctx context.Context, targets []store.RatingTarget) <-chan struct{} {
	if s == nil || s.store == nil || len(targets) == 0 {
		return closedChan()
	}
	apiKey := strings.TrimSpace(s.loadConfig(ctx).MDBListAPIKey)
	if apiKey == "" {
		return closedChan()
	}
	var movies, shows []store.RatingTarget
	for _, t := range targets {
		if t.TMDBID == "" || t.LookupKey == "" {
			continue
		}
		switch t.MediaType {
		case "movie":
			if len(movies) < mdblistWarmMaxTarget {
				movies = append(movies, t)
			}
		case "show":
			if len(shows) < mdblistWarmMaxTarget {
				shows = append(shows, t)
			}
		}
	}
	type group struct {
		mediaType string
		targets   []store.RatingTarget
	}
	groups := make([]group, 0, 2)
	if len(movies) > 0 {
		groups = append(groups, group{"movie", movies})
	}
	if len(shows) > 0 {
		groups = append(groups, group{"show", shows})
	}
	if len(groups) == 0 {
		return closedChan()
	}

	w := &s.warm
	now := time.Now().UTC()
	w.mu.Lock()
	if day := now.Format("2006-01-02"); w.mdbDay != day {
		w.mdbDay, w.mdbBatches = day, 0
	}
	if w.mdbBusy || now.Before(w.mdbBackoffUntil) || w.mdbBatches >= MDBListDiscoverDailyBatches {
		w.mu.Unlock()
		return closedChan()
	}
	if room := MDBListDiscoverDailyBatches - w.mdbBatches; len(groups) > room {
		groups = groups[:room]
	}
	w.mdbBusy = true
	w.mdbBatches += len(groups)
	w.mu.Unlock()

	done := make(chan struct{})
	go func() {
		defer close(done)
		defer func() {
			w.mu.Lock()
			w.mdbBusy = false
			w.mu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), mdblistWarmTimeout)
		defer cancel()
		for _, g := range groups {
			entries, err := s.fetchMDBListBatch(ctx, apiKey, "tmdb", g.mediaType, g.targets)
			if err == nil && len(entries) > 0 {
				err = s.store.UpsertMDBListRatings(ctx, entries)
			}
			if err != nil {
				if errors.Is(err, ErrMDBListRateLimited) || strings.Contains(err.Error(), "authentication failed") {
					w.mu.Lock()
					w.mdbBackoffUntil = time.Now().UTC().Add(mdblistWarmBackoff)
					w.mu.Unlock()
				}
				if s.logger != nil {
					s.logger.Debug("ratings.discover_mdblist_warm_failed", "media_type", g.mediaType, "error", err)
				}
				return
			}
		}
	}()
	return done
}
