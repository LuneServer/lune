package metadata

import (
	"context"
	"errors"
	"fmt"
	"net/url"
)

func intPtr(v int) *int { return &v }

// RatingVotesFinder looks up the TMDB vote counts behind already-stored TMDB scores, for the
// one-time backfill of items indexed before vote counts were kept. A title TMDB does not have
// is not an error.
type RatingVotesFinder interface {
	// MovieVotes returns a movie's vote count; ok is false when TMDB has no such movie.
	MovieVotes(ctx context.Context, tmdbID string) (votes int, ok bool, err error)
	// ShowVotes returns a show's own score and vote count; ok is false when TMDB has no such show.
	ShowVotes(ctx context.Context, showTMDBID string) (rating float64, votes int, ok bool, err error)
	// SeasonEpisodeVotes returns the vote count of each scored episode of one season, by
	// episode number, from a single season request.
	SeasonEpisodeVotes(ctx context.Context, showTMDBID string, season int) (map[int]int, error)
}

// MovieVotes implements RatingVotesFinder.
func (c *TMDBClient) MovieVotes(ctx context.Context, tmdbID string) (int, bool, error) {
	var detail struct {
		ID        int `json:"id"`
		VoteCount int `json:"vote_count"`
	}
	if err := c.getJSON(ctx, "/movie/"+url.PathEscape(tmdbID), nil, &detail); err != nil {
		if errors.Is(err, errTMDBNotFound) {
			return 0, false, nil
		}
		return 0, false, err
	}
	return detail.VoteCount, detail.ID != 0, nil
}

// ShowVotes implements RatingVotesFinder.
func (c *TMDBClient) ShowVotes(ctx context.Context, showTMDBID string) (float64, int, bool, error) {
	var show struct {
		ID          int     `json:"id"`
		VoteAverage float64 `json:"vote_average"`
		VoteCount   int     `json:"vote_count"`
	}
	if err := c.getJSON(ctx, "/tv/"+url.PathEscape(showTMDBID), nil, &show); err != nil {
		if errors.Is(err, errTMDBNotFound) {
			return 0, 0, false, nil
		}
		return 0, 0, false, err
	}
	return show.VoteAverage, show.VoteCount, show.ID != 0, nil
}

// SeasonEpisodeVotes implements RatingVotesFinder.
func (c *TMDBClient) SeasonEpisodeVotes(ctx context.Context, showTMDBID string, season int) (map[int]int, error) {
	var detail struct {
		Episodes []struct {
			EpisodeNumber int     `json:"episode_number"`
			VoteAverage   float64 `json:"vote_average"`
			VoteCount     int     `json:"vote_count"`
		} `json:"episodes"`
	}
	endpoint := fmt.Sprintf("/tv/%s/season/%d", url.PathEscape(showTMDBID), season)
	if err := c.getJSON(ctx, endpoint, nil, &detail); err != nil {
		if errors.Is(err, errTMDBNotFound) {
			return map[int]int{}, nil
		}
		return nil, err
	}
	out := make(map[int]int, len(detail.Episodes))
	for _, ep := range detail.Episodes {
		if ep.EpisodeNumber > 0 && ep.VoteAverage > 0 {
			out[ep.EpisodeNumber] = ep.VoteCount
		}
	}
	return out, nil
}
