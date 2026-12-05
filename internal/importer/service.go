package importer

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/version"
)

const (
	defaultHTTPTimeout = 30 * time.Second
	maxResultDetails   = 500
)

// Service orchestrates watch-state connection testing, importing, and exporting.
type Service struct {
	store  *store.Store
	client *http.Client
	logger *slog.Logger
}

// NewService constructs a watch-state importer service.
func NewService(st *store.Store, logger *slog.Logger) *Service {
	return &Service{
		store:  st,
		client: &http.Client{Timeout: defaultHTTPTimeout},
		logger: logger,
	}
}

// SetHTTPClient overrides the outbound HTTP client (primarily for tests).
func (s *Service) SetHTTPClient(c *http.Client) {
	if c != nil {
		s.client = c
	}
}

// TestConnection verifies credentials and connectivity to a Plex, Jellyfin, or Emby server.
func (s *Service) TestConnection(ctx context.Context, req TestConnectionRequest) (TestConnectionResult, error) {
	source := strings.ToLower(strings.TrimSpace(req.Source))
	baseURL, err := validateServerURL(req.ServerURL)
	if err != nil {
		return TestConnectionResult{}, err
	}

	switch source {
	case SourcePlex:
		return testPlex(ctx, s.client, baseURL, req.Token)
	case SourceJellyfin, SourceEmby:
		return testJellyfin(ctx, s.client, source, baseURL, req.Token, req.Username, req.Password)
	default:
		return TestConnectionResult{}, fmt.Errorf("%w: unsupported connection test source %q", ErrInvalidInput, req.Source)
	}
}

