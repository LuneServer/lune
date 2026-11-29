package segments

import (
	"context"
	"errors"
	"log/slog"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// Segment kinds. They match metadata.ChapterInfo.Kind values.
const (
	KindIntro   = "intro"
	KindRecap   = "recap"
	KindOutro   = "outro"
	KindPreview = "preview"
)

// Segment sources.
const (
	SourceChapter    = "chapter"
	SourceIntroDB    = "introdb"
	SourceTheIntroDB = "theintrodb"
)

// Segment is a skippable span of playback returned in PlaybackPlan.segments.
type Segment struct {
	Kind    string `json:"kind" enum:"intro,recap,outro,preview" doc:"intro, recap, outro (end credits) or preview (next-episode preview)"`
	StartMS int64  `json:"start_ms"`
	EndMS   int64  `json:"end_ms"`
	Source  string `json:"source" enum:"chapter,theintrodb,introdb" doc:"chapter (container chapter marker), theintrodb (theintrodb.org community timestamps) or introdb (introdb.app community timestamps)"`
}

const (
	// hitTTL is how long a lookup that found segments stays fresh (per provider).
	hitTTL = 14 * 24 * time.Hour
	// missTTL is how long an empty lookup stays fresh (new submissions appear quickly).
	missTTL = 2 * 24 * time.Hour
	// errorBackoff suppresses repeat fetches of a key after a network/HTTP failure (or a 429).
	errorBackoff = 15 * time.Minute
	// fetchTimeout bounds one detached provider request.
	fetchTimeout = 10 * time.Second
	// DefaultWaitBudget is how long playback negotiation waits for uncached lookups. It is one
	// deadline shared by every provider (they are fetched in parallel), never one per provider.
	DefaultWaitBudget = 1500 * time.Millisecond
	// durationSlackMS tolerates small runtime differences between a provider's source and the local file.
	durationSlackMS = 5000
	pruneEvery      = 24 * time.Hour
	pruneAge        = 90 * 24 * time.Hour
)

var imdbIDPattern = regexp.MustCompile(`^tt\d{5,10}$`)

// CacheStore persists provider lookups (the introdb_cache table holds every provider's rows;
// keys are provider-specific).
type CacheStore interface {
	GetIntroDBCache(ctx context.Context, key string) (string, time.Time, error)
	PutIntroDBCache(ctx context.Context, key, payload string, fetchedAt time.Time) error
	PruneIntroDBCache(ctx context.Context, cutoff time.Time) (int64, error)
}

// Fetcher fetches IntroDB segments.
type Fetcher interface {
	Segments(ctx context.Context, q IntroDBQuery) (IntroDBResponse, error)
}

// Timestamp is a provider's span before it is checked against the local file. A nil EndMS means
// "to the end of the media".
type Timestamp struct {
	Kind    string
	StartMS int64
	EndMS   *int64
}

// Provider is one community timestamp source.
type Provider interface {
	// Source is the Segment.Source of its segments.
	Source() string
	// Key is the item's cache key, unique across providers; ok is false when the item cannot be
	// looked up (no usable ID, or an episode without numbers).
	Key(item store.MediaItem) (key string, ok bool)
	// Fetch looks the item up and returns the payload to cache. A title with nothing timed is a
	// payload that decodes to no timestamps, not an error; an error backs the key off.
	Fetch(ctx context.Context, item store.MediaItem) (payload string, err error)
	// Decode turns a cached payload into timestamps.
	Decode(payload string) ([]Timestamp, error)
}

// Resolver merges chapter segments with cached community lookups, in provider priority order.
type Resolver struct {
	cache      CacheStore
	providers  []Provider
	logger     *slog.Logger
	now        func() time.Time
	waitBudget time.Duration
	enabled    atomic.Bool

	mu        sync.Mutex
	inflight  map[string]chan struct{}
	backoff   map[string]time.Time
	lastPrune time.Time
}

// NewResolver returns an enabled resolver. Providers are in priority order: for each kind, the
// first provider with a usable segment wins (after chapter markers, which always win).
func NewResolver(cache CacheStore, logger *slog.Logger, providers ...Provider) *Resolver {
	if logger == nil {
		logger = slog.Default()
	}
	r := &Resolver{
		cache:      cache,
		providers:  providers,
		logger:     logger,
		now:        time.Now,
		waitBudget: DefaultWaitBudget,
		inflight:   make(map[string]chan struct{}),
		backoff:    make(map[string]time.Time),
	}
	r.enabled.Store(true)
	return r
}

// SetEnabled turns community lookups (every provider) on or off. Chapter segments are always
// returned.
func (r *Resolver) SetEnabled(on bool) {
	if r != nil {
		r.enabled.Store(on)
	}
}

// Enabled reports whether community lookups are on.
func (r *Resolver) Enabled() bool {
	return r != nil && r.enabled.Load()
}

// QueryFor derives the IntroDB query for an item. ok is false when the item cannot be looked up
// (no IMDb ID, or an episode without season/episode numbers).
func QueryFor(item store.MediaItem) (IntroDBQuery, bool) {
	imdb := strings.ToLower(strings.TrimSpace(item.IMDBID))
	if !imdbIDPattern.MatchString(imdb) {
		return IntroDBQuery{}, false
	}
	switch item.Kind {
	case "movie":
		return IntroDBQuery{IMDBID: imdb, IsMovie: true}, true
	case "episode":
		if item.SeasonNumber == nil || item.EpisodeNumber == nil || *item.SeasonNumber < 0 || *item.EpisodeNumber <= 0 {
			return IntroDBQuery{}, false
		}
		return IntroDBQuery{IMDBID: imdb, Season: *item.SeasonNumber, Episode: *item.EpisodeNumber}, true
	}
	return IntroDBQuery{}, false
}

// FromChapters converts skippable container chapters into segments.
func FromChapters(chapters []metadata.ChapterInfo) []Segment {
	out := make([]Segment, 0, 4)
	for _, ch := range chapters {
		switch ch.Kind {
		case KindIntro, KindRecap, KindOutro, KindPreview:
		default:
			continue
		}
		if ch.EndMS <= ch.StartMS {
			continue
		}
		// Adjacent chapters of one kind (e.g. "OP Part 1", "OP Part 2") become one segment.
		if n := len(out); n > 0 && out[n-1].Kind == ch.Kind && ch.StartMS-out[n-1].EndMS <= 1000 {
			out[n-1].EndMS = max(out[n-1].EndMS, ch.EndMS)
			continue
		}
		out = append(out, Segment{Kind: ch.Kind, StartMS: ch.StartMS, EndMS: ch.EndMS, Source: SourceChapter})
	}
	return out
}

// Resolve returns the item's skippable segments, sorted by start time. Chapter markers win, and
// each provider in turn only fills kinds nothing before it covers. Uncached lookups run in
// parallel and are waited for together, up to one shared wait budget: whatever has arrived by
// then is used, and a slower lookup keeps running and is cached for next time.
func (r *Resolver) Resolve(ctx context.Context, item store.MediaItem, chapters []metadata.ChapterInfo) []Segment {
	segs := FromChapters(chapters)
	if r.Enabled() {
		for i, found := range r.lookupAll(ctx, item, true) {
			segs = mergeTimestamps(segs, r.providers[i].Source(), found, item.DurationMS)
		}
	}
	sort.SliceStable(segs, func(i, j int) bool { return segs[i].StartMS < segs[j].StartMS })
	return segs
}

// Prefetch warms every provider's cache for an item (e.g. the next episode) without waiting.
func (r *Resolver) Prefetch(item store.MediaItem) {
	if r.Enabled() {
		r.lookupAll(context.Background(), item, false)
	}
}

// mergeTimestamps adds one provider's timestamps for the kinds segs does not cover yet. Spans
// starting past the file's end or ending more than durationSlackMS after it (a different cut)
// are dropped, the rest clamped to the duration; spans under 1 s are dropped, and overlapping
// spans of one kind merge.
func mergeTimestamps(segs []Segment, source string, found []Timestamp, durationMS int64) []Segment {
	covered := make(map[string]bool, len(segs))
	for _, s := range segs {
		covered[s.Kind] = true
	}
	var add []Segment
	for _, ts := range found {
		if covered[ts.Kind] {
			continue
		}
		start := max(ts.StartMS, 0)
		var end int64
		switch {
		case ts.EndMS != nil:
			end = *ts.EndMS
		case durationMS > 0:
			end = durationMS
		default:
			continue // "to the end" of a file whose length we don't know
		}
		if durationMS > 0 {
			if start >= durationMS || end > durationMS+durationSlackMS {
				continue
			}
			end = min(end, durationMS)
		}
		if end-start < 1000 {
			continue
		}
		add = append(add, Segment{Kind: ts.Kind, StartMS: start, EndMS: end, Source: source})
	}
	sort.SliceStable(add, func(i, j int) bool { return add[i].StartMS < add[j].StartMS })
	merged := make(map[string]int) // kind -> index in segs of its last added span
	for _, s := range add {
		if i, ok := merged[s.Kind]; ok && s.StartMS <= segs[i].EndMS+1000 {
			segs[i].EndMS = max(segs[i].EndMS, s.EndMS)
			continue
		}
		segs = append(segs, s)
		merged[s.Kind] = len(segs) - 1
	}
	return segs
}

// lookupAll returns each provider's timestamps (nil where it has none), fetching missing or
// stale entries. With wait, missing entries are waited for together, up to the wait budget.
func (r *Resolver) lookupAll(ctx context.Context, item store.MediaItem, wait bool) [][]Timestamp {
	out := make([][]Timestamp, len(r.providers))
	type waiting struct {
		index int
		key   string
		done  <-chan struct{}
	}
	var pending []waiting
	for i, p := range r.providers {
		key, ok := p.Key(item)
		if !ok {
			continue
		}
		found, fresh, have := r.readCache(ctx, p, key)
		if have {
			out[i] = found
		}
		if fresh {
			continue
		}
		done := r.startFetch(p, key, item)
		if !have && wait && done != nil {
			pending = append(pending, waiting{i, key, done})
		}
	}
	if len(pending) == 0 {
		return out
	}
	timer := time.NewTimer(r.waitBudget)
	defer timer.Stop()
	expired := false
	for _, w := range pending {
		if !expired {
			select {
			case <-w.done:
			case <-timer.C:
				expired = true
			case <-ctx.Done():
				expired = true
			}
		}
		if expired {
			// Out of time: still use any other lookup that has already finished.
			select {
			case <-w.done:
			default:
				continue
			}
		}
		if found, _, have := r.readCache(ctx, r.providers[w.index], w.key); have {
			out[w.index] = found
		}
	}
	return out
}

func (r *Resolver) readCache(ctx context.Context, p Provider, key string) (found []Timestamp, fresh, ok bool) {
	payload, fetchedAt, err := r.cache.GetIntroDBCache(ctx, key)
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			r.logger.Warn("segment cache read failed", "source", p.Source(), "key", key, "error", err)
		}
		return nil, false, false
	}
	found, err = p.Decode(payload)
	if err != nil {
		return nil, false, false
	}
	ttl := missTTL
	if len(found) > 0 {
		ttl = hitTTL
	}
	return found, r.now().Sub(fetchedAt) < ttl, true
}

