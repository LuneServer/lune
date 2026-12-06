package library

import (
	"context"

	"github.com/LuneServer/lune/internal/metadata"
)

// ratingVotesBackfillKey records that TMDB vote counts were filled in for items indexed
// before they were stored (migration 032).
const ratingVotesBackfillKey = "rating_votes_backfill"

// ratingVotesBackfillMaxLookups caps the TMDB requests one backfill pass makes; a pass that
// stops there leaves the marker unset and continues on the next start.
const ratingVotesBackfillMaxLookups = 3000

// BackfillRatingVotes fills in the TMDB vote counts behind already-stored TMDB scores with
// light lookups (one per movie, one per show, one per season) and no re-enrichment. Best
// effort: until a pass completes without a failed lookup or hitting the cap, unknown counts
// stay NULL, which rating filters treat as eligible. Returns how many lookups it made.
func (s *Service) BackfillRatingVotes(ctx context.Context) (int, error) {
	finder, ok := s.enricher.(metadata.RatingVotesFinder)
	if !ok {
		return 0, nil
	}
	if done, err := s.store.GetSetting(ctx, ratingVotesBackfillKey); err == nil && done != "" {
		return 0, nil
	}
	movies, err := s.store.ListMoviesMissingRatingVotes(ctx)
	if err != nil {
		return 0, err
	}
	shows, err := s.store.ListShowsMissingRatingVotes(ctx)
	if err != nil {
		return 0, err
	}
	seasons, err := s.store.ListSeasonsMissingRatingVotes(ctx)
	if err != nil {
		return 0, err
	}

	lookups, failed := 0, 0
	capped := false
	budget := func() bool {
		if lookups >= ratingVotesBackfillMaxLookups {
			capped = true
			return false
		}
		lookups++
		return true
	}
	warn := func(kind, id string, err error) {
		failed++
		s.logger.Warn("rating votes lookup failed", "kind", kind, "tmdb_id", id, "error", err)
	}
	for _, id := range movies {
		if err := ctx.Err(); err != nil {
			return lookups, err
		}
		if !budget() {
			break
		}
		votes, found, err := finder.MovieVotes(ctx, id)
		if err == nil && found {
			err = s.store.SetMovieRatingVotes(ctx, id, votes)
		}
		if err != nil {
			warn("movie", id, err)
		}
	}
	for _, id := range shows {
		if err := ctx.Err(); err != nil {
			return lookups, err
		}
		if !budget() {
			break
		}
		_, votes, found, err := finder.ShowVotes(ctx, id)
		if err == nil && found {
			err = s.store.SetShowRatingVotes(ctx, id, votes)
		}
		if err != nil {
			warn("show", id, err)
		}
	}
	for _, se := range seasons {
		if err := ctx.Err(); err != nil {
			return lookups, err
		}
		if !budget() {
			break
		}
		votes, err := finder.SeasonEpisodeVotes(ctx, se.ShowTMDBID, se.Season)
		if err == nil {
			err = s.store.SetSeasonRatingVotes(ctx, se.ShowTMDBID, se.Season, votes)
		}
		if err != nil {
			warn("season", se.ShowTMDBID, err)
		}
	}
	s.logger.Info("backfilled rating vote counts", "movies", len(movies), "shows", len(shows), "seasons", len(seasons),
		"lookups", lookups, "failed", failed, "capped", capped)
	if failed > 0 || capped {
		return lookups, nil
	}
	return lookups, s.store.SetSetting(ctx, ratingVotesBackfillKey, "1")
}
