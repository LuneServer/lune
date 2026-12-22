package ratings

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/urlredact"
)

// DefaultMDBListBaseURL is the public MDBList v1 API base URL.
const DefaultMDBListBaseURL = "https://api.mdblist.com"

const (
	mdblistBatchSize   = 50
	mdblistRefreshTTL  = 7 * 24 * time.Hour
	mdblistMaxBodySize = 4 << 20 // 4 MiB safety cap
)

var ErrMDBListRateLimited = errors.New("mdblist rate limit reached")

// MDBListTestResult summarizes the outcome of verifying an MDBList API key.
type MDBListTestResult struct {
	OK           bool   `json:"ok"`
	Message      string `json:"message"`
	DailyLimit   int    `json:"daily_limit,omitempty"`
	RequestsUsed int    `json:"requests_used,omitempty"`
	PatronStatus string `json:"patron_status,omitempty"`
}

type mdblistUserResponse struct {
	APIRequests      int    `json:"api_requests"`
	APIRequestsCount int    `json:"api_requests_count"`
	PatronStatus     string `json:"patron_status"`
	Error            string `json:"error"`
}

type mdblistRatingItem struct {
	Source string   `json:"source"`
	Value  *float64 `json:"value"`
	Score  *float64 `json:"score"`
	Votes  *int     `json:"votes"`
}

type mdblistMediaResponse struct {
	IDs struct {
		IMDb string `json:"imdb"`
		TMDB any    `json:"tmdb"`
	} `json:"ids"`
	Ratings        []mdblistRatingItem `json:"ratings"`
	CertifiedFresh bool                `json:"certified_fresh"`
}

type mdblistSyncResult struct {
	Fetched     int
	RateLimited bool
}

// TestMDBListKey verifies that apiKey is accepted by MDBList's /user endpoint.
func (s *Service) TestMDBListKey(ctx context.Context, apiKey string) (MDBListTestResult, error) {
	key := strings.TrimSpace(apiKey)
	if key == "" || key == maskedAPIKeyValue {
		cfg := s.loadConfig(ctx)
		key = strings.TrimSpace(cfg.MDBListAPIKey)
	}
	if key == "" {
		return MDBListTestResult{OK: false, Message: "No MDBList API key configured"}, nil
	}

	endpoint := fmt.Sprintf("%s/user?apikey=%s", strings.TrimRight(s.mdblistURL, "/"), url.QueryEscape(key))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return MDBListTestResult{}, urlredact.Query(err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "LuneMediaServer/1.0")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return MDBListTestResult{OK: false, Message: fmt.Sprintf("Connection failed: %v", urlredact.Query(err))}, nil
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return MDBListTestResult{OK: false, Message: "Invalid MDBList API key"}, nil
	}
	if resp.StatusCode != http.StatusOK {
		return MDBListTestResult{OK: false, Message: fmt.Sprintf("MDBList returned HTTP %d", resp.StatusCode)}, nil
	}

	var u mdblistUserResponse
	if err := json.Unmarshal(body, &u); err != nil {
		return MDBListTestResult{OK: true, Message: "Connected to MDBList"}, nil
	}
	if u.Error != "" {
		return MDBListTestResult{OK: false, Message: u.Error}, nil
	}
	msg := "Connected to MDBList"
	if u.APIRequests > 0 {
		msg = fmt.Sprintf("Connected to MDBList (%d / %d daily requests used)", u.APIRequestsCount, u.APIRequests)
	}
	return MDBListTestResult{
		OK:           true,
		Message:      msg,
		DailyLimit:   u.APIRequests,
		RequestsUsed: u.APIRequestsCount,
		PatronStatus: u.PatronStatus,
	}, nil
}

