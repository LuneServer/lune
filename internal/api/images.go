package api

import (
	"context"
	"encoding/json"
	"errors"
	"hash/fnv"
	"io"
	"net/http"
	"strconv"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/urlredact"
)

// artVersion is a short cache key for an artwork path, so artwork URLs change exactly when the
// image file behind them does (artwork is cached for a day).
func artVersion(path string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(path))
	return strconv.FormatUint(uint64(h.Sum32()), 36)
}

func parseArtworkWidth(req *http.Request) int {
	raw := req.URL.Query().Get("w")
	if raw == "" {
		return 0
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return 0
	}
	return n
}

func setArtworkCacheControl(w http.ResponseWriter, fallback bool) {
	if fallback {
		w.Header().Set("Cache-Control", "no-store")
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=86400")
}

func itemArtworkURL(itemID, kind, path string) string {
	return "/api/v1/items/" + itemID + "/artwork/" + kind + "?v=" + artVersion(path)
}

func seriesArtworkURL(overrideID, kind, path string) string {
	return "/api/v1/series/artwork/" + overrideID + "/" + kind + "?v=" + artVersion(path)
}

type ImageOptionsDTO struct {
	Configured bool                      `json:"configured" doc:"Whether TMDB is configured; uploads work either way"`
	MediaType  string                    `json:"media_type" enum:"movie,tv"`
	TMDBID     string                    `json:"tmdb_id,omitempty" doc:"Empty when the title has no TMDB match, so there are no candidates"`
	Candidates []metadata.ImageCandidate `json:"candidates"`
}

type ImageOptionsResponse struct {
	Body ImageOptionsDTO
}

func toImageOptionsDTO(o library.ImageOptions) ImageOptionsDTO {
	c := o.Candidates
	if c == nil {
		c = []metadata.ImageCandidate{}
	}
	return ImageOptionsDTO{Configured: o.Configured, MediaType: o.MediaType, TMDBID: o.TMDBID, Candidates: c}
}

type ItemImageKindInput struct {
	ID   string `path:"id"`
	Kind string `path:"kind" enum:"poster,backdrop"`
}

type ChooseItemImageInput struct {
	ID   string `path:"id"`
	Kind string `path:"kind" enum:"poster,backdrop"`
	Body struct {
		TMDBPath string `json:"tmdb_path" minLength:"2" maxLength:"140" doc:"A candidate's file_path"`
	}
}

type SeriesRefInput struct {
	LibraryID string `query:"library_id" required:"true" minLength:"1"`
	Title     string `query:"title" required:"true" minLength:"1"`
}

type SeriesImageKindInput struct {
	Kind      string `path:"kind" enum:"poster,backdrop"`
	LibraryID string `query:"library_id" required:"true" minLength:"1"`
	Title     string `query:"title" required:"true" minLength:"1"`
}

type ChooseSeriesImageInput struct {
	Kind string `path:"kind" enum:"poster,backdrop"`
	Body struct {
		LibraryID string `json:"library_id" minLength:"1"`
		Title     string `json:"title" minLength:"1"`
		TMDBPath  string `json:"tmdb_path" minLength:"2" maxLength:"140" doc:"A candidate's file_path"`
	}
}

type SeriesImagesResponse struct {
	Body struct {
		LibraryID    string   `json:"library_id"`
		Title        string   `json:"title"`
		PosterURL    string   `json:"poster_url,omitempty" doc:"Set while the poster is locked"`
		BackdropURL  string   `json:"backdrop_url,omitempty" doc:"Set while the backdrop is locked"`
		LockedFields []string `json:"locked_fields"`
	}
}

func seriesImagesBody(libraryID, title string, o store.SeriesOverride) *SeriesImagesResponse {
	out := &SeriesImagesResponse{}
	out.Body.LibraryID = libraryID
	out.Body.Title = title
	out.Body.LockedFields = lockedFieldsOrEmpty(o.LockedFields)
	if o.ID != "" && o.Locked(library.FieldPoster) && o.PosterPath != "" {
		out.Body.PosterURL = seriesArtworkURL(o.ID, "poster", o.PosterPath)
	}
	if o.ID != "" && o.Locked(library.FieldBackdrop) && o.BackdropPath != "" {
		out.Body.BackdropURL = seriesArtworkURL(o.ID, "backdrop", o.BackdropPath)
	}
	return out
}

func requireAdmin(ctx context.Context) (store.User, error) {
	user, _, ok := currentPrincipal(ctx)
	if !ok {
		return store.User{}, huma.Error401Unauthorized("authentication required")
	}
	if user.Role != "admin" {
		return store.User{}, huma.Error403Forbidden("administrator privileges required")
	}
	return user, nil
}

func mapImageError(err error) error {
	switch {
	case errors.Is(err, library.ErrInvalidImage), errors.Is(err, library.ErrImagesUnavailable):
		return huma.Error422UnprocessableEntity(err.Error())
	case errors.Is(err, context.DeadlineExceeded):
		return huma.Error504GatewayTimeout("TMDB did not respond in time")
	case errors.Is(err, library.ErrNotFound):
		return mapLibraryError(err)
	default:
		return huma.Error502BadGateway("image provider request failed", errors.New(urlredact.Address(err.Error())))
	}
}

// readImageUpload reads a raw or multipart (field "image" or "file") image body.
func readImageUpload(w http.ResponseWriter, req *http.Request) ([]byte, bool) {
	limit := int64(library.MaxImageUploadBytes)
	var data []byte
	var err error
	if ct := req.Header.Get("Content-Type"); len(ct) >= 19 && ct[:19] == "multipart/form-data" {
		req.Body = http.MaxBytesReader(w, req.Body, limit+(64<<10))
		if err := req.ParseMultipartForm(limit); err != nil {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "image upload too large or malformed")
			return nil, false
		}
		f, _, ferr := req.FormFile("image")
		if ferr != nil {
			f, _, ferr = req.FormFile("file")
		}
		if ferr != nil {
			writeJSONError(w, http.StatusUnprocessableEntity, "multipart form must include an 'image' or 'file' field")
			return nil, false
		}
		defer f.Close()
		data, err = io.ReadAll(io.LimitReader(f, limit+1))
	} else {
		req.Body = http.MaxBytesReader(w, req.Body, limit+1024)
		data, err = io.ReadAll(io.LimitReader(req.Body, limit+1))
	}
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "image upload exceeds 10 MiB")
			return nil, false
		}
		writeJSONError(w, http.StatusBadRequest, "failed to read image upload")
		return nil, false
	}
	return data, true
}

