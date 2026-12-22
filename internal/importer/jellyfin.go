package importer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/urlredact"
	"github.com/LuneServer/lune/internal/version"
)

const (
	jellyfinPageSize   = 500
	jellyfinTicksPerMS = int64(10000)
	jellyfinClientName = "Lune"
	jellyfinDeviceName = "Lune Server"
	jellyfinDeviceID   = "lune-importer"
)

type jellyfinSystemInfo struct {
	ServerName string `json:"ServerName"`
	Version    string `json:"Version"`
}

type jellyfinUser struct {
	ID     string `json:"Id"`
	Name   string `json:"Name"`
	Policy struct {
		IsAdministrator bool `json:"IsAdministrator"`
	} `json:"Policy"`
}

type jellyfinAuthResponse struct {
	AccessToken string       `json:"AccessToken"`
	User        jellyfinUser `json:"User"`
}

type jellyfinUserData struct {
	Played                bool   `json:"Played"`
	PlayCount             int    `json:"PlayCount"`
	PlaybackPositionTicks int64  `json:"PlaybackPositionTicks"`
	LastPlayedDate        string `json:"LastPlayedDate"`
	IsFavorite            bool   `json:"IsFavorite"`
}

type jellyfinItem struct {
	ID                string            `json:"Id"`
	Type              string            `json:"Type"`
	Name              string            `json:"Name"`
	ProductionYear    int               `json:"ProductionYear"`
	SeriesID          string            `json:"SeriesId"`
	SeriesName        string            `json:"SeriesName"`
	ParentIndexNumber *int              `json:"ParentIndexNumber"`
	IndexNumber       *int              `json:"IndexNumber"`
	RunTimeTicks      int64             `json:"RunTimeTicks"`
	ProviderIds       map[string]string `json:"ProviderIds"`
	UserData          *jellyfinUserData `json:"UserData"`
}

type jellyfinItemsResponse struct {
	Items            []jellyfinItem `json:"Items"`
	TotalRecordCount int            `json:"TotalRecordCount"`
}

type jellyfinSeriesInfo struct {
	TMDBID string
	IMDBID string
}

func jellyfinAuthHeader(token string) string {
	ver := version.Version
	if ver == "" {
		ver = "dev"
	}
	h := fmt.Sprintf(`MediaBrowser Client=%q, Device=%q, DeviceId=%q, Version=%q`,
		jellyfinClientName, jellyfinDeviceName, jellyfinDeviceID, ver)
	if token != "" {
		h += fmt.Sprintf(`, Token=%q`, token)
	}
	return h
}

func authenticateJellyfin(ctx context.Context, client *http.Client, source, baseURL, token, username, password string) (accessToken string, authedUser *jellyfinUser, err error) {
	token = strings.TrimSpace(token)
	username = strings.TrimSpace(username)
	if token != "" {
		return token, nil, nil
	}
	if username == "" {
		return "", nil, fmt.Errorf("%w: %s requires either an API token or username/password", ErrInvalidInput, source)
	}

	payload, err := json.Marshal(map[string]string{
		"Username": username,
		"Pw":       password,
	})
	if err != nil {
		return "", nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(baseURL, "/")+"/Users/AuthenticateByName", bytes.NewReader(payload))
	if err != nil {
		return "", nil, fmt.Errorf("%w: %v", ErrInvalidInput, urlredact.Query(err))
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", jellyfinAuthHeader(""))
	req.Header.Set("X-Emby-Authorization", jellyfinAuthHeader(""))

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrAddressNotAllowed) {
			return "", nil, fmt.Errorf("%w: %v", ErrInvalidInput, ErrAddressNotAllowed)
		}
		return "", nil, fmt.Errorf("%w: %s auth request failed: %v", ErrUpstream, source, urlredact.Query(err))
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return "", nil, fmt.Errorf("%w: %s rejected username or password (HTTP %d)", ErrUpstreamAuth, source, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", nil, fmt.Errorf("%w: %s auth returned HTTP %d", ErrUpstream, source, resp.StatusCode)
	}

	var authResp jellyfinAuthResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&authResp); err != nil {
		return "", nil, fmt.Errorf("%w: failed to decode %s auth response: %v", ErrUpstream, source, err)
	}
	if strings.TrimSpace(authResp.AccessToken) == "" {
		return "", nil, fmt.Errorf("%w: %s did not return an access token", ErrUpstreamAuth, source)
	}
	u := authResp.User
	return authResp.AccessToken, &u, nil
}