// ImportWatchState fetches watch state from Plex, Jellyfin, Emby, or a Lune JSON export,
// matches entries against targetUser's ACL- and rating-permitted library items via
// store.MediaIdentityKeys, and optionally applies progress, favorites, and watchlist marks.
func (s *Service) ImportWatchState(ctx context.Context, targetUser store.User, req ImportRequest) (ImportResult, error) {
	source := strings.ToLower(strings.TrimSpace(req.Source))
	var entries []WatchStateItem
	var err error

	switch source {
	case SourcePlex:
		baseURL, uErr := validateServerURL(req.ServerURL)
		if uErr != nil {
			return ImportResult{}, uErr
		}
		entries, err = fetchPlexWatchState(ctx, s.client, baseURL, req.Token)
	case SourceJellyfin, SourceEmby:
		baseURL, uErr := validateServerURL(req.ServerURL)
		if uErr != nil {
			return ImportResult{}, uErr
		}
		entries, err = fetchJellyfinWatchState(ctx, s.client, source, baseURL, req.Token, req.Username, req.Password, req.RemoteUserID)
	case SourceJSON:
		if req.Data == nil {
			return ImportResult{}, fmt.Errorf("%w: data payload is required for json import", ErrInvalidInput)
		}
		if req.Data.Version != 0 && req.Data.Version != ExportFormatVersion {
			return ImportResult{}, fmt.Errorf("%w: unsupported export version %d", ErrInvalidInput, req.Data.Version)
		}
		entries = req.Data.Items
	default:
		return ImportResult{}, fmt.Errorf("%w: unsupported import source %q", ErrInvalidInput, req.Source)
	}
	if err != nil {
		return ImportResult{}, err
	}

	allowedLibs, unrestricted, err := s.store.AccessibleLibraryIDs(ctx, targetUser)
	if err != nil {
		return ImportResult{}, err
	}
	maxRating := targetUser.EffectiveMaxContentRating()

	catalogItems, err := s.store.ListMediaItemsForImport(ctx, allowedLibs, !unrestricted, maxRating)
	if err != nil {
		return ImportResult{}, err
	}

	// Build identity index over ACL-permitted catalog items.
	catalogByKey := make(map[string]store.MediaItem, len(catalogItems)*2)
	for _, item := range catalogItems {
		for _, key := range store.MediaIdentityKeys(item) {
			if _, exists := catalogByKey[key]; !exists {
				catalogByKey[key] = item
			}
		}
	}

	existingProgress, err := s.store.ListUserPlaybackProgress(ctx, targetUser.ID)
	if err != nil {
		return ImportResult{}, err
	}
	existingMarks, err := s.store.ListUserMarksByItem(ctx, targetUser.ID)
	if err != nil {
		return ImportResult{}, err
	}

	result := ImportResult{
		Source:           source,
		DryRun:           req.DryRun,
		Overwrite:        req.Overwrite,
		TotalSourceItems: len(entries),
		Details:          make([]MatchDetail, 0, min(len(entries), maxResultDetails)),
	}

	appendDetail := func(d MatchDetail) {
		if len(result.Details) < maxResultDetails {
			result.Details = append(result.Details, d)
		} else {
			result.DetailsTruncated = true
		}
	}

	updates := make([]store.ImportedItemUpdate, 0)
	seenTargetIDs := make(map[string]bool)

	for _, entry := range entries {
		synth := store.MediaItem{
			Kind:          strings.ToLower(strings.TrimSpace(entry.Kind)),
			Title:         strings.TrimSpace(entry.Title),
			Year:          entry.Year,
			SeriesTitle:   strings.TrimSpace(entry.SeriesTitle),
			SeasonNumber:  entry.SeasonNumber,
			EpisodeNumber: entry.EpisodeNumber,
			TMDBID:        strings.TrimSpace(entry.TMDBID),
			IMDBID:        strings.ToLower(strings.TrimSpace(entry.IMDBID)),
			EpisodeTMDBID: strings.TrimSpace(entry.EpisodeTMDBID),
			EpisodeIMDBID: strings.ToLower(strings.TrimSpace(entry.EpisodeIMDBID)),
		}

		keys := store.MediaIdentityKeys(synth)
		var matched store.MediaItem
		matchedKey := ""
		found := false
		for _, k := range keys {
			if candidate, ok := catalogByKey[k]; ok {
				matched = candidate
				matchedKey = k
				found = true
				break
			}
		}

		detail := MatchDetail{
			Kind:          synth.Kind,
			Title:         synth.Title,
			SeriesTitle:   synth.SeriesTitle,
			SeasonNumber:  synth.SeasonNumber,
			EpisodeNumber: synth.EpisodeNumber,
			Year:          synth.Year,
		}

		if !found {
			result.Unmatched++
			detail.Status = MatchStatusUnmatched
			detail.Reason = "no matching item in accessible libraries"
			appendDetail(detail)
			continue
		}

		result.Matched++
		detail.MatchedItemID = matched.ID
		detail.MatchedTitle = matched.Title
		detail.MatchedBy = matchKeyLabel(matchedKey)

		if seenTargetIDs[matched.ID] {
			result.Skipped++
			detail.Status = MatchStatusSkipped
			detail.Reason = "duplicate entry for already-matched item"
			appendDetail(detail)
			continue
		}
		seenTargetIDs[matched.ID] = true

		hasIncomingProgress := entry.Completed || entry.PlayCount > 0 || entry.PositionMS > 0
		prevProg, hasExistingProg := existingProgress[matched.ID]
		prevHasState := hasExistingProg && (prevProg.Completed || prevProg.PositionMS > 0 || prevProg.PlayCount > 0)
		prevMarks := existingMarks[matched.ID]

		upd := store.ImportedItemUpdate{
			ItemID: matched.ID,
		}

		if hasIncomingProgress {
			if req.Overwrite || !prevHasState {
				durMS := matched.DurationMS
				if durMS <= 0 {
					durMS = max(int64(0), entry.DurationMS)
				}
				posMS := max(int64(0), entry.PositionMS)
				completed := entry.Completed
				if !completed && durMS > 0 && float64(posMS)/float64(durMS) >= 0.92 {
					completed = true
				}
				if !completed && durMS > 0 && posMS >= durMS {
					posMS = max(int64(0), durMS-1000)
				}
				playCount := max(0, entry.PlayCount)
				if completed && playCount == 0 {
					playCount = 1
				}
				var lastPlayed time.Time
				if entry.LastPlayedAt != nil {
					lastPlayed = entry.LastPlayedAt.UTC()
				}

				upd.ApplyProgress = true
				upd.PositionMS = posMS
				upd.DurationMS = durMS
				upd.Completed = completed
				upd.PlayCount = playCount
				upd.LastPlayedAt = lastPlayed
			}
		}

		effectiveCompleted := (upd.ApplyProgress && upd.Completed) || (!upd.ApplyProgress && hasExistingProg && prevProg.Completed)
		if entry.IsFavorite && !prevMarks.IsFavorite {
			upd.AddFavorite = true
		}
		if entry.InWatchlist && !effectiveCompleted && !prevMarks.InWatchlist {
			upd.AddWatchlist = true
		}

		if !upd.ApplyProgress && !upd.AddFavorite && !upd.AddWatchlist {
			result.Skipped++
			detail.Status = MatchStatusSkipped
			if hasIncomingProgress && prevHasState && !req.Overwrite {
				detail.Reason = "existing progress preserved (overwrite=false)"
			} else {
				detail.Reason = "no new watch state to apply"
			}
			appendDetail(detail)
			continue
		}

		if upd.ApplyProgress {
			result.ProgressUpdated++
		}
		if upd.AddFavorite {
			result.FavoritesAdded++
		}
		if upd.AddWatchlist {
			result.WatchlistAdded++
		}
		result.Applied++
		if req.DryRun {
			detail.Status = MatchStatusWouldApply
		} else {
			detail.Status = MatchStatusApplied
			updates = append(updates, upd)
		}
		appendDetail(detail)
	}

	if !req.DryRun && len(updates) > 0 {
		if err := s.store.ApplyImportedWatchState(ctx, targetUser.ID, updates); err != nil {
			return ImportResult{}, err
		}
	}

	return result, nil
}