func writeUploadError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, library.ErrNotFound):
		writeJSONError(w, http.StatusNotFound, "library, series or media item not found")
	case errors.Is(err, library.ErrInvalidImage):
		writeJSONError(w, http.StatusUnprocessableEntity, err.Error())
	default:
		writeJSONError(w, http.StatusInternalServerError, "failed to store image")
	}
}

func adminFromRequest(w http.ResponseWriter, req *http.Request) (store.User, bool) {
	user, _, ok := currentPrincipal(req.Context())
	if !ok {
		writeJSONError(w, http.StatusUnauthorized, "authentication required")
		return store.User{}, false
	}
	if user.Role != "admin" {
		writeJSONError(w, http.StatusForbidden, "administrator privileges required")
		return store.User{}, false
	}
	return user, true
}

func registerImageRoutes(r chi.Router, api huma.API, libSvc *library.Service, authSvc *auth.Service, itemDetail func(context.Context, store.User, store.MediaItem) MediaItemDetailDTO) {
	huma.Register(api, huma.Operation{
		OperationID: "list-item-images",
		Method:      http.MethodGet,
		Path:        "/api/v1/items/{id}/images",
		Summary:     "List TMDB posters and backdrops to choose from for an item (admin only)",
		Description: "An episode lists its show's artwork. The item's current artwork is on item detail (`poster_url`, `backdrop_url`); `locked_fields` says whether `poster`/`backdrop` are locked.",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *ItemIDInput) (*ImageOptionsResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		opts, err := libSvc.ListItemImages(ctx, in.ID)
		if err != nil {
			return nil, mapImageError(err)
		}
		return &ImageOptionsResponse{Body: toImageOptionsDTO(opts)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "choose-item-image",
		Method:      http.MethodPut,
		Path:        "/api/v1/items/{id}/images/{kind}",
		Summary:     "Use a TMDB image as an item's poster or backdrop and lock it (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *ChooseItemImageInput) (*ItemDetailResponse, error) {
		user, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		item, err := libSvc.ChooseItemImage(ctx, in.ID, in.Kind, in.Body.TMDBPath)
		if err != nil {
			return nil, mapImageError(err)
		}
		return &ItemDetailResponse{Body: itemDetail(ctx, user, item)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "reset-item-image",
		Method:      http.MethodDelete,
		Path:        "/api/v1/items/{id}/images/{kind}",
		Summary:     "Unlock an item's poster or backdrop and restore local or TMDB artwork (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *ItemImageKindInput) (*ItemDetailResponse, error) {
		user, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		item, err := libSvc.ResetItemImage(ctx, in.ID, in.Kind)
		if err != nil {
			return nil, mapImageError(err)
		}
		return &ItemDetailResponse{Body: itemDetail(ctx, user, item)}, nil
	})

	// Raw upload: JPEG/PNG/WebP up to 10 MiB, as the body or a multipart "image"/"file" field.
	r.Put("/api/v1/items/{id}/images/{kind}/upload", func(w http.ResponseWriter, req *http.Request) {
		user, ok := adminFromRequest(w, req)
		if !ok {
			return
		}
		data, ok := readImageUpload(w, req)
		if !ok {
			return
		}
		item, err := libSvc.UploadItemImage(req.Context(), chi.URLParam(req, "id"), chi.URLParam(req, "kind"), data)
		if err != nil {
			writeUploadError(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(itemDetail(req.Context(), user, item))
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-series-images",
		Method:      http.MethodGet,
		Path:        "/api/v1/series/images",
		Summary:     "List TMDB posters and backdrops to choose from for a series (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *SeriesRefInput) (*ImageOptionsResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		opts, err := libSvc.ListSeriesImages(ctx, in.LibraryID, in.Title)
		if err != nil {
			return nil, mapImageError(err)
		}
		return &ImageOptionsResponse{Body: toImageOptionsDTO(opts)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "choose-series-image",
		Method:      http.MethodPut,
		Path:        "/api/v1/series/images/{kind}",
		Summary:     "Use a TMDB image as a series' poster or backdrop and lock it (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *ChooseSeriesImageInput) (*SeriesImagesResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		o, err := libSvc.ChooseSeriesImage(ctx, in.Body.LibraryID, in.Body.Title, in.Kind, in.Body.TMDBPath)
		if err != nil {
			return nil, mapImageError(err)
		}
		return seriesImagesBody(in.Body.LibraryID, in.Body.Title, o), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "reset-series-image",
		Method:      http.MethodDelete,
		Path:        "/api/v1/series/images/{kind}",
		Summary:     "Unlock a series' poster or backdrop so the episodes' artwork shows again (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *SeriesImageKindInput) (*SeriesImagesResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		o, err := libSvc.ResetSeriesImage(ctx, in.LibraryID, in.Title, in.Kind)
		if err != nil {
			return nil, mapImageError(err)
		}
		return seriesImagesBody(in.LibraryID, in.Title, o), nil
	})

	r.Put("/api/v1/series/images/{kind}/upload", func(w http.ResponseWriter, req *http.Request) {
		if _, ok := adminFromRequest(w, req); !ok {
			return
		}
		libraryID, title := req.URL.Query().Get("library_id"), req.URL.Query().Get("title")
		if libraryID == "" || title == "" {
			writeJSONError(w, http.StatusUnprocessableEntity, "library_id and title query parameters are required")
			return
		}
		data, ok := readImageUpload(w, req)
		if !ok {
			return
		}
		o, err := libSvc.UploadSeriesImage(req.Context(), libraryID, title, chi.URLParam(req, "kind"), data)
		if err != nil {
			writeUploadError(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(seriesImagesBody(libraryID, title, o).Body)
	})

	// Locked series artwork, by override ID (enforces auth + library ACL).
	r.Get("/api/v1/series/artwork/{id}/{kind}", func(w http.ResponseWriter, req *http.Request) {
		user, _, ok := currentPrincipal(req.Context())
		if !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		o, err := libSvc.GetSeriesOverrideByID(req.Context(), chi.URLParam(req, "id"))
		if err != nil {
			http.NotFound(w, req)
			return
		}
		allowed, err := authSvc.CanAccessLibrary(req.Context(), user, o.LibraryID)
		if err != nil || !allowed {
			http.Error(w, "access to this library is restricted", http.StatusForbidden)
			return
		}
		var path string
		switch chi.URLParam(req, "kind") {
		case "poster":
			if o.Locked(library.FieldPoster) {
				path = o.PosterPath
			}
		case "backdrop":
			if o.Locked(library.FieldBackdrop) {
				path = o.BackdropPath
			}
		}
		if path == "" {
			http.NotFound(w, req)
			return
		}
		resolved, fallback, err := libSvc.ResolveArtworkSized(req.Context(), path, parseArtworkWidth(req))
		if err != nil {
			if errors.Is(err, library.ErrNotFound) {
				http.NotFound(w, req)
			} else {
				w.Header().Set("Cache-Control", "no-store")
				http.Error(w, "artwork temporarily unavailable", http.StatusServiceUnavailable)
			}
			return
		}
		setArtworkCacheControl(w, fallback)
		http.ServeFile(w, req, resolved)
	})
}
