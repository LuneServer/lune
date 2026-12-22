package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
	"github.com/LuneServer/lune/internal/urlredact"
)

type LibraryDTO struct {
	ID             string             `json:"id"`
	Name           string             `json:"name"`
	Kind           string             `json:"kind"`
	RootPath       string             `json:"root_path,omitempty"`
	Paths          []string           `json:"paths"`
	IgnorePatterns []string           `json:"ignore_patterns"`
	ItemCount      int                `json:"item_count"`
	Scan           library.ScanStatus `json:"scan"`
	CreatedAt      time.Time          `json:"created_at"`
}

type MediaItemSummaryDTO struct {
	ID                    string              `json:"id"`
	LibraryID             string              `json:"library_id"`
	Kind                  string              `json:"kind"`
	Title                 string              `json:"title"`
	OriginalTitle         string              `json:"original_title,omitempty"`
	Year                  *int                `json:"year,omitempty"`
	SeriesTitle           string              `json:"series_title,omitempty"`
	SeasonNumber          *int                `json:"season_number,omitempty"`
	EpisodeNumber         *int                `json:"episode_number,omitempty"`
	AbsoluteEpisodeNumber *int                `json:"absolute_episode_number,omitempty"`
	ReleaseGroup          string              `json:"release_group,omitempty"`
	Edition               string              `json:"edition,omitempty"`
	VersionLabel          string              `json:"version_label,omitempty"`
	VersionCount          int                 `json:"version_count,omitempty"`
	Container             string              `json:"container,omitempty"`
	DurationMS            int64               `json:"duration_ms"`
	VideoCodec            string              `json:"video_codec,omitempty"`
	VideoWidth            int                 `json:"video_width,omitempty"`
	VideoHeight           int                 `json:"video_height,omitempty"`
	VideoHDR              string              `json:"video_hdr,omitempty"`
	AudioCodec            string              `json:"audio_codec,omitempty"`
	AudioChannels         int                 `json:"audio_channels,omitempty"`
	AudioLanguages        []string            `json:"audio_languages,omitempty"`
	DualAudio             bool                `json:"dual_audio,omitempty"`
	PosterURL             string              `json:"poster_url,omitempty"`
	BackdropURL           string              `json:"backdrop_url,omitempty"`
	Overview              string              `json:"overview,omitempty"`
	Rating                float64             `json:"rating,omitempty"`
	RatingVotes           *int                `json:"rating_votes,omitempty"` // TMDB vote count behind rating
	ExternalRatings       *ExternalRatingsDTO `json:"external_ratings,omitempty"`
	ContentRating         string              `json:"content_rating,omitempty"`
	Genres                []string            `json:"genres,omitempty"`
	CreatedAt             time.Time           `json:"created_at"`
	SearchScore           float64             `json:"search_score,omitempty" doc:"Relevance of a search match when q is given: higher is better, comparable across /items and /series results for the same q"`
}

type CreditPersonDTO struct {
	Name       string `json:"name"`
	Role       string `json:"role,omitempty"`
	Department string `json:"department,omitempty"`
	PhotoURL   string `json:"photo_url,omitempty"`
}

type MediaVersionSummaryDTO struct {
	ID            string `json:"id"`
	Edition       string `json:"edition,omitempty"`
	VersionLabel  string `json:"version_label"`
	Container     string `json:"container,omitempty"`
	VideoCodec    string `json:"video_codec,omitempty"`
	VideoWidth    int    `json:"video_width,omitempty"`
	VideoHeight   int    `json:"video_height,omitempty"`
	VideoHDR      string `json:"video_hdr,omitempty"`
	AudioCodec    string `json:"audio_codec,omitempty"`
	AudioChannels int    `json:"audio_channels,omitempty"`
	Bitrate       int64  `json:"bitrate,omitempty"`
	FileSize      int64  `json:"file_size,omitempty"`
	DurationMS    int64  `json:"duration_ms,omitempty"`
}

type MediaItemDetailDTO struct {
	MediaItemSummaryDTO
	Tagline               string                     `json:"tagline,omitempty"`
	ContentRating         string                     `json:"content_rating,omitempty"`
	ReleaseDate           string                     `json:"release_date,omitempty"`
	Genres                []string                   `json:"genres"`
	Directors             []string                   `json:"directors"`
	Writers               []string                   `json:"writers"`
	Studios               []string                   `json:"studios"`
	Cast                  []CreditPersonDTO          `json:"cast"`
	TMDBID                string                     `json:"tmdb_id,omitempty"`
	IMDBID                string                     `json:"imdb_id,omitempty"`
	SortTitle             string                     `json:"sort_title,omitempty"`
	LockedFields          []string                   `json:"locked_fields" doc:"Metadata fields an admin edited and locked; scans and refreshes keep their values"`
	FilePath              string                     `json:"file_path,omitempty"`
	FileSize              int64                      `json:"file_size"`
	Bitrate               int64                      `json:"bitrate"`
	Streams               []metadata.StreamInfo      `json:"streams"`
	Chapters              []metadata.ChapterInfo     `json:"chapters"`
	AudioTracks           []stream.AudioTrackDTO     `json:"audio_tracks"`
	Subtitles             []stream.SubtitleStreamDTO `json:"subtitles"`
	SelectedAudioIndex    *int                       `json:"selected_audio_index,omitempty"`
	SelectedSubtitleIndex *int                       `json:"selected_subtitle_index,omitempty"`
	Progress              *ProgressDTO               `json:"progress,omitempty"`
	InWatchlist           bool                       `json:"in_watchlist"`
	IsFavorite            bool                       `json:"is_favorite"`
	Versions              []MediaVersionSummaryDTO   `json:"versions"`
	Collections           []CollectionRefDTO         `json:"collections,omitempty"`
}

type CreateLibraryInput struct {
	Body struct {
		Name           string   `json:"name" minLength:"1" maxLength:"64"`
		Kind           string   `json:"kind" enum:"movies,shows,anime,music,other"`
		RootPath       string   `json:"root_path,omitempty" doc:"Primary library root directory (optional when paths is provided)"`
		Paths          []string `json:"paths,omitempty" maxItems:"50" doc:"Ordered list of library root folders; when non-empty, paths[0] is the primary root"`
		IgnorePatterns []string `json:"ignore_patterns,omitempty" maxItems:"200" doc:"Gitignore-style patterns rooted at each library folder"`
	}
}

