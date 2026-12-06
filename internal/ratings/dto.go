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
