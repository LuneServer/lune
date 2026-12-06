package requests

import (
	"context"
	"strconv"
	"sync"
	"time"

	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/store"
)

// RatingsWarmer fills external_ratings for titles outside the library on demand
// (implemented by *ratings.Service). Each call returns at once with a channel that closes
// when its background work is done.
type RatingsWarmer interface {
	WarmIMDb(ctx context.Context, imdbIDs []string) <-chan struct{}
	WarmMDBList(ctx context.Context, targets []store.RatingTarget) <-chan struct{}
}

// IMDbIDResolver looks up the IMDb ID TMDB links to a title (implemented by
// *metadata.TMDBClient). "" without an error means TMDB has none.
type IMDbIDResolver interface {
	TitleIMDBID(ctx context.Context, mediaType string, tmdbID int) (string, error)
}

const (
	// DiscoverRatingsBudget is the most a Discover response waits, in total, for rating
	// lookups (IMDb IDs, dataset scan, MDBList). Work still running then finishes in the
	// background and is cached for the next view.
	DiscoverRatingsBudget = time.Second

	imdbIDFoundTTL      = 30 * 24 * time.Hour
	imdbIDMissingTTL    = 24 * time.Hour // new titles often get their IMDb link later
	imdbIDFailureTTL    = 15 * time.Minute
	imdbIDCacheMax      = 5000
	imdbIDMaxInflight   = 64
	imdbIDConcurrency   = 6
	imdbIDLookupTimeout = 8 * time.Second
)

type imdbIDEntry struct {
	imdbID  string
	expires time.Time
}

// imdbIDCache is an in-memory, size-bounded cache of TMDB -> IMDb ID lookups with
// de-duplicated, concurrency-limited background fetches.
type imdbIDCache struct {
	mu       sync.Mutex
	entries  map[string]imdbIDEntry
	inflight map[string]chan struct{}
	sem      chan struct{}
}

func imdbIDCacheKey(mediaType string, tmdbID int) string {
	return mediaType + ":" + strconv.Itoa(tmdbID)
}

// get returns the cached IMDb ID ("" when TMDB has none) and whether the entry is live.
func (c *imdbIDCache) get(key string, now time.Time) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[key]
	if !ok || now.After(e.expires) {
		return "", false
	}
	return e.imdbID, true
}

func (c *imdbIDCache) put(key, imdbID string, ttl time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if c.entries == nil {
		c.entries = make(map[string]imdbIDEntry)
	}
	if len(c.entries) >= imdbIDCacheMax {
		for k, e := range c.entries {
			if now.After(e.expires) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= imdbIDCacheMax {
			c.entries = make(map[string]imdbIDEntry)
		}
	}
	c.entries[key] = imdbIDEntry{imdbID: imdbID, expires: now.Add(ttl)}
}

// lookup starts (or joins) a detached background fetch for key and returns a channel that
// closes when it is cached. nil means no fetch could be started (too many in flight).
func (c *imdbIDCache) lookup(resolver IMDbIDResolver, mediaType string, tmdbID int) <-chan struct{} {
	key := imdbIDCacheKey(mediaType, tmdbID)
	c.mu.Lock()
	if ch, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		return ch
	}
	if len(c.inflight) >= imdbIDMaxInflight {
		c.mu.Unlock()
		return nil
	}
	if c.inflight == nil {
		c.inflight = make(map[string]chan struct{})
	}
	if c.sem == nil {
		c.sem = make(chan struct{}, imdbIDConcurrency)
	}
	ch := make(chan struct{})
	c.inflight[key] = ch
	sem := c.sem
	c.mu.Unlock()

	go func() {
		defer func() {
			c.mu.Lock()
			delete(c.inflight, key)
			c.mu.Unlock()
			close(ch)
		}()
		sem <- struct{}{}
		defer func() { <-sem }()
		ctx, cancel := context.WithTimeout(context.Background(), imdbIDLookupTimeout)
		defer cancel()
		id, err := resolver.TitleIMDBID(ctx, mediaType, tmdbID)
		switch {
		case err != nil:
			c.put(key, "", imdbIDFailureTTL)
		case id == "":
			c.put(key, "", imdbIDMissingTTL)
		default:
			c.put(key, id, imdbIDFoundTTL)
		}
	}()
	return ch
}

