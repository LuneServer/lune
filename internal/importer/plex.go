package importer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/urlredact"
)

const plexPageSize = 500

type plexRootResponse struct {
	MediaContainer struct {
		FriendlyName string `json:"friendlyName"`
		Version      string `json:"version"`
	} `json:"MediaContainer"`
}

type plexSectionsResponse struct {
	MediaContainer struct {
		Directory []struct {
			Key   string `json:"key"`
			Type  string `json:"type"`
			Title string `json:"title"`
		} `json:"Directory"`
	} `json:"MediaContainer"`
}

type plexGUID struct {
	ID string `json:"id"`
}

type plexMetadataItem struct {
	RatingKey            string     `json:"ratingKey"`
	GrandparentRatingKey string     `json:"grandparentRatingKey"`
	Type                 string     `json:"type"`
	Title                string     `json:"title"`
	GrandparentTitle     string     `json:"grandparentTitle"`
	Year                 int        `json:"year"`
	ParentIndex          *int       `json:"parentIndex"`
	Index                *int       `json:"index"`
	ViewCount            int        `json:"viewCount"`
	ViewOffset           int64      `json:"viewOffset"`
	Duration             int64      `json:"duration"`
	LastViewedAt         int64      `json:"lastViewedAt"`
	GUID                 string     `json:"guid"`
	GUIDs                []plexGUID `json:"Guid"`
}

type plexMetadataResponse struct {
	MediaContainer struct {
		TotalSize int                `json:"totalSize"`
		Size      int                `json:"size"`
		Offset    int                `json:"offset"`
		Metadata  []plexMetadataItem `json:"Metadata"`
	} `json:"MediaContainer"`
}

type plexShowInfo struct {
	Title  string
	Year   *int
	TMDBID string
	IMDBID string
}

func testPlex(ctx context.Context, client *http.Client, baseURL, token string) (TestConnectionResult, error) {
	if strings.TrimSpace(token) == "" {
		return TestConnectionResult{}, fmt.Errorf("%w: plex token is required", ErrInvalidInput)
	}

	var root plexRootResponse
	if err := plexGetJSON(ctx, client, baseURL, "/", token, &root); err != nil {
		return TestConnectionResult{}, err
	}

	var sections plexSectionsResponse
	if err := plexGetJSON(ctx, client, baseURL, "/library/sections", token, &sections); err != nil {
		return TestConnectionResult{}, err
	}

	count := 0
	for _, d := range sections.MediaContainer.Directory {
		if d.Type == "movie" || d.Type == "show" {
			count++
		}
	}

	return TestConnectionResult{
		OK:           true,
		Source:       SourcePlex,
		ServerName:   root.MediaContainer.FriendlyName,
		Version:      root.MediaContainer.Version,
		SectionCount: count,
		Message:      fmt.Sprintf("Connected to Plex server %q (%d movie/show sections)", root.MediaContainer.FriendlyName, count),
	}, nil
}

func fetchPlexWatchState(ctx context.Context, client *http.Client, baseURL, token string) ([]WatchStateItem, error) {
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("%w: plex token is required", ErrInvalidInput)
	}

	var sections plexSectionsResponse
	if err := plexGetJSON(ctx, client, baseURL, "/library/sections", token, &sections); err != nil {
		return nil, err
	}

	var items []WatchStateItem
	for _, sec := range sections.MediaContainer.Directory {
		switch sec.Type {
		case "movie":
			movies, err := fetchPlexMetadataAll(ctx, client, baseURL, fmt.Sprintf("/library/sections/%s/all?includeGuids=1", url.PathEscape(sec.Key)), token)
			if err != nil {
				return nil, err
			}
			for _, m := range movies {
				if m.ViewCount <= 0 && m.ViewOffset <= 0 {
					continue
				}
				tmdbID, imdbID := parsePlexGUIDs(m.GUIDs, m.GUID)
				entry := WatchStateItem{
					Kind:       "movie",
					Title:      strings.TrimSpace(m.Title),
					TMDBID:     tmdbID,
					IMDBID:     imdbID,
					PositionMS: max(int64(0), m.ViewOffset),
					DurationMS: max(int64(0), m.Duration),
					Completed:  m.ViewCount > 0,
					PlayCount:  max(0, m.ViewCount),
				}
				if m.Year > 0 {
					y := m.Year
					entry.Year = &y
				}
				if m.LastViewedAt > 0 {
					t := time.Unix(m.LastViewedAt, 0).UTC()
					entry.LastPlayedAt = &t
				}
				items = append(items, entry)
			}

		case "show":
			// First load shows (type=2) so episodes inherit show-level TMDB/IMDb IDs.
			shows, err := fetchPlexMetadataAll(ctx, client, baseURL, fmt.Sprintf("/library/sections/%s/all?type=2&includeGuids=1", url.PathEscape(sec.Key)), token)
			if err != nil {
				return nil, err
			}
			showByKey := make(map[string]plexShowInfo, len(shows))
			for _, s := range shows {
				tmdbID, imdbID := parsePlexGUIDs(s.GUIDs, s.GUID)
				info := plexShowInfo{
					Title:  strings.TrimSpace(s.Title),
					TMDBID: tmdbID,
					IMDBID: imdbID,
				}
				if s.Year > 0 {
					y := s.Year
					info.Year = &y
				}
				showByKey[s.RatingKey] = info
			}

			episodes, err := fetchPlexMetadataAll(ctx, client, baseURL, fmt.Sprintf("/library/sections/%s/all?type=4&includeGuids=1", url.PathEscape(sec.Key)), token)
			if err != nil {
				return nil, err
			}
			for _, ep := range episodes {
				if ep.ViewCount <= 0 && ep.ViewOffset <= 0 {
					continue
				}
				epTMDB, epIMDB := parsePlexGUIDs(ep.GUIDs, ep.GUID)
				show := showByKey[ep.GrandparentRatingKey]
				seriesTitle := strings.TrimSpace(ep.GrandparentTitle)
				if seriesTitle == "" {
					seriesTitle = show.Title
				}
				entry := WatchStateItem{
					Kind:          "episode",
					Title:         strings.TrimSpace(ep.Title),
					SeriesTitle:   seriesTitle,
					SeasonNumber:  ep.ParentIndex,
					EpisodeNumber: ep.Index,
					TMDBID:        show.TMDBID,
					IMDBID:        show.IMDBID,
					EpisodeTMDBID: epTMDB,
					EpisodeIMDBID: epIMDB,
					PositionMS:    max(int64(0), ep.ViewOffset),
					DurationMS:    max(int64(0), ep.Duration),
					Completed:     ep.ViewCount > 0,
					PlayCount:     max(0, ep.ViewCount),
				}
				if ep.Year > 0 {
					y := ep.Year
					entry.Year = &y
				} else if show.Year != nil {
					y := *show.Year
					entry.Year = &y
				}
				if ep.LastViewedAt > 0 {
					t := time.Unix(ep.LastViewedAt, 0).UTC()
					entry.LastPlayedAt = &t
				}
				items = append(items, entry)
			}
		}
	}

	return items, nil
}

