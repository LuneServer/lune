package importer

import (
	"errors"
	"time"
)

const (
	SourcePlex     = "plex"
	SourceJellyfin = "jellyfin"
	SourceEmby     = "emby"
	SourceJSON     = "json"

	ExportFormatVersion = 1

	MatchStatusApplied    = "applied"
	MatchStatusWouldApply = "would_apply"
	MatchStatusSkipped    = "skipped"
	MatchStatusUnmatched  = "unmatched"
)

var (
	// ErrInvalidInput indicates malformed or incomplete request parameters.
	ErrInvalidInput = errors.New("invalid import request")
	// ErrUpstreamAuth indicates the remote server rejected the supplied credentials.
	ErrUpstreamAuth = errors.New("remote server authentication failed")
	// ErrUpstream indicates a network, HTTP, or payload error talking to a remote server.
	ErrUpstream = errors.New("remote server request failed")
)

// TestConnectionRequest verifies connectivity and lists remote users/sections for Plex, Jellyfin, or Emby.
type TestConnectionRequest struct {
	Source    string `json:"source" enum:"plex,jellyfin,emby"`
	ServerURL string `json:"server_url"`
	Token     string `json:"token,omitempty"`
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`
}

// RemoteUser represents a user account discovered on a remote Jellyfin or Emby server.
type RemoteUser struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	IsAdmin bool   `json:"is_admin,omitempty"`
}

// TestConnectionResult summarizes a successful connection test against a remote media server.
type TestConnectionResult struct {
	OK           bool         `json:"ok"`
	Source       string       `json:"source"`
	ServerName   string       `json:"server_name,omitempty"`
	Version      string       `json:"version,omitempty"`
	SectionCount int          `json:"section_count,omitempty"`
	Users        []RemoteUser `json:"users,omitempty"`
	Message      string       `json:"message,omitempty"`
}

// WatchStateItem is the canonical portable representation of a single movie or episode's watch state.
// Used both in WatchStateExport and as input to JSON watch-state imports.
type WatchStateItem struct {
	Kind          string     `json:"kind" enum:"movie,episode"`
	Title         string     `json:"title"`
	Year          *int       `json:"year,omitempty"`
	SeriesTitle   string     `json:"series_title,omitempty"`
	SeasonNumber  *int       `json:"season_number,omitempty"`
	EpisodeNumber *int       `json:"episode_number,omitempty"`
	TMDBID        string     `json:"tmdb_id,omitempty"`
	IMDBID        string     `json:"imdb_id,omitempty"`
	EpisodeTMDBID string     `json:"episode_tmdb_id,omitempty"`
	EpisodeIMDBID string     `json:"episode_imdb_id,omitempty"`
	PositionMS    int64      `json:"position_ms"`
	DurationMS    int64      `json:"duration_ms,omitempty"`
	Completed     bool       `json:"completed"`
	PlayCount     int        `json:"play_count,omitempty"`
	LastPlayedAt  *time.Time `json:"last_played_at,omitempty"`
	IsFavorite    bool       `json:"is_favorite,omitempty"`
	InWatchlist   bool       `json:"in_watchlist,omitempty"`
}

// WatchStateExport is the portable JSON document emitted by GET /api/v1/users/me/watch-state/export
// and accepted by POST /api/v1/users/me/import/watch-state (source="json").
type WatchStateExport struct {
	Version       int              `json:"version"`
	ExportedAt    time.Time        `json:"exported_at"`
	ServerVersion string           `json:"server_version,omitempty"`
	Username      string           `json:"username,omitempty"`
	Items         []WatchStateItem `json:"items"`
}

// ImportRequest configures a watch-state import from Plex, Jellyfin, Emby, or a Lune JSON export.
type ImportRequest struct {
	Source       string            `json:"source" enum:"plex,jellyfin,emby,json"`
	ServerURL    string            `json:"server_url,omitempty"`
	Token        string            `json:"token,omitempty"`
	Username     string            `json:"username,omitempty"`
	Password     string            `json:"password,omitempty"`
	RemoteUserID string            `json:"remote_user_id,omitempty"`
	Data         *WatchStateExport `json:"data,omitempty"`
	DryRun       bool              `json:"dry_run,omitempty" required:"false"`
	Overwrite    bool              `json:"overwrite,omitempty" required:"false"`
}

// MatchDetail reports the outcome of matching and applying a single imported watch-state item.
type MatchDetail struct {
	Kind          string `json:"kind"`
	Title         string `json:"title"`
	SeriesTitle   string `json:"series_title,omitempty"`
	SeasonNumber  *int   `json:"season_number,omitempty"`
	EpisodeNumber *int   `json:"episode_number,omitempty"`
	Year          *int   `json:"year,omitempty"`
	Status        string `json:"status"`
	MatchedItemID string `json:"matched_item_id,omitempty"`
	MatchedTitle  string `json:"matched_title,omitempty"`
	MatchedBy     string `json:"matched_by,omitempty"`
	Reason        string `json:"reason,omitempty"`
}

// ImportResult summarizes a completed or dry-run watch-state import.
type ImportResult struct {
	Source           string        `json:"source"`
	DryRun           bool          `json:"dry_run"`
	Overwrite        bool          `json:"overwrite"`
	TotalSourceItems int           `json:"total_source_items"`
	Matched          int           `json:"matched"`
	Unmatched        int           `json:"unmatched"`
	Applied          int           `json:"applied"`
	Skipped          int           `json:"skipped"`
	ProgressUpdated  int           `json:"progress_updated"`
	FavoritesAdded   int           `json:"favorites_added"`
	WatchlistAdded   int           `json:"watchlist_added"`
	Details          []MatchDetail `json:"details"`
	DetailsTruncated bool          `json:"details_truncated,omitempty"`
}