func testJellyfin(ctx context.Context, client *http.Client, source, baseURL, token, username, password string) (TestConnectionResult, error) {
	accessToken, authedUser, err := authenticateJellyfin(ctx, client, source, baseURL, token, username, password)
	if err != nil {
		return TestConnectionResult{}, err
	}

	var info jellyfinSystemInfo
	if err := jellyfinGetJSON(ctx, client, source, baseURL, "/System/Info/Public", accessToken, &info); err != nil {
		// Fall back to authenticated /System/Info if /System/Info/Public is unavailable.
		if err2 := jellyfinGetJSON(ctx, client, source, baseURL, "/System/Info", accessToken, &info); err2 != nil {
			return TestConnectionResult{}, err
		}
	}

	var rawUsers []jellyfinUser
	usersErr := jellyfinGetJSON(ctx, client, source, baseURL, "/Users", accessToken, &rawUsers)
	var users []RemoteUser
	if usersErr == nil {
		users = make([]RemoteUser, 0, len(rawUsers))
		for _, u := range rawUsers {
			users = append(users, RemoteUser{
				ID:      u.ID,
				Name:    u.Name,
				IsAdmin: u.Policy.IsAdministrator,
			})
		}
	} else if authedUser != nil && authedUser.ID != "" {
		// Non-admin username/password logins may not be allowed to list all users; return the signed-in user.
		users = []RemoteUser{{
			ID:      authedUser.ID,
			Name:    authedUser.Name,
			IsAdmin: authedUser.Policy.IsAdministrator,
		}}
	} else {
		return TestConnectionResult{}, usersErr
	}

	return TestConnectionResult{
		OK:         true,
		Source:     source,
		ServerName: info.ServerName,
		Version:    info.Version,
		Users:      users,
		Message:    fmt.Sprintf("Connected to %s server %q (%d users)", source, info.ServerName, len(users)),
	}, nil
}

func fetchJellyfinWatchState(ctx context.Context, client *http.Client, source, baseURL, token, username, password, remoteUserID string) ([]WatchStateItem, error) {
	accessToken, authedUser, err := authenticateJellyfin(ctx, client, source, baseURL, token, username, password)
	if err != nil {
		return nil, err
	}

	userID := strings.TrimSpace(remoteUserID)
	if userID == "" && authedUser != nil {
		userID = strings.TrimSpace(authedUser.ID)
	}
	if userID == "" {
		var rawUsers []jellyfinUser
		if err := jellyfinGetJSON(ctx, client, source, baseURL, "/Users", accessToken, &rawUsers); err != nil {
			return nil, err
		}
		if len(rawUsers) == 1 {
			userID = rawUsers[0].ID
		} else {
			return nil, fmt.Errorf("%w: remote_user_id is required when authenticating with an API key on a multi-user %s server", ErrInvalidInput, source)
		}
	}

	// Fetch series provider IDs so episodes can match Lune's show-level TMDB/IMDb keys.
	seriesItems, err := fetchJellyfinItemsAll(ctx, client, source, baseURL, userID, accessToken, "Series", "ProviderIds")
	if err != nil && !errors.Is(err, ErrUpstreamAuth) {
		// Non-fatal if a server has no series or rejects Series query; continue with episode metadata.
		seriesItems = nil
	} else if err != nil {
		return nil, err
	}
	seriesByID := make(map[string]jellyfinSeriesInfo, len(seriesItems))
	for _, s := range seriesItems {
		tmdbID, imdbID := parseProviderIDs(s.ProviderIds)
		seriesByID[s.ID] = jellyfinSeriesInfo{TMDBID: tmdbID, IMDBID: imdbID}
	}

	mediaItems, err := fetchJellyfinItemsAll(ctx, client, source, baseURL, userID, accessToken, "Movie,Episode", "ProviderIds,UserData")
	if err != nil {
		return nil, err
	}

	var out []WatchStateItem
	for _, item := range mediaItems {
		if item.UserData == nil {
			continue
		}
		ud := item.UserData
		if !ud.Played && ud.PlayCount <= 0 && ud.PlaybackPositionTicks <= 0 && !ud.IsFavorite {
			continue
		}

		posMS := max(int64(0), ud.PlaybackPositionTicks/jellyfinTicksPerMS)
		durMS := max(int64(0), item.RunTimeTicks/jellyfinTicksPerMS)
		playCount := max(0, ud.PlayCount)
		if ud.Played && playCount == 0 {
			playCount = 1
		}

		var lastPlayed *time.Time
		if ts := strings.TrimSpace(ud.LastPlayedDate); ts != "" {
			if parsed, err := time.Parse(time.RFC3339Nano, ts); err == nil {
				u := parsed.UTC()
				lastPlayed = &u
			} else if parsed, err := time.Parse(time.RFC3339, ts); err == nil {
				u := parsed.UTC()
				lastPlayed = &u
			}
		}

		itemTMDB, itemIMDB := parseProviderIDs(item.ProviderIds)

		switch strings.ToLower(item.Type) {
		case "movie":
			entry := WatchStateItem{
				Kind:         "movie",
				Title:        strings.TrimSpace(item.Name),
				TMDBID:       itemTMDB,
				IMDBID:       itemIMDB,
				PositionMS:   posMS,
				DurationMS:   durMS,
				Completed:    ud.Played,
				PlayCount:    playCount,
				LastPlayedAt: lastPlayed,
				IsFavorite:   ud.IsFavorite,
			}
			if item.ProductionYear > 0 {
				y := item.ProductionYear
				entry.Year = &y
			}
			out = append(out, entry)

		case "episode":
			seriesInfo := seriesByID[item.SeriesID]
			entry := WatchStateItem{
				Kind:          "episode",
				Title:         strings.TrimSpace(item.Name),
				SeriesTitle:   strings.TrimSpace(item.SeriesName),
				SeasonNumber:  item.ParentIndexNumber,
				EpisodeNumber: item.IndexNumber,
				TMDBID:        seriesInfo.TMDBID,
				IMDBID:        seriesInfo.IMDBID,
				EpisodeTMDBID: itemTMDB,
				EpisodeIMDBID: itemIMDB,
				PositionMS:    posMS,
				DurationMS:    durMS,
				Completed:     ud.Played,
				PlayCount:     playCount,
				LastPlayedAt:  lastPlayed,
				IsFavorite:    ud.IsFavorite,
			}
			if item.ProductionYear > 0 {
				y := item.ProductionYear
				entry.Year = &y
			}
			out = append(out, entry)
		}
	}

	return out, nil
}

