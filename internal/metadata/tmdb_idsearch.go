package metadata

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// errTMDBNotFound wraps TMDB API 404 responses (unknown IDs).
var errTMDBNotFound = errors.New("tmdb resource not found")

// ErrIDKindMismatch means the ID typed into an Identify search belongs to the
// other kind of title (a TV show's ID while identifying a movie, or the
// reverse). Its message is meant for the admin.
var ErrIDKindMismatch = errors.New("id belongs to a different kind of title")

// IDQueryType says how SearchMetadata reads a query.
type IDQueryType string

const (
	// IDQueryTitle is an ordinary title search.
	IDQueryTitle IDQueryType = "title"
	// IDQueryTMDB is an explicit TMDB ID: "tmdb:603", "tmdb-603",
	// "{tmdbid-603}" or a themoviedb.org link.
	IDQueryTMDB IDQueryType = "tmdb_id"
	// IDQueryIMDb is an IMDb ID ("tt0133093") or an imdb.com title link.
	IDQueryIMDb IDQueryType = "imdb_id"
	// IDQueryNumber is a bare number: it may be a TMDB ID or a title such as
	// "1917", so both are searched.
	IDQueryNumber IDQueryType = "number"
)

// IDQuery is a parsed Identify search query.
type IDQuery struct {
	Type IDQueryType
	// ID is the TMDB number or the lower-case IMDb "tt" ID.
	ID string
	// URLKind is "movie" or "tv" when a themoviedb.org link names it.
	URLKind string
}

var (
	imdbIDPattern     = regexp.MustCompile(`(?i)^tt\d{7,10}$`)
	imdbURLPattern    = regexp.MustCompile(`(?i)^(?:https?://)?(?:[a-z]+\.)?imdb\.com/(?:[a-z]{2}/)?title/(tt\d{7,10})(?:[/?#].*)?$`)
	tmdbURLPattern    = regexp.MustCompile(`(?i)^(?:https?://)?(?:www\.)?themoviedb\.org/(?:[a-z]{2}(?:-[a-z]{2})?/)?(movie|tv)/(\d{1,9})(?:-[^/?#]*)?(?:[/?#].*)?$`)
	tmdbPrefixPattern = regexp.MustCompile(`(?i)^[\[{(]?\s*tmdb(?:id)?\s*[:=\-]\s*(\d{1,9})\s*[\]})]?$`)
	bareNumberPattern = regexp.MustCompile(`^\d{1,9}$`)
)

// ParseIDQuery recognises TMDB and IMDb IDs and links in an Identify search
// query. Anything else is a title search.
func ParseIDQuery(query string) IDQuery {
	q := strings.TrimSpace(query)
	switch {
	case imdbIDPattern.MatchString(q):
		return IDQuery{Type: IDQueryIMDb, ID: strings.ToLower(q)}
	case imdbURLPattern.MatchString(q):
		return IDQuery{Type: IDQueryIMDb, ID: strings.ToLower(imdbURLPattern.FindStringSubmatch(q)[1])}
	case tmdbURLPattern.MatchString(q):
		m := tmdbURLPattern.FindStringSubmatch(q)
		if id := normalizeNumericID(m[2]); id != "" {
			return IDQuery{Type: IDQueryTMDB, ID: id, URLKind: strings.ToLower(m[1])}
		}
	case tmdbPrefixPattern.MatchString(q):
		if id := normalizeNumericID(tmdbPrefixPattern.FindStringSubmatch(q)[1]); id != "" {
			return IDQuery{Type: IDQueryTMDB, ID: id}
		}
	case bareNumberPattern.MatchString(q):
		if id := normalizeNumericID(q); id != "" {
			return IDQuery{Type: IDQueryNumber, ID: id}
		}
	}
	return IDQuery{Type: IDQueryTitle}
}

func normalizeNumericID(s string) string {
	n, err := strconv.Atoi(s)
	if err != nil || n <= 0 {
		return ""
	}
	return strconv.Itoa(n)
}

func isTVSearchKind(kind string) bool {
	return strings.EqualFold(kind, "tv") || strings.EqualFold(kind, "series") || strings.EqualFold(kind, "episode")
}

func kindNoun(isTV bool) string {
	if isTV {
		return "TV show"
	}
	return "movie"
}

// lookupByID resolves an explicit TMDB or IMDb ID to at most one candidate.
// An unknown ID returns no results; an ID for the other kind of title
// returns ErrIDKindMismatch.
func (c *TMDBClient) lookupByID(ctx context.Context, isTV bool, idq IDQuery) ([]MetadataSearchResult, error) {
	if idq.Type == IDQueryIMDb {
		return c.lookupIMDbID(ctx, isTV, idq.ID)
	}
	if idq.URLKind != "" && (idq.URLKind == "tv") != isTV {
		return nil, fmt.Errorf("%w: that TMDB link is for a %s, but this is a %s", ErrIDKindMismatch, kindNoun(!isTV), kindNoun(isTV))
	}
	res, found, err := c.fetchCandidate(ctx, isTV, idq.ID)
	if err != nil || !found {
		return []MetadataSearchResult{}, err
	}
	return []MetadataSearchResult{res}, nil
}

