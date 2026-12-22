package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
)

type SeriesTrackPrefDTO struct {
	HasOverride      bool      `json:"has_override"`
	LibraryID        string    `json:"library_id"`
	SeriesTitle      string    `json:"series_title"`
	AudioLanguage    string    `json:"audio_language,omitempty"`
	AudioTitle       string    `json:"audio_title,omitempty"`
	SubtitleMode     string    `json:"subtitle_mode,omitempty"` // "" | "off" | "track"
	SubtitleLanguage string    `json:"subtitle_language,omitempty"`
	SubtitleTitle    string    `json:"subtitle_title,omitempty"`
	SubtitleForced   bool      `json:"subtitle_forced,omitempty"`
	UpdatedAt        time.Time `json:"updated_at,omitempty"`
}

type SeriesTrackPrefResponse struct {
	Body SeriesTrackPrefDTO
}

type UpdateSeriesTrackPrefInput struct {
	Body struct {
		LibraryID        string  `json:"library_id" minLength:"1"`
		SeriesTitle      string  `json:"series_title" minLength:"1" maxLength:"300"`
		AudioLanguage    *string `json:"audio_language,omitempty"`
		AudioTitle       *string `json:"audio_title,omitempty"`
		SubtitleMode     *string `json:"subtitle_mode,omitempty" enum:",off,track"`
		SubtitleLanguage *string `json:"subtitle_language,omitempty"`
		SubtitleTitle    *string `json:"subtitle_title,omitempty"`
		SubtitleForced   *bool   `json:"subtitle_forced,omitempty"`
	}
}

type ItemSubtitlesMutationDTO struct {
	Subtitles []stream.SubtitleStreamDTO `json:"subtitles"`
	Added     *library.SubtitleTrack     `json:"added,omitempty"`
}

type ItemSubtitlesMutationResponse struct {
	Body ItemSubtitlesMutationDTO
}

type DeleteItemSubtitleInput struct {
	ID       string `path:"id"`
	Index    int    `path:"index" minimum:"0"`
	FileName string `query:"file_name" doc:"Delete only if this is still the file at that index; otherwise 409"`
}

func toSeriesTrackPrefDTO(p store.SeriesTrackPreference, hasOverride bool) SeriesTrackPrefDTO {
	return SeriesTrackPrefDTO{
		HasOverride:      hasOverride,
		LibraryID:        p.LibraryID,
		SeriesTitle:      p.SeriesTitle,
		AudioLanguage:    p.AudioLanguage,
		AudioTitle:       p.AudioTitle,
		SubtitleMode:     p.SubtitleMode,
		SubtitleLanguage: p.SubtitleLanguage,
		SubtitleTitle:    p.SubtitleTitle,
		SubtitleForced:   p.SubtitleForced,
		UpdatedAt:        p.UpdatedAt,
	}
}

func mapSubtitleError(err error) error {
	switch {
	case errors.Is(err, library.ErrNotFound), errors.Is(err, library.ErrSubtitleNotFound):
		return huma.Error404NotFound(err.Error())
	case errors.Is(err, library.ErrSubtitleChanged):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, library.ErrInvalidSubtitle):
		return huma.Error422UnprocessableEntity(err.Error())
	default:
		return huma.Error500InternalServerError("subtitle operation failed", err)
	}
}

func inspectSubtitlesList(ctx context.Context, streamSvc *stream.Service, user store.User, item store.MediaItem) []stream.SubtitleStreamDTO {
	if streamSvc == nil {
		return []stream.SubtitleStreamDTO{}
	}
	tracks := streamSvc.InspectItemTracks(ctx, user, item)
	if tracks.Subtitles == nil {
		return []stream.SubtitleStreamDTO{}
	}
	return tracks.Subtitles
}