func fetchJellyfinItemsAll(ctx context.Context, client *http.Client, source, baseURL, userID, accessToken, includeTypes, fields string) ([]jellyfinItem, error) {
	var all []jellyfinItem
	start := 0
	for {
		q := url.Values{}
		q.Set("IncludeItemTypes", includeTypes)
		q.Set("Recursive", "true")
		q.Set("Fields", fields)
		q.Set("EnableUserData", "true")
		q.Set("StartIndex", fmt.Sprintf("%d", start))
		q.Set("Limit", fmt.Sprintf("%d", jellyfinPageSize))
		path := fmt.Sprintf("/Users/%s/Items?%s", url.PathEscape(userID), q.Encode())

		var resp jellyfinItemsResponse
		if err := jellyfinGetJSON(ctx, client, source, baseURL, path, accessToken, &resp); err != nil {
			return nil, err
		}
		all = append(all, resp.Items...)
		if len(resp.Items) == 0 || resp.TotalRecordCount <= 0 || len(all) >= resp.TotalRecordCount {
			break
		}
		start += len(resp.Items)
	}
	return all, nil
}

func jellyfinGetJSON(ctx context.Context, client *http.Client, source, baseURL, path, accessToken string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+path, nil)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidInput, urlredact.Query(err))
	}
	req.Header.Set("Accept", "application/json")
	authHeader := jellyfinAuthHeader(accessToken)
	req.Header.Set("Authorization", authHeader)
	req.Header.Set("X-Emby-Authorization", authHeader)
	if accessToken != "" {
		req.Header.Set("X-Emby-Token", accessToken)
	}

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrAddressNotAllowed) {
			return fmt.Errorf("%w: %v", ErrInvalidInput, ErrAddressNotAllowed)
		}
		return fmt.Errorf("%w: %s request failed: %v", ErrUpstream, source, urlredact.Query(err))
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("%w: %s rejected credentials (HTTP %d)", ErrUpstreamAuth, source, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("%w: %s returned HTTP %d", ErrUpstream, source, resp.StatusCode)
	}

	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<20)).Decode(dst); err != nil {
		return fmt.Errorf("%w: failed to decode %s response: %v", ErrUpstream, source, err)
	}
	return nil
}

func parseProviderIDs(ids map[string]string) (tmdbID, imdbID string) {
	for k, v := range ids {
		val := strings.TrimSpace(v)
		if val == "" {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(k)) {
		case "tmdb":
			tmdbID = val
		case "imdb":
			imdbID = strings.ToLower(val)
		}
	}
	return tmdbID, imdbID
}