type UpdateLibraryInput struct {
	ID   string `path:"id"`
	Body struct {
		Name           *string   `json:"name,omitempty" minLength:"1" maxLength:"64"`
		Paths          *[]string `json:"paths,omitempty" minItems:"1" maxItems:"50" doc:"Replaces the library's root folders in order"`
		IgnorePatterns *[]string `json:"ignore_patterns,omitempty" maxItems:"200" doc:"Replaces the library's per-library ignore patterns"`
	}
}

type LibraryResponse struct {
	Body LibraryDTO
}

type LibrariesListResponse struct {
	Body struct {
		Libraries []LibraryDTO `json:"libraries"`
	}
}

type LibraryIDInput struct {
	ID string `path:"id"`
}

type ScanLibraryInput struct {
	ID    string `path:"id"`
	Sync  bool   `query:"sync" default:"false" doc:"Run scan synchronously and wait for completion"`
	Force bool   `query:"force" default:"false" doc:"Re-probe and re-enrich unchanged files"`
	Path  string `query:"path" doc:"Optional file or subfolder path within the library root for a targeted scan"`
}

type ScanStatusResponse struct {
	Body library.ScanStatus
}

type LibraryFacetsResponse struct {
	Body store.LibraryFacets
}

type ListItemsInput struct {
	LibraryID     string  `query:"library_id"`
	Kind          string  `query:"kind" enum:",movie,episode,track,other"`
	Query         string  `query:"q"`
	Genre         string  `query:"genre"`
	Person        string  `query:"person"`
	Studio        string  `query:"studio"`
	ContentRating string  `query:"content_rating"`
	MinRating     float64 `query:"min_rating" minimum:"0" maximum:"10"`
	Year          int     `query:"year" minimum:"0" maximum:"2200"`
	Decade        int     `query:"decade" minimum:"0" maximum:"2200"`
	Resolution    string  `query:"resolution" enum:",4k,1080p,720p"`
	HDR           bool    `query:"hdr"`
	DualAudio     bool    `query:"dual_audio"`
	Watched       string  `query:"watched" enum:",watched,unwatched"`
	Favorite      bool    `query:"favorite" doc:"Only titles among the user's favourites"`
	Standalone    bool    `query:"standalone" doc:"Leave out episodes, which /series lists by series"`
	Letters       bool    `query:"letters" doc:"Also return letters, the first-letter index of the whole list. Only for lists sorted by title"`
	Sort          string  `query:"sort" enum:",relevance,title,recent,year,rating" doc:"relevance (the default with q) ranks search matches best first; without q the default is title"`
	Limit         int     `query:"limit" default:"50" minimum:"1" maximum:"200"`
	Offset        int     `query:"offset" default:"0" minimum:"0"`
}

type SimilarItemsInput struct {
	ID    string `path:"id"`
	Limit int    `query:"limit" default:"12" minimum:"1" maximum:"24"`
}

type SimilarItemsResponse struct {
	Body struct {
		Items  []MediaItemSummaryDTO `json:"items"`
		Series []SeriesSummaryDTO    `json:"series"`
	}
}

type ListItemsResponse struct {
	Body struct {
		Items   []MediaItemSummaryDTO `json:"items"`
		Total   int                   `json:"total"`
		Limit   int                   `json:"limit"`
		Offset  int                   `json:"offset"`
		Letters []TitleLetterDTO      `json:"letters,omitempty" doc:"With letters=true and a title sort: where each first letter starts in the whole filtered list, in list order"`
	}
}

// TitleLetterDTO is one run of a title-sorted list whose titles share a first letter.
type TitleLetterDTO struct {
	Letter string `json:"letter" doc:"A to Z, # for digits and punctuation (sorted before A), or other for accented letters and other scripts (sorted after Z). Follows the sort title, so The Matrix is under M in /items"`
	Offset int    `json:"offset" doc:"Position of the first such title; usable as offset"`
	Count  int    `json:"count"`
}

func toTitleLetterDTOs(in []store.TitleLetter) []TitleLetterDTO {
	out := make([]TitleLetterDTO, 0, len(in))
	for _, l := range in {
		out = append(out, TitleLetterDTO(l))
	}
	return out
}

type ItemIDInput struct {
	ID string `path:"id"`
}

type RecentlyAddedInput struct {
	ID    string `path:"id"`
	Limit int    `query:"limit" default:"20" minimum:"1" maximum:"50"`
}

// RecentlyAddedEntryDTO is one Recently Added card. type "item" carries item (a movie, other
// video, or an episode added on its own); type "series" carries series plus the number of
// episodes in its latest batch and the newest of them.
type RecentlyAddedEntryDTO struct {
	Type            string               `json:"type" enum:"item,series"`
	AddedAt         time.Time            `json:"added_at"`
	Watched         bool                 `json:"watched,omitempty"`
	Item            *MediaItemSummaryDTO `json:"item,omitempty"`
	Series          *SeriesSummaryDTO    `json:"series,omitempty"`
	NewEpisodeCount int                  `json:"new_episode_count,omitempty"`
	LatestEpisode   *MediaItemSummaryDTO `json:"latest_episode,omitempty"`
}

type RecentlyAddedResponse struct {
	Body struct {
		Items []RecentlyAddedEntryDTO `json:"items"`
	}
}

type ItemDetailResponse struct {
	Body MediaItemDetailDTO
}

type RefreshItemInput struct {
	ID   string `path:"id"`
	Body struct {
		Title  string `json:"title,omitempty" maxLength:"200"`
		Year   *int   `json:"year,omitempty" minimum:"1880" maximum:"2200"`
		TMDBID string `json:"tmdb_id,omitempty" maxLength:"32"`
	}
}

