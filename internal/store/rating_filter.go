package store

import "slices"

// PrimaryRatingSource is the source rating filters and sorting use: the first source, in
// display order, that the user selected and the server offers. TMDB when there is none.
func PrimaryRatingSource(selected, available []string) string {
	for _, src := range ValidRatingSources {
		if slices.Contains(selected, src) && slices.Contains(available, src) {
			return src
		}
	}
	return "tmdb"
}

// externalScoreColumns maps a rating source to its external_ratings value on a 0-10 scale.
var externalScoreColumns = map[string]string{
	"imdb":        "er.imdb_rating",
	"rt_critic":   "er.rt_critic / 10.0",
	"rt_audience": "er.rt_audience / 10.0",
	"metacritic":  "er.metacritic / 10.0",
}

// externalScoreSQL is a subquery for the source's score on a media_items row aliased m, with
// the lookup key built as ExternalRatingKey does (an episode counts only its own IMDb ID).
// keyKind is "tv" to score the row's series, else "movie" to score the row itself. It is
// empty for TMDB, whose score lives on the item.
func externalScoreSQL(source, keyKind string) string {
	column, ok := externalScoreColumns[source]
	if !ok {
		return ""
	}
	byTitle := `WHEN TRIM(m.imdb_id) != '' THEN 'imdb:' || LOWER(TRIM(m.imdb_id)) ` +
		`WHEN TRIM(m.tmdb_id) != '' THEN 'tmdb:` + keyKind + `:' || TRIM(m.tmdb_id)`
	if keyKind == "movie" {
		byTitle = `WHEN m.kind = 'episode' THEN 'imdb:' || NULLIF(LOWER(TRIM(m.episode_imdb_id)), '') ` + byTitle
	}
	return `(SELECT NULLIF(` + column + `, 0) FROM external_ratings er WHERE er.lookup_key = CASE ` + byTitle + ` END)`
}