func registerSubtitleAndTrackRoutes(r chi.Router, api huma.API, libSvc *library.Service, streamSvc *stream.Service, hub *events.Hub) {
	if streamSvc != nil {
		huma.Register(api, huma.Operation{
			OperationID: "get-series-track-preferences",
			Method:      http.MethodGet,
			Path:        "/api/v1/series/track-preferences",
			Summary:     "Get remembered audio and subtitle track preferences for a series",
			Tags:        []string{"Playback"},
		}, func(ctx context.Context, in *SeriesRefInput) (*SeriesTrackPrefResponse, error) {
			user, _, ok := currentPrincipal(ctx)
			if !ok {
				return nil, huma.Error401Unauthorized("authentication required")
			}
			pref, exists, err := streamSvc.GetSeriesTrackPreference(ctx, user, in.LibraryID, in.Title)
			if err != nil {
				return nil, mapStreamError(err)
			}
			return &SeriesTrackPrefResponse{Body: toSeriesTrackPrefDTO(pref, exists)}, nil
		})

		huma.Register(api, huma.Operation{
			OperationID: "update-series-track-preferences",
			Method:      http.MethodPut,
			Path:        "/api/v1/series/track-preferences",
			Summary:     "Save remembered audio and/or subtitle track preferences for a series",
			Tags:        []string{"Playback"},
		}, func(ctx context.Context, in *UpdateSeriesTrackPrefInput) (*SeriesTrackPrefResponse, error) {
			user, _, ok := currentPrincipal(ctx)
			if !ok {
				return nil, huma.Error401Unauthorized("authentication required")
			}
			pref, err := streamSvc.SetSeriesTrackPreference(ctx, user, in.Body.LibraryID, in.Body.SeriesTitle, stream.SeriesTrackPreferenceUpdate{
				AudioLanguage:    in.Body.AudioLanguage,
				AudioTitle:       in.Body.AudioTitle,
				SubtitleMode:     in.Body.SubtitleMode,
				SubtitleLanguage: in.Body.SubtitleLanguage,
				SubtitleTitle:    in.Body.SubtitleTitle,
				SubtitleForced:   in.Body.SubtitleForced,
			})
			if err != nil {
				return nil, mapStreamError(err)
			}
			if hub != nil {
				hub.Publish(events.Event{Type: events.TypeUserStateChanged, UserID: user.ID, Reason: events.ReasonProgress})
			}
			return &SeriesTrackPrefResponse{Body: toSeriesTrackPrefDTO(pref, true)}, nil
		})

		huma.Register(api, huma.Operation{
			OperationID:   "delete-series-track-preferences",
			Method:        http.MethodDelete,
			Path:          "/api/v1/series/track-preferences",
			Summary:       "Clear remembered audio and subtitle track preferences for a series",
			DefaultStatus: http.StatusNoContent,
			Tags:          []string{"Playback"},
		}, func(ctx context.Context, in *SeriesRefInput) (*struct{}, error) {
			user, _, ok := currentPrincipal(ctx)
			if !ok {
				return nil, huma.Error401Unauthorized("authentication required")
			}
			if err := streamSvc.ClearSeriesTrackPreference(ctx, user, in.LibraryID, in.Title); err != nil {
				return nil, mapStreamError(err)
			}
			if hub != nil {
				hub.Publish(events.Event{Type: events.TypeUserStateChanged, UserID: user.ID, Reason: events.ReasonProgress})
			}
			return nil, nil
		})
	}

	if libSvc == nil {
		return
	}

	huma.Register(api, huma.Operation{
		OperationID: "delete-item-subtitle",
		Method:      http.MethodDelete,
		Path:        "/api/v1/items/{id}/subtitles/{index}",
		Summary:     "Delete a sidecar subtitle file for an item (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *DeleteItemSubtitleInput) (*ItemSubtitlesMutationResponse, error) {
		user, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		item, err := libSvc.DeleteSidecarSubtitle(ctx, in.ID, in.Index, in.FileName)
		if err != nil {
			return nil, mapSubtitleError(err)
		}
		if hub != nil {
			hub.Publish(events.Event{Type: events.TypeLibraryUpdated, LibraryID: item.LibraryID, Updated: 1})
		}
		return &ItemSubtitlesMutationResponse{
			Body: ItemSubtitlesMutationDTO{
				Subtitles: inspectSubtitlesList(ctx, streamSvc, user, item),
			},
		}, nil
	})

	// Multipart / raw sidecar subtitle upload (admin only, same pattern as custom artwork uploads).
	r.Post("/api/v1/items/{id}/subtitles/upload", func(w http.ResponseWriter, req *http.Request) {
		user, ok := adminFromRequest(w, req)
		if !ok {
			return
		}
		itemID := chi.URLParam(req, "id")
		limit := int64(library.MaxSubtitleUploadBytes)

		var data []byte
		var fileName string
		var lang string
		var forced, sdh bool
		var err error

		if ct := req.Header.Get("Content-Type"); strings.HasPrefix(strings.ToLower(ct), "multipart/form-data") {
			req.Body = http.MaxBytesReader(w, req.Body, limit+(64<<10))
			if err := req.ParseMultipartForm(limit); err != nil {
				writeJSONError(w, http.StatusRequestEntityTooLarge, "subtitle upload too large or malformed")
				return
			}
			f, hdr, ferr := req.FormFile("file")
			if ferr != nil {
				f, hdr, ferr = req.FormFile("subtitle")
			}
			if ferr != nil {
				writeJSONError(w, http.StatusUnprocessableEntity, "multipart form must include a 'file' or 'subtitle' field")
				return
			}
			defer f.Close()
			if hdr != nil {
				fileName = hdr.Filename
			}
			lang = req.FormValue("language")
			forced, _ = strconv.ParseBool(req.FormValue("forced"))
			sdh, _ = strconv.ParseBool(req.FormValue("sdh"))
			data, err = io.ReadAll(io.LimitReader(f, limit+1))
		} else {
			req.Body = http.MaxBytesReader(w, req.Body, limit+1024)
			fileName = req.URL.Query().Get("filename")
			lang = req.URL.Query().Get("language")
			forced, _ = strconv.ParseBool(req.URL.Query().Get("forced"))
			sdh, _ = strconv.ParseBool(req.URL.Query().Get("sdh"))
			data, err = io.ReadAll(io.LimitReader(req.Body, limit+1))
		}
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				writeJSONError(w, http.StatusRequestEntityTooLarge, "subtitle upload exceeds 5 MiB")
				return
			}
			writeJSONError(w, http.StatusBadRequest, "failed to read subtitle upload")
			return
		}
		if len(data) > library.MaxSubtitleUploadBytes {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "subtitle upload exceeds 5 MiB")
			return
		}

		format := req.URL.Query().Get("format")
		if format == "" && fileName != "" {
			format = strings.TrimPrefix(strings.ToLower(filepath.Ext(fileName)), ".")
		}
		if format == "" {
			writeJSONError(w, http.StatusUnprocessableEntity, "subtitle format is required (.srt, .vtt, .ass, or .ssa)")
			return
		}

		item, track, err := libSvc.SaveSidecarSubtitle(req.Context(), itemID, format, lang, forced, sdh, data)
		if err != nil {
			switch {
			case errors.Is(err, library.ErrNotFound):
				writeJSONError(w, http.StatusNotFound, "media item not found")
			case errors.Is(err, library.ErrInvalidSubtitle):
				writeJSONError(w, http.StatusUnprocessableEntity, err.Error())
			default:
				writeJSONError(w, http.StatusInternalServerError, "failed to save subtitle")
			}
			return
		}
		if hub != nil {
			hub.Publish(events.Event{Type: events.TypeLibraryUpdated, LibraryID: item.LibraryID, Updated: 1})
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(ItemSubtitlesMutationDTO{
			Subtitles: inspectSubtitlesList(req.Context(), streamSvc, user, item),
			Added:     &track,
		})
	})
}
