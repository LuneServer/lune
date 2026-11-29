package metadata

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// PersonPhotoFinder finds TMDB headshots for cast members an admin typed in by hand.
type PersonPhotoFinder interface {
	// FindPersonPhotos returns a TMDB profile path (e.g. "/abc.jpg") for each name it can
	// match exactly (case and spacing aside), keyed by the name as given. People in the title's
	// own TMDB credits (mediaType "movie" or "tv" plus tmdbID, both optional) win over a general
	// person search; names it cannot match are left out.
	FindPersonPhotos(ctx context.Context, names []string, mediaType, tmdbID string) (map[string]string, error)
}

// maxPersonSearches bounds the TMDB person searches one cast edit may run.
const maxPersonSearches = 20

func normPersonName(s string) string {
	return strings.Join(strings.Fields(strings.ToLower(s)), " ")
}

// FindPersonPhotos implements PersonPhotoFinder.
func (c *TMDBClient) FindPersonPhotos(ctx context.Context, names []string, mediaType, tmdbID string) (map[string]string, error) {
	out := make(map[string]string, len(names))
	if c == nil || len(names) == 0 {
		return out, nil
	}
	// 1. The title's own credits (TV: every season's cast via aggregate_credits).
	credited := map[string]string{}
	if id, err := strconv.Atoi(strings.TrimSpace(tmdbID)); err == nil && id > 0 && (mediaType == "movie" || mediaType == "tv") {
		endpoint := fmt.Sprintf("/movie/%d/credits", id)
		if mediaType == "tv" {
			endpoint = fmt.Sprintf("/tv/%d/aggregate_credits", id)
		}
		var credits struct {
			Cast []struct {
				Name        string `json:"name"`
				ProfilePath string `json:"profile_path"`
			} `json:"cast"`
			Crew []struct {
				Name        string `json:"name"`
				ProfilePath string `json:"profile_path"`
			} `json:"crew"`
		}
		if err := c.getJSON(ctx, endpoint, url.Values{}, &credits); err != nil && !errors.Is(err, errTMDBNotFound) {
			return out, err
		}
		for _, p := range credits.Cast {
			if p.ProfilePath != "" {
				credited[normPersonName(p.Name)] = p.ProfilePath
			}
		}
		for _, p := range credits.Crew {
			if k := normPersonName(p.Name); p.ProfilePath != "" && credited[k] == "" {
				credited[k] = p.ProfilePath
			}
		}
	}

	// 2. Everyone else: TMDB person search, taking the most popular person (results come back by
	// popularity) whose name matches exactly and who has a photo. A looser match could put a
	// stranger's face on a home video's "Grandma Ruth", so anything else gets no photo.
	searches := 0
	for _, name := range names {
		key := normPersonName(name)
		if key == "" {
			continue
		}
		if p := credited[key]; p != "" {
			out[name] = p
			continue
		}
		if searches >= maxPersonSearches || ctx.Err() != nil {
			continue
		}
		searches++
		var res struct {
			Results []struct {
				Name        string `json:"name"`
				ProfilePath string `json:"profile_path"`
			} `json:"results"`
		}
		q := url.Values{}
		q.Set("query", strings.TrimSpace(name))
		q.Set("include_adult", "false")
		if err := c.getJSON(ctx, "/search/person", q, &res); err != nil {
			if errors.Is(err, errTMDBNotFound) {
				continue
			}
			return out, err
		}
		for _, r := range res.Results {
			if r.ProfilePath != "" && normPersonName(r.Name) == key {
				out[name] = r.ProfilePath
				break
			}
		}
	}
	// Only keep paths the photo endpoint can serve.
	for name, p := range out {
		if !isSafeArtFilename(strings.TrimPrefix(p, "/")) {
			delete(out, name)
		}
	}
	return out, nil
}