type UpdateItemMetadataInput struct {
	ID   string `path:"id"`
	Body struct {
		Title         *string        `json:"title,omitempty" maxLength:"300"`
		SortTitle     *string        `json:"sort_title,omitempty" maxLength:"300" doc:"Empty derives it from the title"`
		OriginalTitle *string        `json:"original_title,omitempty" maxLength:"300"`
		Year          *int           `json:"year,omitempty" minimum:"0" maximum:"2200" doc:"0 clears the year"`
		Overview      *string        `json:"overview,omitempty" maxLength:"10000"`
		Tagline       *string        `json:"tagline,omitempty" maxLength:"500"`
		Rating        *float64       `json:"rating,omitempty" minimum:"0" maximum:"10"`
		ContentRating *string        `json:"content_rating,omitempty" maxLength:"32"`
		ReleaseDate   *string        `json:"release_date,omitempty" maxLength:"10" doc:"YYYY-MM-DD, or empty to clear"`
		Genres        *[]string      `json:"genres,omitempty" maxItems:"50"`
		Studios       *[]string      `json:"studios,omitempty" maxItems:"50"`
		Directors     *[]string      `json:"directors,omitempty" maxItems:"50"`
		Writers       *[]string      `json:"writers,omitempty" maxItems:"50"`
		Cast          *[]CastEditDTO `json:"cast,omitempty" maxItems:"100" doc:"Replaces the cast in order; members keep their TMDB headshot when the name is unchanged"`
		Edition       *string        `json:"edition,omitempty" maxLength:"100"`
		LockedFields  *[]string      `json:"locked_fields,omitempty" maxItems:"20" doc:"When given, replaces the item's lock list exactly (send [] to unlock everything); when omitted, every field in this request is added to the existing locks"`
	}
}

// CastEditDTO is one cast member in a metadata edit.
type CastEditDTO struct {
	Name string `json:"name" minLength:"1" maxLength:"100"`
	Role string `json:"role,omitempty" maxLength:"200"`
}

func toCastEdits(in *[]CastEditDTO) *[]library.CastEdit {
	if in == nil {
		return nil
	}
	out := make([]library.CastEdit, 0, len(*in))
	for _, c := range *in {
		out = append(out, library.CastEdit{Name: c.Name, Role: c.Role})
	}
	return &out
}

type SearchMetadataInput struct {
	Kind  string `query:"kind" enum:"movie,tv" default:"movie"`
	Query string `query:"q" required:"true" minLength:"1" maxLength:"200"`
	Year  int    `query:"year" minimum:"0" maximum:"2200"`
}

type SearchMetadataResponse struct {
	Body struct {
		Configured bool                            `json:"configured"`
		QueryType  string                          `json:"query_type" enum:"title,tmdb_id,imdb_id,number" doc:"How q was read: a title search, an explicit TMDB ID or themoviedb.org link, an IMDb ID or imdb.com link, or a bare number (searched both as a TMDB ID and as a title)"`
		Results    []metadata.MetadataSearchResult `json:"results"`
	}
}

