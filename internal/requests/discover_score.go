package requests

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/store"
)

// Discover filtering by the caller's primary rating source.
//
// TMDB pages by its own vote average, so a min_rating or rating sort on another source (IMDb,
// Rotten Tomatoes, Metacritic) can only be applied after the fact, using the external_ratings
// attached to each result. Like the library it is strict: a title without that source's score
// is filtered out by min_rating and sorted last, never scored by TMDB instead. To keep pages
// from coming back nearly empty, one response may read several consecutive TMDB pages: it
// starts at the requested page, and when fewer than DiscoverTargetResults titles pass it reads
// up to DiscoverMaxExtraPages more in one parallel round (only if the first round finished
// within DiscoverExtraRoundBefore). Every passing title of every page read is returned,
// nothing is held back, and NextPage is the first TMDB page not read, so following NextPage
// never repeats or skips a title. The rating sort orders each response by the source's score;
// across responses TMDB's order (vote average, 200+ votes) still decides which titles come
// first, so it is a best-effort global order.
const (
	DiscoverTargetResults    = 20
	DiscoverMaxExtraPages    = 2
	DiscoverExtraRoundBefore = 1500 * time.Millisecond
)

// usesSourceScore reports whether Discover must filter or sort by an external source's score
// itself: a rating filter or sort is requested, the caller's primary source is not TMDB (TMDB
// keeps its native filtering), and it is not a text search (TMDB search takes no filters).
func usesSourceScore(query string, filter metadata.DiscoverFilter, source string) bool {
	if strings.TrimSpace(query) != "" || source == "" || source == "tmdb" {
		return false
	}
	return filter.MinRating > 0 || strings.EqualFold(strings.TrimSpace(filter.Sort), "rating")
}

func (s *Service) discoverBySourceScore(ctx context.Context, user store.User, tab string, page int, filter metadata.DiscoverFilter, source string) (DiscoverResult, error) {
	started := time.Now()
	tmdbFilter := filter
	// TMDB's vote_average says nothing reliable about another source's score, so it is not
	// used as a prefilter; min_rating still selects the /discover endpoint as before.
	tmdbFilter.SkipRatingPrefilter = true

	raw, totalPages, err := s.tmdb.Discover(ctx, tab, "", page, tmdbFilter)
	if err != nil {
		return DiscoverResult{}, err
	}
	items, err := s.annotateDiscover(ctx, user, raw)
	if err != nil {
		return DiscoverResult{}, err
	}
	seen := make(map[string]bool, len(items))
	matches := keepBySourceScore(items, source, filter.MinRating, seen)
	nextPage := page + 1

	if extra := min(DiscoverMaxExtraPages, totalPages-page); len(matches) < DiscoverTargetResults && extra > 0 && time.Since(started) < DiscoverExtraRoundBefore {
		pages := make([][]metadata.DiscoverItem, extra)
		errs := make([]error, extra)
		var wg sync.WaitGroup
		for i := range extra {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				pages[i], _, errs[i] = s.tmdb.Discover(ctx, tab, "", page+1+i, tmdbFilter)
			}(i)
		}
		wg.Wait()
		// Keep only the pages read without a gap, so NextPage never skips a failed page.
		var more []metadata.DiscoverItem
		for i := range extra {
			if errs[i] != nil {
				s.logger.Debug("requests.discover_extra_page_failed", "page", page+1+i, "error", errs[i])
				break
			}
			more = append(more, pages[i]...)
			nextPage++
		}
		if len(more) > 0 {
			moreItems, err := s.annotateDiscover(ctx, user, more)
			if err != nil {
				return DiscoverResult{}, err
			}
			matches = append(matches, keepBySourceScore(moreItems, source, filter.MinRating, seen)...)
		}
	}

	if strings.EqualFold(strings.TrimSpace(filter.Sort), "rating") {
		sortBySourceScore(matches, source)
	}
	return newDiscoverResult(matches, page, nextPage, totalPages), nil
}

// keepBySourceScore returns the items whose source score is at least minRating (all items
// when minRating is 0), skipping titles already in seen (TMDB pages can shift between
// requests and repeat a title).
func keepBySourceScore(items []AnnotatedDiscoverItem, source string, minRating float64, seen map[string]bool) []AnnotatedDiscoverItem {
	out := make([]AnnotatedDiscoverItem, 0, len(items))
	for _, it := range items {
		key := it.MediaType + ":" + strconv.Itoa(it.TMDBID)
		if seen[key] {
			continue
		}
		seen[key] = true
		if minRating > 0 {
			score, ok := ratings.SourceScore(source, it.ExternalRatings)
			if !ok || score < minRating {
				continue
			}
		}
		out = append(out, it)
	}
	return out
}

// sortBySourceScore orders items by the source's score, highest first; titles without one go
// last and ties keep TMDB's order.
func sortBySourceScore(items []AnnotatedDiscoverItem, source string) {
	type scored struct {
		item  AnnotatedDiscoverItem
		score float64
		ok    bool
	}
	list := make([]scored, len(items))
	for i, it := range items {
		v, ok := ratings.SourceScore(source, it.ExternalRatings)
		list[i] = scored{it, v, ok}
	}
	sort.SliceStable(list, func(a, b int) bool {
		if list[a].ok != list[b].ok {
			return list[a].ok
		}
		return list[a].score > list[b].score
	})
	for i := range list {
		items[i] = list[i].item
	}
}
