package library

import (
	"context"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// episodeIDsBackfillKey records that episodes indexed before their own IMDb IDs and show
// scores were stored have been filled in.
const episodeIDsBackfillKey = "episode_ids_backfill"

func (s *Service) saveShowRating(ctx context.Context, remote metadata.EnrichedInfo) {
	if err := s.store.SetShowRating(ctx, remote.TMDBID, remote.SeriesRating); err != nil {
		s.logger.Warn("failed to save show rating", "tmdb_id", remote.TMDBID, "error", err)
	}
}

// sameEpisode reports whether a refreshed item still is the episode it was stored as.
func sameEpisode(stored, refreshed store.MediaItem, remoteTMDBID string) bool {
	equal := func(a, b *int) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }
	return (remoteTMDBID == "" || stored.TMDBID == remoteTMDBID) &&
		equal(stored.SeasonNumber, refreshed.SeasonNumber) && equal(stored.EpisodeNumber, refreshed.EpisodeNumber)
}

// BackfillEpisodeIDs fills in each already-indexed episode's IMDb ID and each show's TMDB
// score, with light TMDB lookups and no re-probing. It runs until one pass completes without a
// failed lookup, and returns how many episodes gained an ID.
func (s *Service) BackfillEpisodeIDs(ctx context.Context) (int, error) {
	finder, ok := s.enricher.(metadata.EpisodeIDFinder)
	if !ok {
		return 0, nil
	}
	if done, err := s.store.GetSetting(ctx, episodeIDsBackfillKey); err == nil && done != "" {
		return 0, nil
	}
	episodes, err := s.store.ListEpisodeIDCandidates(ctx)
	if err != nil || len(episodes) == 0 {
		return 0, err
	}
	added, failed := 0, 0
	shows := make(map[string]bool)
	for _, ep := range episodes {
		if err := ctx.Err(); err != nil {
			return added, err
		}
		if !shows[ep.ShowTMDBID] {
			shows[ep.ShowTMDBID] = true
			rating, err := finder.ShowRating(ctx, ep.ShowTMDBID)
			if err == nil {
				err = s.store.SetShowRating(ctx, ep.ShowTMDBID, rating)
			}
			if err != nil {
				failed++
				s.logger.Warn("show rating lookup failed", "tmdb_id", ep.ShowTMDBID, "error", err)
			}
		}
		if ep.EpisodeIMDBID != "" {
			continue
		}
		id, err := finder.EpisodeIMDBID(ctx, ep.ShowTMDBID, ep.Season, ep.Episode)
		if err == nil && id != "" {
			if err = s.store.SetEpisodeIMDBID(ctx, ep.ItemID, id); err == nil {
				added++
			}
		}
		if err != nil {
			failed++
			s.logger.Warn("episode id lookup failed", "tmdb_id", ep.ShowTMDBID, "season", ep.Season, "episode", ep.Episode, "error", err)
		}
	}
	s.logger.Info("backfilled episode ids", "episodes_checked", len(episodes), "ids_added", added, "failed", failed)
	if failed > 0 {
		return added, nil
	}
	return added, s.store.SetSetting(ctx, episodeIDsBackfillKey, "1")
}