func registerLibraryRoutes(r chi.Router, api huma.API, st *store.Store, libSvc *library.Service, authSvc *auth.Service, streamSvc *stream.Service, ratingsSvc *ratings.Service, hub *events.Hub, dataDir string) {
	huma.Register(api, huma.Operation{
		OperationID: "list-libraries",
		Method:      http.MethodGet,
		Path:        "/api/v1/libraries",
		Summary:     "List configured media libraries accessible to the current user",
		Tags:        []string{"Libraries"},
	}, func(ctx context.Context, _ *struct{}) (*LibrariesListResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		libs, err := libSvc.ListLibrariesFiltered(ctx, allowedIDs, !unrestricted, user.EffectiveMaxContentRating())
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list libraries", err)
		}
		out := &LibrariesListResponse{}
		out.Body.Libraries = make([]LibraryDTO, 0, len(libs))
		isAdmin := user.Role == "admin"
		for _, l := range libs {
			out.Body.Libraries = append(out.Body.Libraries, toLibraryDTO(l, scanStatusFor(user, libSvc.GetScanStatus(l.ID)), isAdmin))
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "create-library",
		Method:        http.MethodPost,
		Path:          "/api/v1/libraries",
		Summary:       "Register a media library directory (admin only)",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Libraries"},
	}, func(ctx context.Context, in *CreateLibraryInput) (*LibraryResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		paths := in.Body.Paths
		if len(paths) == 0 && strings.TrimSpace(in.Body.RootPath) != "" {
			paths = []string{in.Body.RootPath}
		}
		lib, err := libSvc.CreateLibraryWithConfig(ctx, in.Body.Name, in.Body.Kind, paths, in.Body.IgnorePatterns)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		hub.Publish(events.Event{Type: events.TypeLibraryCreated, LibraryID: lib.ID})
		return &LibraryResponse{Body: toLibraryDTO(lib, libSvc.GetScanStatus(lib.ID), true)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-library",
		Method:      http.MethodPatch,
		Path:        "/api/v1/libraries/{id}",
		Summary:     "Update a library's name, root folders, or ignore patterns (admin only)",
		Tags:        []string{"Libraries"},
	}, func(ctx context.Context, in *UpdateLibraryInput) (*LibraryResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		existing, err := libSvc.GetLibrary(ctx, in.ID)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		name := existing.Name
		if in.Body.Name != nil {
			name = *in.Body.Name
		}
		paths := existing.AllPaths()
		if in.Body.Paths != nil {
			paths = *in.Body.Paths
		}
		ignores := existing.IgnorePatterns
		if in.Body.IgnorePatterns != nil {
			ignores = *in.Body.IgnorePatterns
		}
		updated, err := libSvc.UpdateLibrary(ctx, in.ID, name, paths, ignores)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		hub.Publish(events.Event{Type: events.TypeLibraryUpdated, LibraryID: updated.ID})
		_ = st.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "admin.library_updated",
			ActorID:   user.ID,
			ClientIP:  clientIPFromContext(ctx),
			Detail:    fmt.Sprintf("library=%s name=%q paths=%d ignore_patterns=%d", updated.ID, updated.Name, len(updated.AllPaths()), len(updated.IgnorePatterns)),
		})
		return &LibraryResponse{Body: toLibraryDTO(updated, libSvc.GetScanStatus(updated.ID), true)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-library",
		Method:        http.MethodDelete,
		Path:          "/api/v1/libraries/{id}",
		Summary:       "Remove a library and its indexed catalog entries (admin only)",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Libraries"},
	}, func(ctx context.Context, in *LibraryIDInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if err := libSvc.DeleteLibrary(ctx, in.ID); err != nil {
			return nil, mapLibraryError(err)
		}
		hub.Publish(events.Event{Type: events.TypeLibraryDeleted, LibraryID: in.ID})
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "scan-library",
		Method:      http.MethodPost,
		Path:        "/api/v1/libraries/{id}/scan",
		Summary:     "Scan a media library for new, modified, or removed files (admin only)",
		Tags:        []string{"Libraries"},
	}, func(ctx context.Context, in *ScanLibraryInput) (*ScanStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		var (
			st  library.ScanStatus
			err error
		)
		if in.Sync {
			st, err = libSvc.ScanPathSync(ctx, in.ID, in.Path, in.Force)
		} else {
			st, err = libSvc.StartPathScanAsync(ctx, in.ID, in.Path, in.Force)
			if errors.Is(err, library.ErrScanRunning) {
				// Idempotent: a second request while a scan runs just reports the live status.
				st, err = libSvc.GetScanStatus(in.ID), nil
			}
		}
		if err != nil {
			return nil, mapLibraryError(err)
		}
		return &ScanStatusResponse{Body: st}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-library-scan",
		Method:      http.MethodGet,
		Path:        "/api/v1/libraries/{id}/scan",
		Summary:     "Get current or latest scan status for a library",
		Tags:        []string{"Libraries"},
	}, func(ctx context.Context, in *LibraryIDInput) (*ScanStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if _, err := libSvc.GetLibrary(ctx, in.ID); err != nil {
			return nil, mapLibraryError(err)
		}
		allowed, err := authSvc.CanAccessLibrary(ctx, user, in.ID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to check library access", err)
		}
		if !allowed {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		return &ScanStatusResponse{Body: scanStatusFor(user, libSvc.GetScanStatus(in.ID))}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-library-facets",
		Method:      http.MethodGet,
		Path:        "/api/v1/libraries/{id}/facets",
		Summary:     "List distinct filter values (genres, certifications, years, capabilities) available in a library",
		Tags:        []string{"Libraries"},
	}, func(ctx context.Context, in *LibraryIDInput) (*LibraryFacetsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if _, err := libSvc.GetLibrary(ctx, in.ID); err != nil {
			return nil, mapLibraryError(err)
		}
		allowed, err := authSvc.CanAccessLibrary(ctx, user, in.ID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to check library access", err)
		}
		if !allowed {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		facets, err := libSvc.GetLibraryFacets(ctx, in.ID, user.EffectiveMaxContentRating())
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to compute library facets", err)
		}
		return &LibraryFacetsResponse{Body: facets}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-recently-added",
		Method:      http.MethodGet,
		Path:        "/api/v1/libraries/{id}/recent",
		Summary:     "List a library's newest additions, grouping episodes of a series added together into one series card",
		Tags:        []string{"Libraries"},
	}, func(ctx context.Context, in *RecentlyAddedInput) (*RecentlyAddedResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if _, err := libSvc.GetLibrary(ctx, in.ID); err != nil {
			return nil, mapLibraryError(err)
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		if !unrestricted && !containsString(allowedIDs, in.ID) {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		entries, err := libSvc.RecentlyAdded(ctx, store.MediaListFilter{
			LibraryID:         in.ID,
			AllowedLibraryIDs: allowedIDs,
			RestrictLibraries: !unrestricted,
			MaxContentRating:  user.EffectiveMaxContentRating(),
			UserID:            user.ID,
		}, in.Limit)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list recently added media", err)
		}
		out := &RecentlyAddedResponse{}
		out.Body.Items = make([]RecentlyAddedEntryDTO, 0, len(entries))
		ratingKeys := make([]string, 0, len(entries))
		for _, e := range entries {
			if e.Series != nil {
				ratingKeys = append(ratingKeys, seriesExternalRatingKey(*e.Series), itemExternalRatingKey(e.Episodes[0]))
			} else if e.Item != nil {
				ratingKeys = append(ratingKeys, itemExternalRatingKey(*e.Item))
			}
		}
		extRatings := loadExternalRatingsForKeys(ctx, st, ratingKeys)
		for _, e := range entries {
			dto := RecentlyAddedEntryDTO{AddedAt: e.AddedAt, Watched: e.Watched}
			if e.Series != nil {
				series := toSeriesSummaryDTO(*e.Series)
				if extRatings != nil {
					series.ExternalRatings = extRatings[seriesExternalRatingKey(*e.Series)]
				}
				latest := toMediaSummaryDTO(e.Episodes[0])
				if extRatings != nil {
					latest.ExternalRatings = extRatings[itemExternalRatingKey(e.Episodes[0])]
				}
				dto.Type = "series"
				dto.Series = &series
				dto.NewEpisodeCount = len(e.Episodes)
				dto.LatestEpisode = &latest
			} else {
				item := toMediaSummaryDTO(*e.Item)
				if extRatings != nil {
					item.ExternalRatings = extRatings[itemExternalRatingKey(*e.Item)]
				}
				dto.Type = "item"
				dto.Item = &item
			}
			out.Body.Items = append(out.Body.Items, dto)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-items",
		Method:      http.MethodGet,
		Path:        "/api/v1/items",
		Summary:     "Browse and search indexed media items",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *ListItemsInput) (*ListItemsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		if !unrestricted && in.LibraryID != "" && !containsString(allowedIDs, in.LibraryID) {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		filter := store.MediaListFilter{
			LibraryID:         in.LibraryID,
			AllowedLibraryIDs: allowedIDs,
			RestrictLibraries: !unrestricted,
			MaxContentRating:  user.EffectiveMaxContentRating(),
			UserID:            user.ID,
			Kind:              in.Kind,
			Query:             in.Query,
			Genre:             in.Genre,
			Person:            in.Person,
			Studio:            in.Studio,
			ContentRating:     in.ContentRating,
			MinRating:         in.MinRating,
			RatingSource:      userRatingSource(ctx, ratingsSvc, user),
			Year:              in.Year,
			Decade:            in.Decade,
			Resolution:        in.Resolution,
			HDR:               in.HDR,
			DualAudio:         in.DualAudio,
			Watched:           in.Watched,
			Favorite:          in.Favorite,
			Standalone:        in.Standalone,
			Sort:              in.Sort,
			Limit:             in.Limit,
			Offset:            in.Offset,
		}
		items, total, err := libSvc.ListItems(ctx, filter)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list media items", err)
		}
		resp := buildItemsListResponse(items, total, in.Limit, in.Offset)
		if in.Letters {
			letters, err := libSvc.ItemLetters(ctx, filter)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to index media items by letter", err)
			}
			resp.Body.Letters = toTitleLetterDTOs(letters)
		}
		attachItemRatings(ctx, st, items, resp.Body.Items)
		return resp, nil
	})

	enrichItemDetail := func(ctx context.Context, user store.User, item store.MediaItem) MediaItemDetailDTO {
		detail := toMediaDetailDTO(item)
		detail.ExternalRatings = loadExternalRatingsForKeys(ctx, st, []string{itemExternalRatingKey(item)})[itemExternalRatingKey(item)]
		metadata.PopulateChapterThumbnails(dataDir, item.ID, detail.Chapters)
		if user.Role == "admin" {
			detail.FilePath = item.FilePath
		}
		if inWL, isFav, err := authSvc.GetItemMarks(ctx, user.ID, item.ID); err == nil {
			detail.InWatchlist = inWL
			detail.IsFavorite = isFav
		}
		if streamSvc != nil {
			if prog, err := streamSvc.GetProgress(ctx, user, item.ID); err == nil && (prog.PositionMS > 0 || prog.Completed || prog.PlayCount > 0) {
				detail.Progress = &ProgressDTO{
					ItemID:       prog.ItemID,
					PositionMS:   prog.PositionMS,
					DurationMS:   prog.DurationMS,
					Completed:    prog.Completed,
					PlayCount:    prog.PlayCount,
					LastPlayedAt: prog.LastPlayedAt,
				}
			}
			tracks := streamSvc.InspectItemTracks(ctx, user, item)
			detail.AudioTracks = tracks.AudioTracks
			detail.Subtitles = tracks.Subtitles
			detail.SelectedAudioIndex = tracks.SelectedAudioIndex
			detail.SelectedSubtitleIndex = tracks.SelectedSubtitleIndex
		}
		if siblings, err := libSvc.ListItemVersions(ctx, item.LibraryID, item.VersionGroupKey); err == nil && len(siblings) > 0 {
			detail.Versions = make([]MediaVersionSummaryDTO, 0, len(siblings))
			for _, s := range siblings {
				if s.ID != item.ID {
					if visible, err := st.CanUserAccessItemRating(ctx, user, s); err != nil || !visible {
						continue
					}
				}
				detail.Versions = append(detail.Versions, toMediaVersionSummaryDTO(s))
			}
			detail.VersionCount = len(detail.Versions)
		} else {
			detail.Versions = []MediaVersionSummaryDTO{toMediaVersionSummaryDTO(item)}
			detail.VersionCount = 1
		}
		if st != nil && st.IsCollectionsEnabled(ctx) {
			if allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user); err == nil {
				if cols, err := st.ListCollectionsForItem(ctx, item.ID, allowedIDs, !unrestricted, user.EffectiveMaxContentRating()); err == nil && len(cols) > 0 {
					detail.Collections = make([]CollectionRefDTO, 0, len(cols))
					for _, c := range cols {
						detail.Collections = append(detail.Collections, toCollectionRefDTO(c))
					}
				}
			}
		}
		return detail
	}

	huma.Register(api, huma.Operation{
		OperationID: "get-item",
		Method:      http.MethodGet,
		Path:        "/api/v1/items/{id}",
		Summary:     "Get full technical details and stream metadata for a media item",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *ItemIDInput) (*ItemDetailResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		item, err := libSvc.GetItem(ctx, in.ID)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		allowed, err := authSvc.CanAccessLibrary(ctx, user, item.LibraryID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to check library access", err)
		}
		if !allowed {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		if !canAccessItemRating(ctx, authSvc, user, item) {
			return nil, huma.Error403Forbidden("content is restricted by parental controls")
		}
		return &ItemDetailResponse{Body: enrichItemDetail(ctx, user, item)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-similar-items",
		Method:      http.MethodGet,
		Path:        "/api/v1/items/{id}/similar",
		Summary:     "Find locally indexed movies or series similar to a media item",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *SimilarItemsInput) (*SimilarItemsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		item, err := libSvc.GetItem(ctx, in.ID)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		allowed, err := authSvc.CanAccessLibrary(ctx, user, item.LibraryID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to check library access", err)
		}
		if !allowed {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		if !canAccessItemRating(ctx, authSvc, user, item) {
			return nil, huma.Error403Forbidden("content is restricted by parental controls")
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		simItems, simSeries, err := libSvc.FindSimilarMedia(ctx, item, allowedIDs, !unrestricted, in.Limit, user.EffectiveMaxContentRating())
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to find similar media", err)
		}
		out := &SimilarItemsResponse{}
		out.Body.Items = make([]MediaItemSummaryDTO, 0, len(simItems))
		for _, it := range simItems {
			out.Body.Items = append(out.Body.Items, toMediaSummaryDTO(it))
		}
		out.Body.Series = make([]SeriesSummaryDTO, 0, len(simSeries))
		for _, ss := range simSeries {
			out.Body.Series = append(out.Body.Series, toSeriesSummaryDTO(ss))
		}
		attachItemRatings(ctx, st, simItems, out.Body.Items)
		attachSeriesRatings(ctx, st, simSeries, out.Body.Series)
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "search-metadata",
		Method:      http.MethodGet,
		Path:        "/api/v1/metadata/search",
		Summary:     "Search TMDB for movie or TV metadata candidates before re-matching (admin only)",
		Description: "q is a title, a TMDB ID (`603`, `tmdb:603`, `{tmdbid-603}`, a themoviedb.org link) or an IMDb ID (`tt0133093`, an imdb.com link). Explicit IDs return at most the one title, marked `id_match`, and ignore year; a bare number is searched as both a TMDB ID and a title. An ID for the other kind of title (a TV show while identifying a movie) is a 422.",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *SearchMetadataInput) (*SearchMetadataResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		var yr *int
		if in.Year > 1880 {
			y := in.Year
			yr = &y
		}
		results, configured, err := libSvc.SearchMetadata(ctx, in.Kind, in.Query, yr)
		if err != nil {
			if errors.Is(err, metadata.ErrIDKindMismatch) {
				return nil, huma.Error422UnprocessableEntity(strings.TrimPrefix(err.Error(), metadata.ErrIDKindMismatch.Error()+": "))
			}
			return nil, huma.Error502BadGateway("metadata provider search failed", errors.New(urlredact.Address(err.Error())))
		}
		out := &SearchMetadataResponse{}
		out.Body.Configured = configured
		out.Body.QueryType = string(metadata.ParseIDQuery(in.Query).Type)
		out.Body.Results = results
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "refresh-item-metadata",
		Method:      http.MethodPost,
		Path:        "/api/v1/items/{id}/refresh",
		Summary:     "Re-probe and re-enrich metadata for a single item, with optional manual re-match (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *RefreshItemInput) (*ItemDetailResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		item, err := libSvc.RefreshItem(ctx, in.ID, in.Body.Title, in.Body.Year, in.Body.TMDBID)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		hub.Publish(events.Event{Type: events.TypeLibraryUpdated, LibraryID: item.LibraryID, Updated: 1})
		return &ItemDetailResponse{Body: enrichItemDetail(ctx, user, item)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-item-metadata",
		Method:      http.MethodPatch,
		Path:        "/api/v1/items/{id}/metadata",
		Summary:     "Edit and lock an item's metadata (admin only)",
		Description: "Sets descriptive fields by hand. Edited fields are locked so library scans, force re-scans and refreshes keep them, unless `locked_fields` is sent, which replaces the lock list as is (except `poster` and `backdrop`, which only the images endpoints change). Lockable fields: " + strings.Join(library.LockableFields, ", ") + ".",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *UpdateItemMetadataInput) (*ItemDetailResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		b := in.Body
		item, err := libSvc.UpdateItemMetadata(ctx, in.ID, library.MetadataEdit{
			Title: b.Title, SortTitle: b.SortTitle, OriginalTitle: b.OriginalTitle, Year: b.Year,
			Overview: b.Overview, Tagline: b.Tagline, Rating: b.Rating, ContentRating: b.ContentRating,
			ReleaseDate: b.ReleaseDate, Genres: b.Genres, Studios: b.Studios, Directors: b.Directors,
			Writers: b.Writers, Cast: toCastEdits(b.Cast), Edition: b.Edition, LockedFields: b.LockedFields,
		})
		if err != nil {
			return nil, mapLibraryError(err)
		}
		hub.Publish(events.Event{Type: events.TypeLibraryUpdated, LibraryID: item.LibraryID, Updated: 1})
		return &ItemDetailResponse{Body: enrichItemDetail(ctx, user, item)}, nil
	})

	registerImageRoutes(r, api, libSvc, authSvc, enrichItemDetail)

	// Binary chapter still thumbnail endpoint (enforces auth + per-user library ACL).
	// Binary trickplay sprite sheets (scrubbing previews) generated by maintenance.
	r.Get("/api/v1/items/{id}/trickplay/{sheet}", func(w http.ResponseWriter, req *http.Request) {
		user, _, ok := currentPrincipal(req.Context())
		if !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		sheet := chi.URLParam(req, "sheet")
		if !metadata.TrickplaySheetPattern.MatchString(sheet) {
			http.NotFound(w, req)
			return
		}
		item, err := libSvc.GetItem(req.Context(), chi.URLParam(req, "id"))
		if err != nil {
			http.NotFound(w, req)
			return
		}
		allowed, err := authSvc.CanAccessLibrary(req.Context(), user, item.LibraryID)
		if err != nil || !allowed {
			http.Error(w, "access to this library is restricted", http.StatusForbidden)
			return
		}
		if !canAccessItemRating(req.Context(), authSvc, user, item) {
			http.Error(w, "content is restricted by parental controls", http.StatusForbidden)
			return
		}
		if dataDir == "" {
			http.NotFound(w, req)
			return
		}
		sheetPath := filepath.Join(metadata.TrickplayDir(dataDir, item.ID), sheet)
		info, err := os.Stat(sheetPath)
		if err != nil || info.IsDir() {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", metadata.TrickplayContentType(sheet))
		// URLs carry ?v=<generated_at>, so regenerated sheets get new URLs.
		w.Header().Set("Cache-Control", "private, max-age=604800, immutable")
		http.ServeFile(w, req, sheetPath)
	})

	r.Get("/api/v1/items/{id}/artwork/chapters/{index}", func(w http.ResponseWriter, req *http.Request) {
		user, _, ok := currentPrincipal(req.Context())
		if !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		rawIndex := chi.URLParam(req, "index")
		idx, err := strconv.Atoi(rawIndex)
		if err != nil || idx < 0 || strconv.Itoa(idx) != rawIndex {
			http.NotFound(w, req)
			return
		}
		item, err := libSvc.GetItem(req.Context(), chi.URLParam(req, "id"))
		if err != nil {
			http.NotFound(w, req)
			return
		}
		allowed, err := authSvc.CanAccessLibrary(req.Context(), user, item.LibraryID)
		if err != nil || !allowed {
			http.Error(w, "access to this library is restricted", http.StatusForbidden)
			return
		}
		if !canAccessItemRating(req.Context(), authSvc, user, item) {
			http.Error(w, "content is restricted by parental controls", http.StatusForbidden)
			return
		}
		if dataDir == "" {
			http.NotFound(w, req)
			return
		}
		stillPath := filepath.Join(dataDir, "artwork", "chapters", item.ID, strconv.Itoa(idx)+".jpg")
		info, err := os.Stat(stillPath)
		if err != nil || info.IsDir() {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "private, max-age=604800")
		http.ServeFile(w, req, stillPath)
	})

	// Binary local artwork endpoint (strictly serves indexed poster/backdrop files).
	r.Get("/api/v1/items/{id}/artwork/{kind}", func(w http.ResponseWriter, req *http.Request) {
		user, _, ok := currentPrincipal(req.Context())
		if !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		item, err := libSvc.GetItem(req.Context(), chi.URLParam(req, "id"))
		if err != nil {
			http.NotFound(w, req)
			return
		}
		allowed, err := authSvc.CanAccessLibrary(req.Context(), user, item.LibraryID)
		if err != nil || !allowed {
			http.Error(w, "access to this library is restricted", http.StatusForbidden)
			return
		}
		if !canAccessItemRating(req.Context(), authSvc, user, item) {
			http.Error(w, "content is restricted by parental controls", http.StatusForbidden)
			return
		}
		var artPath string
		switch chi.URLParam(req, "kind") {
		case "poster":
			artPath = item.PosterPath
		case "backdrop":
			artPath = item.BackdropPath
		default:
			http.NotFound(w, req)
			return
		}
		if artPath == "" {
			http.NotFound(w, req)
			return
		}
		resolvedPath, fallback, err := libSvc.ResolveArtworkSized(req.Context(), artPath, parseArtworkWidth(req))
		if err != nil {
			switch {
			case errors.Is(err, library.ErrNotFound):
				http.NotFound(w, req)
			case errors.Is(err, context.DeadlineExceeded):
				w.Header().Set("Cache-Control", "no-store")
				http.Error(w, "upstream artwork timeout", http.StatusGatewayTimeout)
			default:
				w.Header().Set("Cache-Control", "no-store")
				http.Error(w, "artwork temporarily unavailable", http.StatusServiceUnavailable)
			}
			return
		}
		setArtworkCacheControl(w, fallback)
		http.ServeFile(w, req, resolvedPath)
	})

	// Authenticated lazily-cached cast/crew headshot endpoint.
	r.Get("/api/v1/artwork/people/{file}", func(w http.ResponseWriter, req *http.Request) {
		if _, _, ok := currentPrincipal(req.Context()); !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		photoPath, err := libSvc.GetPersonPhoto(req.Context(), chi.URLParam(req, "file"))
		if err != nil {
			switch {
			case errors.Is(err, library.ErrNotFound):
				http.NotFound(w, req)
			case errors.Is(err, context.DeadlineExceeded):
				w.Header().Set("Cache-Control", "no-store")
				http.Error(w, "upstream artwork timeout", http.StatusGatewayTimeout)
			default:
				w.Header().Set("Cache-Control", "no-store")
				http.Error(w, "artwork temporarily unavailable", http.StatusServiceUnavailable)
			}
			return
		}
		if photoPath == "" {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Cache-Control", "private, max-age=604800")
		http.ServeFile(w, req, photoPath)
	})
}

// scanStatusFor is the part of a scan's status user may see: file names and errors are for
// admins, and the file counts would give away hidden titles to someone with a content-rating cap.
func scanStatusFor(user store.User, scan library.ScanStatus) library.ScanStatus {
	if user.Role == "admin" {
		return scan
	}
	scan.LastError, scan.ErrorSamples, scan.TargetPath = "", nil, ""
	if user.EffectiveMaxContentRating() != "" {
		scan.Scanned, scan.Total, scan.Added, scan.Updated, scan.Removed, scan.Skipped, scan.Errors = 0, 0, 0, 0, 0, 0, 0
	}
	return scan
}

func toLibraryDTO(l store.Library, scan library.ScanStatus, isAdmin bool) LibraryDTO {
	rootPath := l.RootPath
	paths := l.AllPaths()
	if paths == nil {
		paths = []string{}
	}
	ignorePatterns := l.IgnorePatterns
	if ignorePatterns == nil {
		ignorePatterns = []string{}
	}
	if !isAdmin {
		rootPath = ""
		paths = []string{}
		ignorePatterns = []string{}
	}
	return LibraryDTO{
		ID:             l.ID,
		Name:           l.Name,
		Kind:           l.Kind,
		RootPath:       rootPath,
		Paths:          paths,
		IgnorePatterns: ignorePatterns,
		ItemCount:      l.ItemCount,
		Scan:           scan,
		CreatedAt:      l.CreatedAt,
	}
}

func toMediaSummaryDTO(m store.MediaItem) MediaItemSummaryDTO {
	var audioLangs []string
	if m.AudioLanguages != "" {
		for _, part := range strings.Split(m.AudioLanguages, ",") {
			if p := strings.TrimSpace(part); p != "" {
				audioLangs = append(audioLangs, p)
			}
		}
	}
	dto := MediaItemSummaryDTO{
		ID:                    m.ID,
		SearchScore:           m.SearchScore,
		LibraryID:             m.LibraryID,
		Kind:                  m.Kind,
		Title:                 m.Title,
		OriginalTitle:         m.OriginalTitle,
		Year:                  m.Year,
		SeriesTitle:           m.SeriesTitle,
		SeasonNumber:          m.SeasonNumber,
		EpisodeNumber:         m.EpisodeNumber,
		AbsoluteEpisodeNumber: m.AbsoluteEpisodeNumber,
		ReleaseGroup:          m.ReleaseGroup,
		Edition:               m.Edition,
		VersionLabel:          formatVersionLabel(m),
		VersionCount:          m.VersionCount,
		Container:             m.Container,
		DurationMS:            m.DurationMS,
		VideoCodec:            m.VideoCodec,
		VideoWidth:            m.VideoWidth,
		VideoHeight:           m.VideoHeight,
		VideoHDR:              m.VideoHDR,
		AudioCodec:            m.AudioCodec,
		AudioChannels:         m.AudioChannels,
		AudioLanguages:        audioLangs,
		DualAudio:             len(audioLangs) >= 2,
		Overview:              m.Overview,
		Rating:                m.Rating,
		RatingVotes:           m.RatingVotes,
		ContentRating:         m.ContentRating,
		Genres:                decodeStringList(m.GenresJSON),
		CreatedAt:             m.CreatedAt,
	}
	if m.PosterPath != "" {
		dto.PosterURL = itemArtworkURL(m.ID, "poster", m.PosterPath)
	}
	if m.BackdropPath != "" {
		dto.BackdropURL = itemArtworkURL(m.ID, "backdrop", m.BackdropPath)
	}
	return dto
}

func toMediaDetailDTO(item store.MediaItem) MediaItemDetailDTO {
	var streams []metadata.StreamInfo
	if item.StreamsJSON != "" {
		_ = json.Unmarshal([]byte(item.StreamsJSON), &streams)
	}
	if streams == nil {
		streams = []metadata.StreamInfo{}
	}
	var chapters []metadata.ChapterInfo
	if item.ChaptersJSON != "" {
		_ = json.Unmarshal([]byte(item.ChaptersJSON), &chapters)
	}
	if chapters == nil {
		chapters = []metadata.ChapterInfo{}
	}
	var genres []string
	if item.GenresJSON != "" {
		_ = json.Unmarshal([]byte(item.GenresJSON), &genres)
	}
	if genres == nil {
		genres = []string{}
	}
	directors := decodeStringList(item.DirectorsJSON)
	writers := decodeStringList(item.WritersJSON)
	studios := decodeStringList(item.StudiosJSON)
	cast := decodeCreditPeople(item.CastJSON)
	return MediaItemDetailDTO{
		MediaItemSummaryDTO: toMediaSummaryDTO(item),
		Tagline:             item.Tagline,
		ContentRating:       item.ContentRating,
		ReleaseDate:         item.ReleaseDate,
		Genres:              genres,
		Directors:           directors,
		Writers:             writers,
		Studios:             studios,
		Cast:                cast,
		TMDBID:              item.TMDBID,
		IMDBID:              item.IMDBID,
		SortTitle:           item.SortTitle,
		LockedFields:        lockedFieldsOrEmpty(item.LockedFields),
		FileSize:            item.FileSize,
		Bitrate:             item.Bitrate,
		Streams:             streams,
		Chapters:            chapters,
		AudioTracks:         []stream.AudioTrackDTO{},
		Subtitles:           []stream.SubtitleStreamDTO{},
		Versions:            []MediaVersionSummaryDTO{},
	}
}

func toMediaVersionSummaryDTO(m store.MediaItem) MediaVersionSummaryDTO {
	return MediaVersionSummaryDTO{
		ID:            m.ID,
		Edition:       m.Edition,
		VersionLabel:  formatVersionLabel(m),
		Container:     m.Container,
		VideoCodec:    m.VideoCodec,
		VideoWidth:    m.VideoWidth,
		VideoHeight:   m.VideoHeight,
		VideoHDR:      m.VideoHDR,
		AudioCodec:    m.AudioCodec,
		AudioChannels: m.AudioChannels,
		Bitrate:       m.Bitrate,
		FileSize:      m.FileSize,
		DurationMS:    m.DurationMS,
	}
}

// formatVersionLabel builds a concise human-readable technical label for a media file,
// e.g. "4K HDR10 · HEVC · 24.5 Mbps" or "1080p · H.264".
func formatVersionLabel(m store.MediaItem) string {
	var parts []string

	res := ""
	switch {
	case m.VideoWidth >= 3200 || m.VideoHeight >= 2000:
		res = "4K"
	case m.VideoWidth >= 1800 || m.VideoHeight >= 1000:
		res = "1080p"
	case m.VideoWidth >= 1200 || m.VideoHeight >= 700:
		res = "720p"
	case m.VideoWidth >= 700 || m.VideoHeight >= 460:
		res = "480p"
	case m.VideoHeight > 0:
		res = fmt.Sprintf("%dp", m.VideoHeight)
	}

	hdr := ""
	switch strings.ToLower(strings.TrimSpace(m.VideoHDR)) {
	case "", "sdr":
	case "dolby_vision", "dovi", "dv", "dolby vision":
		hdr = "Dolby Vision"
	case "hdr10+", "hdr10plus":
		hdr = "HDR10+"
	case "hdr10":
		hdr = "HDR10"
	case "hlg":
		hdr = "HLG"
	case "hdr":
		hdr = "HDR"
	default:
		hdr = strings.TrimSpace(m.VideoHDR)
	}

	if res != "" && hdr != "" {
		parts = append(parts, res+" "+hdr)
	} else if res != "" {
		parts = append(parts, res)
	} else if hdr != "" {
		parts = append(parts, hdr)
	}

	codec := ""
	switch strings.ToLower(strings.TrimSpace(m.VideoCodec)) {
	case "":
	case "hevc", "h265", "h.265", "x265":
		codec = "HEVC"
	case "h264", "h.264", "avc", "x264":
		codec = "H.264"
	case "av1":
		codec = "AV1"
	case "vp9":
		codec = "VP9"
	case "mpeg2video", "mpeg2":
		codec = "MPEG-2"
	case "vc1":
		codec = "VC-1"
	default:
		codec = strings.ToUpper(strings.TrimSpace(m.VideoCodec))
	}
	if codec != "" {
		parts = append(parts, codec)
	}

	if m.Bitrate >= 1_000_000 {
		parts = append(parts, fmt.Sprintf("%.1f Mbps", float64(m.Bitrate)/1_000_000.0))
	} else if m.Bitrate >= 1_000 {
		parts = append(parts, fmt.Sprintf("%d kbps", m.Bitrate/1_000))
	}

	if len(parts) == 0 && m.Container != "" {
		parts = append(parts, strings.ToUpper(strings.TrimSpace(m.Container)))
	}
	return strings.Join(parts, " · ")
}

func lockedFieldsOrEmpty(fields []string) []string {
	if fields == nil {
		return []string{}
	}
	return fields
}

func decodeStringList(raw string) []string {
	var list []string
	if raw != "" && raw != "[]" {
		_ = json.Unmarshal([]byte(raw), &list)
	}
	if list == nil {
		return []string{}
	}
	return list
}

func decodeCreditPeople(raw string) []CreditPersonDTO {
	var people []metadata.CreditPerson
	if raw != "" && raw != "[]" {
		_ = json.Unmarshal([]byte(raw), &people)
	}
	out := make([]CreditPersonDTO, 0, len(people))
	for _, p := range people {
		dto := CreditPersonDTO{
			Name:       p.Name,
			Role:       p.Role,
			Department: p.Department,
		}
		if clean := strings.TrimPrefix(strings.TrimSpace(p.ProfilePath), "/"); clean != "" && !strings.Contains(clean, "/") {
			dto.PhotoURL = "/api/v1/artwork/people/" + clean
		}
		out = append(out, dto)
	}
	return out
}

func containsString(list []string, target string) bool {
	for _, s := range list {
		if s == target {
			return true
		}
	}
	return false
}

func mapLibraryError(err error) error {
	switch {
	case errors.Is(err, library.ErrNotFound):
		return huma.Error404NotFound("library or media item not found")
	case errors.Is(err, library.ErrAlreadyExists):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, library.ErrInvalidPath), errors.Is(err, library.ErrInvalidMetadata):
		return huma.Error422UnprocessableEntity(err.Error())
	case errors.Is(err, library.ErrSeriesTitleTaken):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, library.ErrScanRunning):
		return huma.Error409Conflict("library scan is already running")
	default:
		return huma.Error500InternalServerError("internal library error", err)
	}
}

// canAccessItemRating applies parental controls to a single item using its effective content
// rating. Lookup errors deny access (fail closed).
func canAccessItemRating(ctx context.Context, authSvc *auth.Service, user store.User, item store.MediaItem) bool {
	ok, err := authSvc.CanAccessItemRating(ctx, user, item)
	return err == nil && ok
}