// syncMDBList fetches Rotten Tomatoes (critic & audience) and Metacritic ratings for
// catalog items that do not have a fresh MDBList entry.
func (s *Service) syncMDBList(ctx context.Context, apiKey string, targets []store.RatingTarget, force bool) (mdblistSyncResult, error) {
	if strings.TrimSpace(apiKey) == "" || len(targets) == 0 {
		return mdblistSyncResult{}, nil
	}

	// Filter out targets already refreshed within mdblistRefreshTTL unless force is set.
	keys := make([]string, 0, len(targets))
	for _, t := range targets {
		keys = append(keys, t.LookupKey)
	}
	existing, err := s.store.GetExternalRatingsMap(ctx, keys)
	if err != nil {
		return mdblistSyncResult{}, err
	}

	cutoff := time.Now().UTC().Add(-mdblistRefreshTTL)
	var imdbMovies, imdbShows, tmdbMovies, tmdbShows []store.RatingTarget
	for _, t := range targets {
		if t.MediaType == "episode" {
			continue // MDBList scores movies and shows only
		}
		if !force {
			if cur, ok := existing[t.LookupKey]; ok && cur.MDBListUpdatedAt != nil && cur.MDBListUpdatedAt.After(cutoff) {
				continue
			}
		}
		if t.IMDBID != "" {
			if t.MediaType == "show" {
				imdbShows = append(imdbShows, t)
			} else {
				imdbMovies = append(imdbMovies, t)
			}
		} else if t.TMDBID != "" {
			if t.MediaType == "show" {
				tmdbShows = append(tmdbShows, t)
			} else {
				tmdbMovies = append(tmdbMovies, t)
			}
		}
	}

	var total mdblistSyncResult
	groups := []struct {
		provider  string
		mediaType string
		targets   []store.RatingTarget
	}{
		{"imdb", "movie", imdbMovies},
		{"imdb", "show", imdbShows},
		{"tmdb", "movie", tmdbMovies},
		{"tmdb", "show", tmdbShows},
	}

	for _, g := range groups {
		if len(g.targets) == 0 {
			continue
		}
		for start := 0; start < len(g.targets); start += mdblistBatchSize {
			if ctx.Err() != nil {
				return total, ctx.Err()
			}
			end := min(start+mdblistBatchSize, len(g.targets))
			chunk := g.targets[start:end]

			entries, err := s.fetchMDBListBatch(ctx, apiKey, g.provider, g.mediaType, chunk)
			if err != nil {
				if errors.Is(err, ErrMDBListRateLimited) {
					total.RateLimited = true
					return total, nil
				}
				return total, err
			}
			if len(entries) > 0 {
				if err := s.store.UpsertMDBListRatings(ctx, entries); err != nil {
					return total, err
				}
				total.Fetched += len(entries)
			}
		}
	}
	return total, nil
}