// ExportWatchState builds a portable JSON snapshot of user's playback progress, favorites,
// and watchlist across all ACL- and rating-permitted libraries.
func (s *Service) ExportWatchState(ctx context.Context, user store.User) (WatchStateExport, error) {
	allowedLibs, unrestricted, err := s.store.AccessibleLibraryIDs(ctx, user)
	if err != nil {
		return WatchStateExport{}, err
	}
	maxRating := user.EffectiveMaxContentRating()

	catalogItems, err := s.store.ListMediaItemsForImport(ctx, allowedLibs, !unrestricted, maxRating)
	if err != nil {
		return WatchStateExport{}, err
	}
	progressMap, err := s.store.ListUserPlaybackProgress(ctx, user.ID)
	if err != nil {
		return WatchStateExport{}, err
	}
	marksMap, err := s.store.ListUserMarksByItem(ctx, user.ID)
	if err != nil {
		return WatchStateExport{}, err
	}

	exported := make([]WatchStateItem, 0)
	for _, item := range catalogItems {
		prog, hasProg := progressMap[item.ID]
		marks, hasMarks := marksMap[item.ID]
		if !hasProg && !hasMarks {
			continue
		}

		entry := WatchStateItem{
			Kind:          item.Kind,
			Title:         item.Title,
			Year:          item.Year,
			SeriesTitle:   item.SeriesTitle,
			SeasonNumber:  item.SeasonNumber,
			EpisodeNumber: item.EpisodeNumber,
			TMDBID:        item.TMDBID,
			IMDBID:        item.IMDBID,
			EpisodeTMDBID: item.EpisodeTMDBID,
			EpisodeIMDBID: item.EpisodeIMDBID,
			DurationMS:    item.DurationMS,
			IsFavorite:    marks.IsFavorite,
			InWatchlist:   marks.InWatchlist,
		}
		if hasProg {
			entry.PositionMS = prog.PositionMS
			if prog.DurationMS > 0 {
				entry.DurationMS = prog.DurationMS
			}
			entry.Completed = prog.Completed
			entry.PlayCount = prog.PlayCount
			if !prog.LastPlayedAt.IsZero() {
				t := prog.LastPlayedAt.UTC()
				entry.LastPlayedAt = &t
			}
		}
		exported = append(exported, entry)
	}

	// Deterministic ordering: movies first by title, then episodes by series/season/episode.
	sort.Slice(exported, func(i, j int) bool {
		a, b := exported[i], exported[j]
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Kind == "episode" {
			if a.SeriesTitle != b.SeriesTitle {
				return a.SeriesTitle < b.SeriesTitle
			}
			as, bs := 0, 0
			if a.SeasonNumber != nil {
				as = *a.SeasonNumber
			}
			if b.SeasonNumber != nil {
				bs = *b.SeasonNumber
			}
			if as != bs {
				return as < bs
			}
			ae, be := 0, 0
			if a.EpisodeNumber != nil {
				ae = *a.EpisodeNumber
			}
			if b.EpisodeNumber != nil {
				be = *b.EpisodeNumber
			}
			if ae != be {
				return ae < be
			}
		}
		return a.Title < b.Title
	})

	return WatchStateExport{
		Version:       ExportFormatVersion,
		ExportedAt:    time.Now().UTC(),
		ServerVersion: version.Version,
		Username:      user.Username,
		Items:         exported,
	}, nil
}

func validateServerURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: server_url is required", ErrInvalidInput)
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%w: server_url must be a valid http:// or https:// URL", ErrInvalidInput)
	}
	return strings.TrimRight(trimmed, "/"), nil
}

func matchKeyLabel(key string) string {
	switch {
	case strings.HasPrefix(key, "movie:tmdb:"), strings.HasPrefix(key, "episode:tmdb:"):
		return "tmdb_id"
	case strings.HasPrefix(key, "episode:etmdb:"):
		return "episode_tmdb_id"
	case strings.HasPrefix(key, "movie:imdb:"), strings.HasPrefix(key, "episode:imdb:"):
		return "imdb_id"
	case strings.HasPrefix(key, "episode:eimdb:"):
		return "episode_imdb_id"
	case strings.HasPrefix(key, "movie:title:"), strings.HasPrefix(key, "episode:title:"):
		return "title"
	default:
		return "identity"
	}
}
