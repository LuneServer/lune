package segments

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/urlredact"
)

// DefaultTheIntroDBBaseURL is the public TheIntroDB v4 API (https://theintrodb.org). Reads need
// no API key.
const DefaultTheIntroDBBaseURL = "https://api.theintrodb.org/v4"

// theIntroDBVersionWindowMS is how far TheIntroDB's chosen release group may be from the local
// file's duration. TheIntroDB itself only matches a `duration_ms` within 5 minutes and otherwise
// falls back to its most-submitted cut, which is then a different release from ours.
const theIntroDBVersionWindowMS = 5 * 60 * 1000

// TheIntroDBTimestamp is one timed span in a TheIntroDB `GET /media` response. A nil start means
// the start of the media and a nil end the end of it.
type TheIntroDBTimestamp struct {
	StartMS *int64 `json:"start_ms"`
	EndMS   *int64 `json:"end_ms"`
}

// TheIntroDBResponse is the part of TheIntroDB's `MediaResponse` that Lune uses. Each kind holds
// any number of spans (a cold open and a mid-episode title card are two intros); a kind nobody
// has timed is omitted. It is also the cached payload, so an empty value is a cached miss.
type TheIntroDBResponse struct {
	GroupDurationMS int64                 `json:"group_duration_ms,omitempty"`
	Intro           []TheIntroDBTimestamp `json:"intro,omitempty"`
	Recap           []TheIntroDBTimestamp `json:"recap,omitempty"`
	Credits         []TheIntroDBTimestamp `json:"credits,omitempty"`
	Preview         []TheIntroDBTimestamp `json:"preview,omitempty"`
}

// TheIntroDBClient is a minimal read-only TheIntroDB API client and segment Provider.
type TheIntroDBClient struct {
	BaseURL   string
	HTTP      *http.Client
	UserAgent string
}

// NewTheIntroDBClient returns a client for the public TheIntroDB API.
func NewTheIntroDBClient(userAgent string) *TheIntroDBClient {
	return &TheIntroDBClient{
		BaseURL:   DefaultTheIntroDBBaseURL,
		HTTP:      &http.Client{Timeout: fetchTimeout},
		UserAgent: userAgent,
	}
}

// theIntroDBQuery addresses a title on TheIntroDB. The series/movie TMDB ID is preferred: Lune's
// season/episode numbers are TMDB's, and TheIntroDB maps a `tmdb_id` request from TMDB numbering
// into its own (TVDB) order. The IMDb ID is the fallback.
type theIntroDBQuery struct {
	param, id       string
	season, episode int
	isEpisode       bool
	durationMS      int64
}

func theIntroDBQueryFor(item store.MediaItem) (theIntroDBQuery, bool) {
	var q theIntroDBQuery
	if tmdb := strings.TrimSpace(item.TMDBID); tmdb != "" {
		if n, err := strconv.ParseInt(tmdb, 10, 64); err == nil && n > 0 {
			q.param, q.id = "tmdb_id", strconv.FormatInt(n, 10)
		}
	}
	if q.param == "" {
		imdb := strings.ToLower(strings.TrimSpace(item.IMDBID))
		if !imdbIDPattern.MatchString(imdb) {
			return theIntroDBQuery{}, false
		}
		q.param, q.id = "imdb_id", imdb
	}
	switch item.Kind {
	case "movie":
	case "episode":
		if item.SeasonNumber == nil || item.EpisodeNumber == nil || *item.SeasonNumber < 0 || *item.EpisodeNumber <= 0 {
			return theIntroDBQuery{}, false
		}
		q.isEpisode, q.season, q.episode = true, *item.SeasonNumber, *item.EpisodeNumber
	default:
		return theIntroDBQuery{}, false
	}
	q.durationMS = max(item.DurationMS, 0)
	return q, true
}

// Source implements Provider.
func (c *TheIntroDBClient) Source() string { return SourceTheIntroDB }