// SetRatingsWarmer enables on-demand external ratings for Discover titles outside the
// library. Without it Discover still attaches ratings that are already cached.
func (s *Service) SetRatingsWarmer(w RatingsWarmer) {
	if s != nil {
		s.ratingsWarm = w
	}
}

func (s *Service) discoverRatingsBudget() time.Duration {
	if s.ratingsBudget > 0 {
		return s.ratingsBudget
	}
	return DiscoverRatingsBudget
}

// waitUntil waits for every channel or the deadline, whichever comes first.
func waitUntil(deadline time.Time, chans ...<-chan struct{}) {
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	for _, ch := range chans {
		if ch == nil {
			continue
		}
		select {
		case <-ch:
		case <-timer.C:
			return
		}
	}
}

// discoverRatingTarget is the rating lookup state of one Discover result.
type discoverRatingTarget struct {
	mediaType   string // "movie" | "tv"
	tmdbID      int
	imdbID      string
	fromCatalog bool // the IMDb ID (and so the ratings) are kept fresh by the regular sync
	imdbKey     string
	tmdbKey     string
}

func (t *discoverRatingTarget) setIMDbID(id string) {
	t.imdbID = id
	t.imdbKey = store.ExternalRatingKey(id, "", "")
}

// attachExternalRatings fills items[i].ExternalRatings, best effort: it never fails and
// waits at most discoverRatingsBudget for lookups that are not cached yet.
//
// Keys match the library's: imdb:<tt> for the IMDb dataset (and MDBList of catalog titles),
// tmdb:movie|tv:<id> for MDBList lookups by TMDB ID. IMDb IDs come from the catalog first,
// else from TMDB /external_ids (cached in memory). Missing scores are then fetched by the
// RatingsWarmer: the cached IMDb dataset for IMDb, MDBList (capped) for RT/Metacritic.
func (s *Service) attachExternalRatings(ctx context.Context, items []AnnotatedDiscoverItem) {
	if s == nil || s.store == nil || len(items) == 0 {
		return
	}
	deadline := time.Now().Add(s.discoverRatingsBudget())

	targets := make([]discoverRatingTarget, len(items))
	var movieIDs, tvIDs []int
	for i, it := range items {
		t := discoverRatingTarget{mediaType: it.MediaType, tmdbID: it.TMDBID}
		if it.TMDBID > 0 {
			switch it.MediaType {
			case "movie":
				t.tmdbKey = store.ExternalRatingKey("", strconv.Itoa(it.TMDBID), "movie")
				movieIDs = append(movieIDs, it.TMDBID)
			case "tv":
				t.tmdbKey = store.ExternalRatingKey("", strconv.Itoa(it.TMDBID), "show")
				tvIDs = append(tvIDs, it.TMDBID)
			}
		}
		targets[i] = t
	}

	catalog := map[string]map[int]string{}
	for mt, ids := range map[string][]int{"movie": movieIDs, "tv": tvIDs} {
		found, err := s.store.CatalogIMDbIDsByTMDB(ctx, mt, ids)
		if err != nil {
			s.logger.Debug("requests.discover_catalog_imdb_ids_failed", "error", err)
			continue
		}
		catalog[mt] = found
	}

	resolver, _ := s.tmdb.(IMDbIDResolver)
	now := time.Now()
	var pending []<-chan struct{}
	var unresolved []int
	for i := range targets {
		t := &targets[i]
		if t.tmdbKey == "" {
			continue
		}
		if id := catalog[t.mediaType][t.tmdbID]; id != "" {
			t.setIMDbID(id)
			t.fromCatalog = true
			continue
		}
		if s.ratingsWarm == nil || resolver == nil {
			continue
		}
		key := imdbIDCacheKey(t.mediaType, t.tmdbID)
		if id, ok := s.imdbIDs.get(key, now); ok {
			t.setIMDbID(id)
			continue
		}
		if ch := s.imdbIDs.lookup(resolver, t.mediaType, t.tmdbID); ch != nil {
			pending = append(pending, ch)
			unresolved = append(unresolved, i)
		}
	}
	if len(pending) > 0 {
		waitUntil(deadline, pending...)
		now = time.Now()
		for _, i := range unresolved {
			t := &targets[i]
			if id, ok := s.imdbIDs.get(imdbIDCacheKey(t.mediaType, t.tmdbID), now); ok {
				t.setIMDbID(id)
			}
		}
	}

	rows := s.readDiscoverRatings(ctx, targets)

	if s.ratingsWarm != nil {
		var imdbIDs []string
		var mdbTargets []store.RatingTarget
		waitIMDb, waitMDB := false, false
		now = time.Now()
		for i, t := range targets {
			if t.tmdbKey == "" {
				continue
			}
			if t.imdbKey != "" && !t.fromCatalog {
				row, ok := rows[t.imdbKey]
				switch {
				case !ok || row.IMDbUpdatedAt == nil:
					imdbIDs = append(imdbIDs, t.imdbID)
					waitIMDb = true
				case now.Sub(*row.IMDbUpdatedAt) > ratings.DiscoverIMDbRefreshAge:
					imdbIDs = append(imdbIDs, t.imdbID)
				}
			}
			if !t.fromCatalog && !items[i].InLibrary {
				row, ok := rows[t.tmdbKey]
				if !ok || row.MDBListUpdatedAt == nil || now.Sub(*row.MDBListUpdatedAt) > ratings.DiscoverMDBListRefreshAge {
					mediaType := "movie"
					if t.mediaType == "tv" {
						mediaType = "show"
					}
					mdbTargets = append(mdbTargets, store.RatingTarget{
						LookupKey: t.tmdbKey,
						TMDBID:    strconv.Itoa(t.tmdbID),
						MediaType: mediaType,
					})
					if !ok || row.MDBListUpdatedAt == nil {
						waitMDB = true
					}
				}
			}
		}
		var waits []<-chan struct{}
		if len(imdbIDs) > 0 {
			if ch := s.ratingsWarm.WarmIMDb(ctx, imdbIDs); waitIMDb {
				waits = append(waits, ch)
			}
		}
		if len(mdbTargets) > 0 {
			if ch := s.ratingsWarm.WarmMDBList(ctx, mdbTargets); waitMDB {
				waits = append(waits, ch)
			}
		}
		if len(waits) > 0 && time.Now().Before(deadline) {
			waitUntil(deadline, waits...)
			if fresh := s.readDiscoverRatings(ctx, targets); fresh != nil {
				rows = fresh
			}
		}
	}

	for i, t := range targets {
		imdbRow, hasIMDb := rows[t.imdbKey]
		tmdbRow, hasTMDB := rows[t.tmdbKey]
		if !hasIMDb && !hasTMDB {
			continue
		}
		items[i].ExternalRatings = ratings.NewExternalRatingsDTO(mergeExternalRatings(imdbRow, tmdbRow))
	}
}