func fetchPlexMetadataAll(ctx context.Context, client *http.Client, baseURL, pathWithQuery, token string) ([]plexMetadataItem, error) {
	var all []plexMetadataItem
	start := 0
	for {
		sep := "?"
		if strings.Contains(pathWithQuery, "?") {
			sep = "&"
		}
		pagedPath := fmt.Sprintf("%s%sX-Plex-Container-Start=%d&X-Plex-Container-Size=%d", pathWithQuery, sep, start, plexPageSize)
		var resp plexMetadataResponse
		if err := plexGetJSON(ctx, client, baseURL, pagedPath, token, &resp); err != nil {
			return nil, err
		}
		batch := resp.MediaContainer.Metadata
		all = append(all, batch...)

		total := resp.MediaContainer.TotalSize
		if len(batch) == 0 || total <= 0 || len(all) >= total {
			break
		}
		start += len(batch)
	}
	return all, nil
}

func plexGetJSON(ctx context.Context, client *http.Client, baseURL, path, token string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+path, nil)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidInput, urlredact.Query(err))
	}
	req.Header.Set("X-Plex-Token", token)
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrAddressNotAllowed) {
			return fmt.Errorf("%w: %v", ErrInvalidInput, ErrAddressNotAllowed)
		}
		return fmt.Errorf("%w: plex request failed: %v", ErrUpstream, urlredact.Query(err))
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("%w: plex rejected token (HTTP %d)", ErrUpstreamAuth, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("%w: plex returned HTTP %d", ErrUpstream, resp.StatusCode)
	}

	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<20)).Decode(dst); err != nil {
		return fmt.Errorf("%w: failed to decode plex response: %v", ErrUpstream, err)
	}
	return nil
}

// parsePlexGUIDs extracts TMDB and IMDb identifiers from Plex's Guid array and legacy guid string.
func parsePlexGUIDs(guids []plexGUID, legacyGUID string) (tmdbID, imdbID string) {
	inspect := func(raw string) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return
		}
		// Strip query string (e.g. "?lang=en").
		if idx := strings.IndexByte(raw, '?'); idx >= 0 {
			raw = raw[:idx]
		}
		lower := strings.ToLower(raw)

		if tmdbID == "" {
			for _, prefix := range []string{"tmdb://", "themoviedb://", "com.plexapp.agents.themoviedb://"} {
				if strings.HasPrefix(lower, prefix) {
					val := strings.TrimSpace(raw[len(prefix):])
					// Handle legacy episode paths like "1396/1/2" by taking the leading numeric ID.
					if slash := strings.IndexByte(val, '/'); slash >= 0 {
						val = val[:slash]
					}
					if _, err := strconv.Atoi(val); err == nil && val != "" {
						tmdbID = val
					}
					break
				}
			}
		}

		if imdbID == "" {
			for _, prefix := range []string{"imdb://", "com.plexapp.agents.imdb://"} {
				if strings.HasPrefix(lower, prefix) {
					val := strings.TrimSpace(raw[len(prefix):])
					if slash := strings.IndexByte(val, '/'); slash >= 0 {
						val = val[:slash]
					}
					valLower := strings.ToLower(val)
					if strings.HasPrefix(valLower, "tt") && len(valLower) > 2 {
						imdbID = valLower
					}
					break
				}
			}
		}
	}

	for _, g := range guids {
		inspect(g.ID)
	}
	if tmdbID == "" || imdbID == "" {
		inspect(legacyGUID)
	}
	return tmdbID, imdbID
}