// Key implements Provider. The duration is part of the key (to the minute) because it picks the
// release version: two files of one episode with different cuts get their own lookups.
func (c *TheIntroDBClient) Key(item store.MediaItem) (string, bool) {
	q, ok := theIntroDBQueryFor(item)
	if !ok {
		return "", false
	}
	minutes := (q.durationMS + 30_000) / 60_000
	if q.isEpisode {
		return fmt.Sprintf("theintrodb:%s:%s:%d:%d:%dm", q.param, q.id, q.season, q.episode, minutes), true
	}
	return fmt.Sprintf("theintrodb:%s:%s:movie:%dm", q.param, q.id, minutes), true
}

// Fetch implements Provider. "Nothing submitted yet" and "no such episode" (404, 400) are cached
// misses, not errors; any other failure (429, 5xx, network) is an error so the key backs off.
func (c *TheIntroDBClient) Fetch(ctx context.Context, item store.MediaItem) (string, error) {
	q, ok := theIntroDBQueryFor(item)
	if !ok {
		return "", fmt.Errorf("theintrodb: item %s cannot be looked up", item.ID)
	}
	resp, err := c.Media(ctx, q)
	if err != nil {
		return "", err
	}
	// details=true reports the release group TheIntroDB picked. When it is not within its own
	// matching window of our file, it fell back to another cut, so its timestamps don't apply.
	if q.durationMS > 0 && resp.GroupDurationMS > 0 && absInt64(resp.GroupDurationMS-q.durationMS) > theIntroDBVersionWindowMS {
		resp = TheIntroDBResponse{GroupDurationMS: resp.GroupDurationMS}
	}
	payload, err := json.Marshal(resp)
	if err != nil {
		return "", err
	}
	return string(payload), nil
}

// Decode implements Provider.
func (c *TheIntroDBClient) Decode(payload string) ([]Timestamp, error) {
	var resp TheIntroDBResponse
	if err := json.Unmarshal([]byte(payload), &resp); err != nil {
		return nil, err
	}
	var out []Timestamp
	add := func(kind string, spans []TheIntroDBTimestamp) {
		for _, s := range spans {
			var start int64
			if s.StartMS != nil {
				start = *s.StartMS
			}
			out = append(out, Timestamp{Kind: kind, StartMS: start, EndMS: s.EndMS})
		}
	}
	add(KindRecap, resp.Recap)
	add(KindIntro, resp.Intro)
	add(KindOutro, resp.Credits)
	add(KindPreview, resp.Preview)
	return out, nil
}

// Media fetches the grouped timestamps for one title.
func (c *TheIntroDBClient) Media(ctx context.Context, q theIntroDBQuery) (TheIntroDBResponse, error) {
	params := url.Values{}
	params.Set(q.param, q.id)
	if q.isEpisode {
		params.Set("season", strconv.Itoa(q.season))
		params.Set("episode", strconv.Itoa(q.episode))
	}
	if q.durationMS > 0 {
		params.Set("duration_ms", strconv.FormatInt(q.durationMS, 10))
	}
	params.Set("details", "true")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(c.BaseURL, "/")+"/media?"+params.Encode(), nil)
	if err != nil {
		return TheIntroDBResponse{}, urlredact.Query(err)
	}
	req.Header.Set("Accept", "application/json")
	if c.UserAgent != "" {
		req.Header.Set("User-Agent", c.UserAgent)
	}
	httpClient := c.HTTP
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 10 * time.Second}
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return TheIntroDBResponse{}, urlredact.Query(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	if err != nil {
		return TheIntroDBResponse{}, err
	}
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound, http.StatusBadRequest:
		// 404 is no_submissions / episode_not_found / media_not_found; 400 is an episode TVDB
		// doesn't have or an ID it rejects. Neither changes on a retry: cache the miss.
		return TheIntroDBResponse{}, nil
	default:
		return TheIntroDBResponse{}, fmt.Errorf("theintrodb: HTTP %d", resp.StatusCode)
	}
	var out TheIntroDBResponse
	if err := json.Unmarshal(body, &out); err != nil {
		return TheIntroDBResponse{}, fmt.Errorf("theintrodb: decode: %w", err)
	}
	return out, nil
}

func absInt64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