func (s *Service) readDiscoverRatings(ctx context.Context, targets []discoverRatingTarget) map[string]store.ExternalRating {
	keys := make([]string, 0, 2*len(targets))
	for _, t := range targets {
		keys = append(keys, t.imdbKey, t.tmdbKey)
	}
	rows, err := s.store.GetExternalRatingsMap(ctx, keys)
	if err != nil {
		s.logger.Debug("requests.discover_ratings_read_failed", "error", err)
		return nil
	}
	return rows
}

// mergeExternalRatings combines a title's IMDb-keyed row (primary: the IMDb dataset, and
// MDBList for catalog titles) with its TMDB-keyed row (MDBList looked up by TMDB ID), taking
// each score from the primary row when it has one.
func mergeExternalRatings(primary, fallback store.ExternalRating) store.ExternalRating {
	out := primary
	if out.IMDbRating == nil && fallback.IMDbRating != nil {
		out.IMDbRating, out.IMDbVotes = fallback.IMDbRating, fallback.IMDbVotes
	}
	if out.RTCritic == nil && fallback.RTCritic != nil {
		out.RTCritic, out.RTCriticCertified = fallback.RTCritic, fallback.RTCriticCertified
	}
	if out.RTAudience == nil {
		out.RTAudience = fallback.RTAudience
	}
	if out.Metacritic == nil {
		out.Metacritic = fallback.Metacritic
	}
	return out
}
