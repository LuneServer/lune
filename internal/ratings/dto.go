package ratings

import "github.com/LuneServer/lune/internal/store"

// ExternalRatingsDTO holds cached third-party ratings attached to movies, series, playback
// cards and Requests Discover results. It lives here (not in internal/api) so packages whose
// structs are returned as API bodies directly, such as internal/requests, share one schema.
type ExternalRatingsDTO struct {
	IMDb              *float64 `json:"imdb,omitempty"`
	IMDbVotes         *int     `json:"imdb_votes,omitempty"`
	RTCritic          *int     `json:"rt_critic,omitempty"`
	RTCriticCertified bool     `json:"rt_critic_certified,omitempty"`
	RTAudience        *int     `json:"rt_audience,omitempty"`
	Metacritic        *int     `json:"metacritic,omitempty"`
}

// SourceScore is a title's score from one external rating source on a 0-10 scale (percentage
// sources divided by 10), as the library's rating filter and sort read it (store
// externalScoreColumns). ok is false when the title has no such score (zero counts as none)
// or source is not external ("tmdb" lives on the title itself). Filters and sorts are strict:
// there is no TMDB fallback; that is a client-side display rule only.
func SourceScore(source string, er *ExternalRatingsDTO) (float64, bool) {
	if er == nil {
		return 0, false
	}
	var v float64
	switch {
	case source == "imdb" && er.IMDb != nil:
		v = *er.IMDb
	case source == "rt_critic" && er.RTCritic != nil:
		v = float64(*er.RTCritic) / 10
	case source == "rt_audience" && er.RTAudience != nil:
		v = float64(*er.RTAudience) / 10
	case source == "metacritic" && er.Metacritic != nil:
		v = float64(*er.Metacritic) / 10
	}
	return v, v > 0
}

// NewExternalRatingsDTO maps a cached rating row to its DTO, or nil when it holds no score.
func NewExternalRatingsDTO(r store.ExternalRating) *ExternalRatingsDTO {
	if r.IMDbRating == nil && r.RTCritic == nil && r.RTAudience == nil && r.Metacritic == nil {
		return nil
	}
	return &ExternalRatingsDTO{
		IMDb:              r.IMDbRating,
		IMDbVotes:         r.IMDbVotes,
		RTCritic:          r.RTCritic,
		RTCriticCertified: r.RTCriticCertified,
		RTAudience:        r.RTAudience,
		Metacritic:        r.Metacritic,
	}
}