// searchNumber handles a bare number, which may be a TMDB ID or a title
// ("1917", "300"). Both are searched. The ID match comes first unless a
// title result is literally that number, so opening Identify on "1917"
// still lists the film titled 1917 first.
func (c *TMDBClient) searchNumber(ctx context.Context, isTV bool, query string, year *int, id string) ([]MetadataSearchResult, error) {
	titles, titleErr := c.searchTitle(ctx, isTV, query, year)
	idRes, found, idErr := c.fetchCandidate(ctx, isTV, id)
	if titleErr != nil && (idErr != nil || !found) {
		return nil, titleErr
	}
	if !found {
		if titles == nil {
			titles = []MetadataSearchResult{}
		}
		return titles, nil
	}

	exactTitle := false
	rest := make([]MetadataSearchResult, 0, len(titles))
	for _, t := range titles {
		if t.TMDBID == idRes.TMDBID {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(t.Title), query) {
			exactTitle = true
		}
		rest = append(rest, t)
	}
	out := make([]MetadataSearchResult, 0, len(rest)+1)
	if exactTitle {
		out = append(out, rest...)
		out = append(out, idRes)
	} else {
		out = append(out, idRes)
		out = append(out, rest...)
	}
	if len(out) > 12 {
		out = out[:12]
	}
	return out, nil
}

// lookupIMDbID resolves an IMDb ID through TMDB's /find endpoint. When
// identifying a show, an episode's IMDb ID resolves to its show.
func (c *TMDBClient) lookupIMDbID(ctx context.Context, isTV bool, imdbID string) ([]MetadataSearchResult, error) {
	var found struct {
		MovieResults []struct {
			ID int `json:"id"`
		} `json:"movie_results"`
		TVResults []struct {
			ID int `json:"id"`
		} `json:"tv_results"`
		TVEpisodeResults []struct {
			ShowID int `json:"show_id"`
		} `json:"tv_episode_results"`
	}
	q := url.Values{"external_source": {"imdb_id"}}
	if err := c.getJSON(ctx, "/find/"+imdbID, q, &found); err != nil {
		if errors.Is(err, errTMDBNotFound) {
			return []MetadataSearchResult{}, nil
		}
		return nil, err
	}

	tmdbID := 0
	otherKind := false
	if isTV {
		switch {
		case len(found.TVResults) > 0:
			tmdbID = found.TVResults[0].ID
		case len(found.TVEpisodeResults) > 0:
			tmdbID = found.TVEpisodeResults[0].ShowID
		default:
			otherKind = len(found.MovieResults) > 0
		}
	} else {
		if len(found.MovieResults) > 0 {
			tmdbID = found.MovieResults[0].ID
		} else {
			otherKind = len(found.TVResults) > 0 || len(found.TVEpisodeResults) > 0
		}
	}
	if tmdbID <= 0 {
		if otherKind {
			return nil, fmt.Errorf("%w: IMDb ID %s is for a %s, but this is a %s", ErrIDKindMismatch, imdbID, kindNoun(!isTV), kindNoun(isTV))
		}
		return []MetadataSearchResult{}, nil
	}
	res, ok, err := c.fetchCandidate(ctx, isTV, strconv.Itoa(tmdbID))
	if err != nil || !ok {
		return []MetadataSearchResult{}, err
	}
	return []MetadataSearchResult{res}, nil
}

// fetchCandidate loads one movie or TV show by TMDB ID as a search
// candidate. found is false when TMDB has no title with that ID.
func (c *TMDBClient) fetchCandidate(ctx context.Context, isTV bool, tmdbID string) (MetadataSearchResult, bool, error) {
	var detail struct {
		ID            int     `json:"id"`
		Title         string  `json:"title"`
		OriginalTitle string  `json:"original_title"`
		Name          string  `json:"name"`
		OriginalName  string  `json:"original_name"`
		ReleaseDate   string  `json:"release_date"`
		FirstAirDate  string  `json:"first_air_date"`
		Overview      string  `json:"overview"`
		PosterPath    string  `json:"poster_path"`
		VoteAverage   float64 `json:"vote_average"`
	}
	endpoint := "/movie/" + tmdbID
	kind := "movie"
	if isTV {
		endpoint = "/tv/" + tmdbID
		kind = "tv"
	}
	if err := c.getJSON(ctx, endpoint, nil, &detail); err != nil {
		if errors.Is(err, errTMDBNotFound) {
			return MetadataSearchResult{}, false, nil
		}
		return MetadataSearchResult{}, false, err
	}
	if detail.ID <= 0 {
		return MetadataSearchResult{}, false, nil
	}

	title := strings.TrimSpace(detail.Title)
	orig := strings.TrimSpace(detail.OriginalTitle)
	dateStr := strings.TrimSpace(detail.ReleaseDate)
	if isTV {
		title = strings.TrimSpace(detail.Name)
		orig = strings.TrimSpace(detail.OriginalName)
		dateStr = strings.TrimSpace(detail.FirstAirDate)
	}
	if strings.EqualFold(orig, title) {
		orig = ""
	}
	var yr *int
	if len(dateStr) >= 4 {
		if y, err := strconv.Atoi(dateStr[:4]); err == nil && y > 1880 {
			yr = &y
		}
	}
	posterURL := ""
	if strings.HasPrefix(detail.PosterPath, "/") {
		posterURL = c.imageBase + "/w342" + detail.PosterPath
	}
	return MetadataSearchResult{
		TMDBID:        strconv.Itoa(detail.ID),
		Kind:          kind,
		Title:         title,
		OriginalTitle: orig,
		Year:          yr,
		Overview:      strings.TrimSpace(detail.Overview),
		PosterURL:     posterURL,
		Rating:        detail.VoteAverage,
		IDMatch:       true,
	}, true, nil
}