func (s *Service) fetchMDBListBatch(ctx context.Context, apiKey, provider, mediaType string, chunk []store.RatingTarget) ([]store.ExternalRating, error) {
	ids := make([]string, 0, len(chunk))
	keyByID := make(map[string]string, len(chunk))
	for _, t := range chunk {
		id := t.IMDBID
		if provider == "tmdb" {
			id = t.TMDBID
		}
		if id == "" {
			continue
		}
		ids = append(ids, id)
		keyByID[strings.ToLower(id)] = t.LookupKey
	}
	if len(ids) == 0 {
		return nil, nil
	}

	payload, err := json.Marshal(struct {
		IDs []string `json:"ids"`
	}{IDs: ids})
	if err != nil {
		return nil, err
	}

	endpoint := fmt.Sprintf("%s/%s/%s?apikey=%s",
		strings.TrimRight(s.mdblistURL, "/"),
		provider,
		mediaType,
		url.QueryEscape(apiKey),
	)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, urlredact.Query(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "LuneMediaServer/1.0")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, urlredact.Query(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, ErrMDBListRateLimited
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, fmt.Errorf("mdblist authentication failed (HTTP %d)", resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("mdblist returned HTTP %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, mdblistMaxBodySize))
	if err != nil {
		return nil, err
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return nil, nil
	}

	var items []mdblistMediaResponse
	if trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &items); err != nil {
			return nil, fmt.Errorf("decode mdblist batch: %w", err)
		}
	} else {
		var single mdblistMediaResponse
		if err := json.Unmarshal(trimmed, &single); err != nil {
			return nil, fmt.Errorf("decode mdblist response: %w", err)
		}
		items = []mdblistMediaResponse{single}
	}

	now := time.Now().UTC()
	out := make([]store.ExternalRating, 0, len(items))
	matchedKeys := make(map[string]struct{}, len(items))
	for _, it := range items {
		lookupKey := resolveMDBListLookupKey(it, provider, keyByID)
		if lookupKey == "" {
			continue
		}
		matchedKeys[lookupKey] = struct{}{}
		entry := parseMDBListMedia(lookupKey, it, now)
		out = append(out, entry)
	}

	// Mark unmatched targets in the chunk as checked so we don't re-query them every day.
	for _, t := range chunk {
		if _, ok := matchedKeys[t.LookupKey]; !ok {
			out = append(out, store.ExternalRating{
				LookupKey:        t.LookupKey,
				MDBListUpdatedAt: &now,
			})
		}
	}
	return out, nil
}

func resolveMDBListLookupKey(it mdblistMediaResponse, provider string, keyByID map[string]string) string {
	if imdb := strings.ToLower(strings.TrimSpace(it.IDs.IMDb)); imdb != "" {
		if k, ok := keyByID[imdb]; ok {
			return k
		}
	}
	if it.IDs.TMDB != nil {
		var tmdbStr string
		switch v := it.IDs.TMDB.(type) {
		case float64:
			if v > 0 {
				tmdbStr = strconv.FormatInt(int64(v), 10)
			}
		case string:
			tmdbStr = strings.TrimSpace(v)
		}
		if tmdbStr != "" {
			if k, ok := keyByID[strings.ToLower(tmdbStr)]; ok {
				return k
			}
		}
	}
	if provider == "imdb" && strings.TrimSpace(it.IDs.IMDb) != "" {
		return "imdb:" + strings.ToLower(strings.TrimSpace(it.IDs.IMDb))
	}
	return ""
}

func parseMDBListMedia(lookupKey string, it mdblistMediaResponse, now time.Time) store.ExternalRating {
	entry := store.ExternalRating{
		LookupKey:         lookupKey,
		RTCriticCertified: it.CertifiedFresh,
		MDBListUpdatedAt:  &now,
	}
	for _, r := range it.Ratings {
		src := strings.ToLower(strings.TrimSpace(r.Source))
		switch src {
		case "tomatoes":
			if v, ok := mdblistPercent(r); ok {
				entry.RTCritic = &v
			}
		case "tomatoesaudience":
			if v, ok := mdblistPercent(r); ok {
				entry.RTAudience = &v
			}
		case "metacritic":
			if v, ok := mdblistPercent(r); ok {
				entry.Metacritic = &v
			}
		case "imdb":
			if r.Value != nil && *r.Value > 0 && *r.Value <= 10 {
				v := *r.Value
				entry.IMDbRating = &v
				if r.Votes != nil && *r.Votes >= 0 {
					vv := *r.Votes
					entry.IMDbVotes = &vv
				}
			}
		}
	}
	return entry
}

func mdblistPercent(r mdblistRatingItem) (int, bool) {
	var raw float64
	switch {
	case r.Value != nil && *r.Value > 0:
		raw = *r.Value
	case r.Score != nil && *r.Score > 0:
		raw = *r.Score
	default:
		return 0, false
	}
	v := int(math.Round(raw))
	if v < 0 || v > 100 {
		return 0, false
	}
	return v, true
}

// hideSavedSecrets takes addresses out of a saved report's errors before anyone reads them. One saved
// by an older version can hold the MDBList key inside a failed request's address.
func hideSavedSecrets(rep *RatingsSyncReport) {
	rep.IMDbError = urlredact.Address(rep.IMDbError)
	rep.MDBListError = urlredact.Address(rep.MDBListError)
}