// startFetch starts (or joins) a detached fetch of key and returns a channel closed when it
// ends, or nil when the key is backing off after a recent failure.
func (r *Resolver) startFetch(p Provider, key string, item store.MediaItem) <-chan struct{} {
	r.mu.Lock()
	if ch, ok := r.inflight[key]; ok {
		r.mu.Unlock()
		return ch
	}
	if until, ok := r.backoff[key]; ok && r.now().Before(until) {
		r.mu.Unlock()
		return nil
	}
	ch := make(chan struct{})
	r.inflight[key] = ch
	prune := r.now().Sub(r.lastPrune) >= pruneEvery
	if prune {
		r.lastPrune = r.now()
	}
	r.mu.Unlock()

	go func() {
		defer func() {
			r.mu.Lock()
			delete(r.inflight, key)
			r.mu.Unlock()
			close(ch)
		}()
		ctx, cancel := context.WithTimeout(context.Background(), fetchTimeout)
		defer cancel()
		if prune {
			if _, err := r.cache.PruneIntroDBCache(ctx, r.now().Add(-pruneAge)); err != nil {
				r.logger.Warn("segment cache prune failed", "error", err)
			}
		}
		payload, err := p.Fetch(ctx, item)
		if err != nil {
			r.logger.Debug("segment lookup failed", "source", p.Source(), "key", key, "error", err)
			r.mu.Lock()
			if len(r.backoff) > 1024 {
				for k, until := range r.backoff {
					if r.now().After(until) {
						delete(r.backoff, k)
					}
				}
			}
			r.backoff[key] = r.now().Add(errorBackoff)
			r.mu.Unlock()
			return
		}
		if err := r.cache.PutIntroDBCache(ctx, key, payload, r.now()); err != nil {
			r.logger.Warn("segment cache write failed", "source", p.Source(), "key", key, "error", err)
		}
		r.mu.Lock()
		delete(r.backoff, key)
		r.mu.Unlock()
	}()
	return ch
}
