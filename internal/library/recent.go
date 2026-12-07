package library

import (
	"context"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// RecentBatchWindow is how far apart episodes of one series may have been added and still
// count as one batch in Recently Added: a season added in one go becomes one series card,
// while a weekly episode shows on its own.
const RecentBatchWindow = 24 * time.Hour

// recentScanPageSize / recentScanMaxPages bound how many recently added rows one Recently
// Added request reads while grouping episodes into batches.
const (
	recentScanPageSize = 200
	recentScanMaxPages = 5
)

// RecentEntry is one card of a library's Recently Added rail: a single item (a movie, other
// video, or an episode added on its own), or a series with the episodes added in its latest batch.
type RecentEntry struct {
	AddedAt time.Time
	// Watched is true when the caller has completed the item (or every episode in the series batch).
	Watched bool
	// Item is set for a single item, including an episode that was added on its own.
	Item *store.MediaItem
	// Series and Episodes are set when two or more episodes of one series were added within
	// RecentBatchWindow of the newest; Episodes lists them newest first.
	Series   *store.SeriesSummary
	Episodes []store.MediaItem
}

// RecentlyAdded lists a library's newest additions, newest first, at most limit cards. Each
// series appears once, for its latest batch: one episode in that batch is shown as the episode,
// two or more as the series. f supplies the library, access and content-rating scope; its
// paging and sort are ignored.
func (s *Service) RecentlyAdded(ctx context.Context, f store.MediaListFilter, limit int) ([]RecentEntry, error) {
	if limit <= 0 {
		limit = 20
	}
	type batch struct {
		entry int // index into entries
		open  bool
	}
	var entries []RecentEntry
	batches := map[string]*batch{}
	seriesKey := func(m store.MediaItem) string {
		return m.LibraryID + "\x00" + strings.ToLower(m.SeriesTitle)
	}

	f.Sort = "recent"
	f.Limit = recentScanPageSize
	done := false
	for page := 0; page < recentScanMaxPages && !done; page++ {
		f.Offset = page * recentScanPageSize
		items, _, err := s.store.ListMediaItems(ctx, f)
		if err != nil {
			return nil, err
		}
		for _, it := range items {
			// Rows arrive newest first, so once one is older than the limit-th card's batch
			// window, no card in the first limit can still grow.
			if len(entries) >= limit && it.CreatedAt.Before(entries[limit-1].AddedAt.Add(-RecentBatchWindow)) {
				done = true
				break
			}
			if it.Kind != "episode" || it.SeriesTitle == "" {
				item := it
				entries = append(entries, RecentEntry{AddedAt: it.CreatedAt, Item: &item})
				continue
			}
			key := seriesKey(it)
			b, seen := batches[key]
			if !seen {
				batches[key] = &batch{entry: len(entries), open: true}
				entries = append(entries, RecentEntry{AddedAt: it.CreatedAt, Episodes: []store.MediaItem{it}})
				continue
			}
			if !b.open {
				continue
			}
			e := &entries[b.entry]
			if it.CreatedAt.Before(e.AddedAt.Add(-RecentBatchWindow)) {
				// An older batch of a series already shown: the latest batch stands for it.
				b.open = false
				continue
			}
			e.Episodes = append(e.Episodes, it)
		}
		if len(items) < recentScanPageSize {
			break
		}
	}
	if len(entries) > limit {
		entries = entries[:limit]
	}

	var seriesByKey map[string]store.SeriesSummary
	for i := range entries {
		e := &entries[i]
		if e.Item != nil {
			continue
		}
		if len(e.Episodes) == 1 {
			ep := e.Episodes[0]
			e.Item = &ep
			e.Episodes = nil
			continue
		}
		if seriesByKey == nil {
			list, err := s.store.ListSeriesFiltered(ctx, store.SeriesListFilter{
				LibraryID:         f.LibraryID,
				AllowedLibraryIDs: f.AllowedLibraryIDs,
				RestrictLibraries: f.RestrictLibraries,
				MaxContentRating:  f.MaxContentRating,
			})
			if err != nil {
				return nil, err
			}
			seriesByKey = make(map[string]store.SeriesSummary, len(list))
			for _, ss := range list {
				seriesByKey[ss.LibraryID+"\x00"+strings.ToLower(ss.Title)] = ss
			}
		}
		if ss, ok := seriesByKey[seriesKey(e.Episodes[0])]; ok {
			e.Series = &ss
			continue
		}
		// The series list judges a series' rating by its locked value and may hide it; fall
		// back to the newest episode rather than dropping episodes the caller can see.
		ep := e.Episodes[0]
		e.Item = &ep
		e.Episodes = nil
	}

	if f.UserID != "" && len(entries) > 0 {
		ids := make([]string, 0, len(entries))
		for _, e := range entries {
			if e.Item != nil {
				ids = append(ids, e.Item.ID)
			} else {
				for _, ep := range e.Episodes {
					ids = append(ids, ep.ID)
				}
			}
		}
		completed, err := s.store.CompletedItemIDs(ctx, f.UserID, ids)
		if err != nil {
			return nil, err
		}
		for i := range entries {
			e := &entries[i]
			if e.Item != nil {
				e.Watched = completed[e.Item.ID]
			} else if len(e.Episodes) > 0 {
				allWatched := true
				for _, ep := range e.Episodes {
					if !completed[ep.ID] {
						allWatched = false
						break
					}
				}
				e.Watched = allWatched
			}
		}
	}

	return entries, nil
}
