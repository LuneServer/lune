package library

import (
	"context"
	"encoding/json"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// SeriesShown holds the editable series fields as derived from a series' episodes: what series
// detail shows for every field that isn't locked, and what locking a field as it is keeps.
type SeriesShown struct {
	OriginalTitle string
	Year          *int
	Overview      string
	Tagline       string
	Rating        float64
	RatingVotes   *int
	ContentRating string
	GenresJSON    string
	StudiosJSON   string
	CastJSON      string
	TMDBID        string
}

// ShownSeriesFields derives the series fields from its episodes (in series order). Each comes
// from the first episode that has it, except the overview, which prefers a regular season over
// specials, and the rating, which is the show's own TMDB score or else its best episode's.
func (s *Service) ShownSeriesFields(ctx context.Context, eps []store.EpisodeWithProgress) SeriesShown {
	out := SeriesShown{GenresJSON: "[]", StudiosJSON: "[]", CastJSON: episodesCastJSON(eps)}
	first := func(dst *string, v string) {
		if *dst == "" {
			*dst = v
		}
	}
	var regularOverview, anyOverview string
	for _, ep := range eps {
		it := ep.Item
		first(&out.OriginalTitle, it.OriginalTitle)
		first(&out.Tagline, it.Tagline)
		first(&out.ContentRating, it.ContentRating)
		first(&out.TMDBID, it.TMDBID)
		if it.SeasonNumber == nil || *it.SeasonNumber > 0 {
			first(&regularOverview, it.Overview)
		}
		first(&anyOverview, it.Overview)
		if out.Year == nil {
			out.Year = it.Year
		}
		if it.Rating > out.Rating {
			out.Rating, out.RatingVotes = it.Rating, it.RatingVotes
		}
		if out.GenresJSON == "[]" && jsonListHasEntries[string](it.GenresJSON) {
			out.GenresJSON = it.GenresJSON
		}
		if out.StudiosJSON == "[]" && jsonListHasEntries[string](it.StudiosJSON) {
			out.StudiosJSON = it.StudiosJSON
		}
	}
	out.Overview = regularOverview
	first(&out.Overview, anyOverview)
	if s.store != nil {
		if rating, votes, err := s.store.GetShowRating(ctx, out.TMDBID); err == nil && rating > 0 {
			out.Rating, out.RatingVotes = rating, votes
		}
	}
	return out
}

// episodesCastJSON is the cast series detail shows: the first episode's non-empty cast.
func episodesCastJSON(eps []store.EpisodeWithProgress) string {
	for _, ep := range eps {
		if jsonListHasEntries[metadata.CreditPerson](ep.Item.CastJSON) {
			return ep.Item.CastJSON
		}
	}
	return "[]"
}

func jsonListHasEntries[T any](raw string) bool {
	if raw == "" || raw == "[]" {
		return false
	}
	var list []T
	_ = json.Unmarshal([]byte(raw), &list)
	return len(list) > 0
}

// keepShownValue copies a field's shown value onto the override, for a field locked as it is.
// The title and the images aren't here: the title is the series' own, and images are only
// locked together with their file.
func keepShownValue(o *store.SeriesOverride, field string, shown SeriesShown) {
	switch field {
	case FieldOriginalTitle:
		o.OriginalTitle = shown.OriginalTitle
	case FieldYear:
		o.Year = shown.Year
	case FieldOverview:
		o.Overview = shown.Overview
	case FieldTagline:
		o.Tagline = shown.Tagline
	case FieldRating:
		o.Rating = shown.Rating
	case FieldContentRating:
		o.ContentRating = shown.ContentRating
	case FieldGenres:
		o.GenresJSON = shown.GenresJSON
	case FieldStudios:
		o.StudiosJSON = shown.StudiosJSON
	case FieldCast:
		o.CastJSON = shown.CastJSON
	}
}
