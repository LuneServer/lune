package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

func collectionArtworkURL(collectionID, kind, path string) string {
	return "/api/v1/collections/" + collectionID + "/artwork/" + kind + "?v=" + artVersion(path)
}

// CollectionRefDTO is a compact collection reference attached to MediaItemDetailDTO
// when the Collections feature is enabled.
type CollectionRefDTO struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	PosterURL string `json:"poster_url,omitempty"`
	ItemCount int    `json:"item_count"`
}

// CollectionSummaryDTO represents a collection in list views.
type CollectionSummaryDTO struct {
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	SortName         string    `json:"sort_name,omitempty"`
	Overview         string    `json:"overview,omitempty"`
	PosterURL        string    `json:"poster_url,omitempty"`
	BackdropURL      string    `json:"backdrop_url,omitempty"`
	TMDBCollectionID *int      `json:"tmdb_collection_id,omitempty"`
	Source           string    `json:"source"`
	ItemCount        int       `json:"item_count"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
}

// CollectionDetailDTO represents a single collection along with its ACL-filtered items.
type CollectionDetailDTO struct {
	CollectionSummaryDTO
	Items []MediaItemSummaryDTO `json:"items"`
}

type CollectionsConfigResponse struct {
	Body store.CollectionsConfig
}

type SaveCollectionsConfigInput struct {
	Body struct {
		Enabled             *bool `json:"enabled,omitempty"`
		AutoTMDBCollections *bool `json:"auto_tmdb_collections,omitempty"`
	}
}

type ListCollectionsInput struct {
	Query  string `query:"q"`
	Limit  int    `query:"limit" default:"50" minimum:"1" maximum:"200"`
	Offset int    `query:"offset" default:"0" minimum:"0"`
}

type ListCollectionsResponse struct {
	Body struct {
		Collections []CollectionSummaryDTO `json:"collections"`
		Total       int                    `json:"total"`
		Limit       int                    `json:"limit"`
		Offset      int                    `json:"offset"`
	}
}

type CollectionIDInput struct {
	ID string `path:"id"`
}

type CollectionDetailResponse struct {
	Body CollectionDetailDTO
}

type CreateCollectionInput struct {
	Body struct {
		Name     string   `json:"name" minLength:"1" maxLength:"200"`
		SortName string   `json:"sort_name,omitempty" maxLength:"200"`
		Overview string   `json:"overview,omitempty" maxLength:"5000"`
		ItemIDs  []string `json:"item_ids,omitempty" maxItems:"200"`
	}
}

type UpdateCollectionInput struct {
	ID   string `path:"id"`
	Body struct {
		Name     *string `json:"name,omitempty" minLength:"1" maxLength:"200"`
		SortName *string `json:"sort_name,omitempty" maxLength:"200"`
		Overview *string `json:"overview,omitempty" maxLength:"5000"`
	}
}

type CollectionItemsMutationInput struct {
	ID   string `path:"id"`
	Body struct {
		ItemIDs []string `json:"item_ids" minItems:"1" maxItems:"200"`
	}
}

type RemoveCollectionItemInput struct {
	ID     string `path:"id"`
	ItemID string `path:"item_id"`
}

type ReorderCollectionItemsInput struct {
	ID   string `path:"id"`
	Body struct {
		ItemIDs []string `json:"item_ids" maxItems:"500"`
	}
}

func registerCollectionRoutes(r chi.Router, api huma.API, st *store.Store, libSvc *library.Service, authSvc *auth.Service) {
	requireEnabled := func(ctx context.Context) error {
		if st == nil || !st.IsCollectionsEnabled(ctx) {
			return huma.Error404NotFound("collections are not enabled")
		}
		return nil
	}

	buildCollectionDetail := func(ctx context.Context, col store.Collection, allowedIDs []string, restrict bool, maxRating string) (CollectionDetailDTO, error) {
		items, err := st.ListCollectionItems(ctx, col.ID, allowedIDs, restrict, maxRating)
		if err != nil {
			return CollectionDetailDTO{}, err
		}
		col.ItemCount = len(items)
		if col.PosterPath == "" {
			for _, it := range items {
				if it.PosterPath != "" {
					col.FallbackPosterItemID = it.ID
					col.FallbackPosterPath = it.PosterPath
					break
				}
			}
		}
		dto := CollectionDetailDTO{
			CollectionSummaryDTO: toCollectionSummaryDTO(col),
			Items:                make([]MediaItemSummaryDTO, 0, len(items)),
		}
		for _, it := range items {
			dto.Items = append(dto.Items, toMediaSummaryDTO(it))
		}
		attachItemRatings(ctx, st, items, dto.Items)
		return dto, nil
	}

	// Admin config endpoints remain reachable even when Collections are disabled so admins can toggle them.
	huma.Register(api, huma.Operation{
		OperationID: "admin-collections-get-config",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/collections/config",
		Summary:     "Get Collections feature configuration (admin only)",
		Tags:        []string{"Admin", "Collections"},
	}, func(ctx context.Context, _ *struct{}) (*CollectionsConfigResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		cfg, err := st.GetCollectionsConfig(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load collections config", err)
		}
		return &CollectionsConfigResponse{Body: cfg}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-collections-save-config",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/collections/config",
		Summary:     "Update Collections feature configuration (admin only)",
		Tags:        []string{"Admin", "Collections"},
	}, func(ctx context.Context, in *SaveCollectionsConfigInput) (*CollectionsConfigResponse, error) {
		actor, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		cfg, err := st.GetCollectionsConfig(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load collections config", err)
		}
		wasAuto := cfg.Enabled && cfg.AutoTMDBCollections
		if in.Body.Enabled != nil {
			cfg.Enabled = *in.Body.Enabled
		}
		if in.Body.AutoTMDBCollections != nil {
			cfg.AutoTMDBCollections = *in.Body.AutoTMDBCollections
		}
		if err := st.SaveCollectionsConfig(ctx, cfg); err != nil {
			return nil, huma.Error500InternalServerError("failed to save collections config", err)
		}
		_ = st.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "admin.collections_config_updated",
			ActorID:   actor.ID,
			ClientIP:  clientIPFromContext(ctx),
			Detail:    fmt.Sprintf("enabled=%v auto_tmdb_collections=%v", cfg.Enabled, cfg.AutoTMDBCollections),
		})
		// Turning auto TMDB collections on (or enabling Collections with it on) sorts movies
		// that were indexed earlier into their collections in the background.
		if libSvc != nil && cfg.Enabled && cfg.AutoTMDBCollections && !wasAuto {
			go func(ctx context.Context) {
				_, _ = libSvc.BackfillTMDBCollections(ctx)
			}(context.WithoutCancel(ctx))
		}
		return &CollectionsConfigResponse{Body: cfg}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-collections",
		Method:      http.MethodGet,
		Path:        "/api/v1/collections",
		Summary:     "List collections accessible to the current user",
		Tags:        []string{"Collections"},
	}, func(ctx context.Context, in *ListCollectionsInput) (*ListCollectionsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		cols, total, err := st.ListCollections(ctx, in.Query, allowedIDs, !unrestricted, in.Limit, in.Offset, user.EffectiveMaxContentRating())
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list collections", err)
		}
		out := &ListCollectionsResponse{}
		out.Body.Collections = make([]CollectionSummaryDTO, 0, len(cols))
		for _, c := range cols {
			out.Body.Collections = append(out.Body.Collections, toCollectionSummaryDTO(c))
		}
		out.Body.Total = total
		out.Body.Limit = in.Limit
		out.Body.Offset = in.Offset
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-collection",
		Method:      http.MethodGet,
		Path:        "/api/v1/collections/{id}",
		Summary:     "Get a single collection and its ACL-filtered items",
		Tags:        []string{"Collections"},
	}, func(ctx context.Context, in *CollectionIDInput) (*CollectionDetailResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		col, err := st.GetCollection(ctx, in.ID)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("collection not found")
			}
			return nil, huma.Error500InternalServerError("failed to load collection", err)
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		maxRating := user.EffectiveMaxContentRating()
		detail, err := buildCollectionDetail(ctx, col, allowedIDs, !unrestricted, maxRating)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load collection items", err)
		}
		if (!unrestricted || maxRating != "") && len(detail.Items) == 0 {
			return nil, huma.Error404NotFound("collection not found")
		}
		return &CollectionDetailResponse{Body: detail}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "create-collection",
		Method:        http.MethodPost,
		Path:          "/api/v1/collections",
		Summary:       "Create a manual collection (admin only)",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Collections"},
	}, func(ctx context.Context, in *CreateCollectionInput) (*CollectionDetailResponse, error) {
		actor, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		name := strings.TrimSpace(in.Body.Name)
		if name == "" {
			return nil, huma.Error422UnprocessableEntity("collection name is required")
		}
		if len(in.Body.ItemIDs) > 0 {
			existing, err := st.GetMediaItemsByIDs(ctx, in.Body.ItemIDs)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to validate media items", err)
			}
			found := make(map[string]struct{}, len(existing))
			for _, it := range existing {
				found[it.ID] = struct{}{}
			}
			for _, id := range in.Body.ItemIDs {
				if _, ok := found[id]; !ok {
					return nil, huma.Error404NotFound("media item not found: " + id)
				}
			}
		}
		created, err := st.CreateCollection(ctx, store.Collection{
			Name:      name,
			SortName:  strings.TrimSpace(in.Body.SortName),
			Overview:  strings.TrimSpace(in.Body.Overview),
			Source:    "manual",
			CreatedBy: actor.ID,
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to create collection", err)
		}
		if len(in.Body.ItemIDs) > 0 {
			if err := st.AddItemsToCollection(ctx, created.ID, in.Body.ItemIDs); err != nil {
				return nil, huma.Error500InternalServerError("failed to add items to collection", err)
			}
		}
		detail, err := buildCollectionDetail(ctx, created, nil, false, "")
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load created collection", err)
		}
		return &CollectionDetailResponse{Body: detail}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-collection",
		Method:      http.MethodPatch,
		Path:        "/api/v1/collections/{id}",
		Summary:     "Update a collection's name, sort name, or overview (admin only)",
		Tags:        []string{"Collections"},
	}, func(ctx context.Context, in *UpdateCollectionInput) (*CollectionDetailResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		if in.Body.Name != nil && strings.TrimSpace(*in.Body.Name) == "" {
			return nil, huma.Error422UnprocessableEntity("collection name cannot be empty")
		}
		updated, err := st.UpdateCollection(ctx, in.ID, in.Body.Name, in.Body.SortName, in.Body.Overview)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("collection not found")
			}
			return nil, huma.Error500InternalServerError("failed to update collection", err)
		}
		detail, err := buildCollectionDetail(ctx, updated, nil, false, "")
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load updated collection", err)
		}
		return &CollectionDetailResponse{Body: detail}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-collection",
		Method:        http.MethodDelete,
		Path:          "/api/v1/collections/{id}",
		Summary:       "Delete a collection (admin only)",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Collections"},
	}, func(ctx context.Context, in *CollectionIDInput) (*struct{}, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		if err := st.DeleteCollection(ctx, in.ID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("collection not found")
			}
			return nil, huma.Error500InternalServerError("failed to delete collection", err)
		}
		return &struct{}{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "add-collection-items",
		Method:      http.MethodPost,
		Path:        "/api/v1/collections/{id}/items",
		Summary:     "Add media items to a collection (admin only)",
		Tags:        []string{"Collections"},
	}, func(ctx context.Context, in *CollectionItemsMutationInput) (*CollectionDetailResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		col, err := st.GetCollection(ctx, in.ID)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("collection not found")
			}
			return nil, huma.Error500InternalServerError("failed to load collection", err)
		}
		existing, err := st.GetMediaItemsByIDs(ctx, in.Body.ItemIDs)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to validate media items", err)
		}
		found := make(map[string]struct{}, len(existing))
		for _, it := range existing {
			found[it.ID] = struct{}{}
		}
		for _, id := range in.Body.ItemIDs {
			if _, ok := found[id]; !ok {
				return nil, huma.Error404NotFound("media item not found: " + id)
			}
		}
		if err := st.AddItemsToCollection(ctx, col.ID, in.Body.ItemIDs); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("collection not found")
			}
			return nil, huma.Error500InternalServerError("failed to add items to collection", err)
		}
		detail, err := buildCollectionDetail(ctx, col, nil, false, "")
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load collection items", err)
		}
		return &CollectionDetailResponse{Body: detail}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "remove-collection-item",
		Method:        http.MethodDelete,
		Path:          "/api/v1/collections/{id}/items/{item_id}",
		Summary:       "Remove a media item from a collection (admin only)",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Collections"},
	}, func(ctx context.Context, in *RemoveCollectionItemInput) (*struct{}, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		if err := st.RemoveItemFromCollection(ctx, in.ID, in.ItemID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("collection item not found")
			}
			return nil, huma.Error500InternalServerError("failed to remove collection item", err)
		}
		return &struct{}{}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "reorder-collection-items",
		Method:      http.MethodPut,
		Path:        "/api/v1/collections/{id}/items/order",
		Summary:     "Reorder items inside a collection (admin only)",
		Tags:        []string{"Collections"},
	}, func(ctx context.Context, in *ReorderCollectionItemsInput) (*CollectionDetailResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if err := requireEnabled(ctx); err != nil {
			return nil, err
		}
		if err := st.ReorderCollectionItems(ctx, in.ID, in.Body.ItemIDs); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("collection not found")
			}
			return nil, huma.Error500InternalServerError("failed to reorder collection items", err)
		}
		col, err := st.GetCollection(ctx, in.ID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load collection", err)
		}
		detail, err := buildCollectionDetail(ctx, col, nil, false, "")
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load collection items", err)
		}
		return &CollectionDetailResponse{Body: detail}, nil
	})

	// Raw binary artwork route for collections (enforces feature toggle + auth + library ACL).
	r.Get("/api/v1/collections/{id}/artwork/{kind}", func(w http.ResponseWriter, req *http.Request) {
		user, _, ok := currentPrincipal(req.Context())
		if !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		if st == nil || !st.IsCollectionsEnabled(req.Context()) {
			http.NotFound(w, req)
			return
		}
		col, err := st.GetCollection(req.Context(), chi.URLParam(req, "id"))
		if err != nil {
			http.NotFound(w, req)
			return
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(req.Context(), user)
		if err != nil {
			http.Error(w, "failed to resolve library permissions", http.StatusInternalServerError)
			return
		}
		maxRating := user.EffectiveMaxContentRating()
		if !unrestricted || maxRating != "" {
			hasAccess, err := st.CollectionHasAccessibleItems(req.Context(), col.ID, allowedIDs, !unrestricted, maxRating)
			if err != nil || !hasAccess {
				http.NotFound(w, req)
				return
			}
		}
		var artPath string
		switch chi.URLParam(req, "kind") {
		case "poster":
			artPath = col.PosterPath
		case "backdrop":
			artPath = col.BackdropPath
		default:
			http.NotFound(w, req)
			return
		}
		if artPath == "" {
			http.NotFound(w, req)
			return
		}
		resolvedPath, err := libSvc.ResolveArtworkSized(req.Context(), artPath, parseArtworkWidth(req))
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
		w.Header().Set("Cache-Control", "private, max-age=86400")
		http.ServeFile(w, req, resolvedPath)
	})
}

func toCollectionSummaryDTO(c store.Collection) CollectionSummaryDTO {
	dto := CollectionSummaryDTO{
		ID:               c.ID,
		Name:             c.Name,
		SortName:         c.SortName,
		Overview:         c.Overview,
		TMDBCollectionID: c.TMDBCollectionID,
		Source:           c.Source,
		ItemCount:        c.ItemCount,
		CreatedAt:        c.CreatedAt,
		UpdatedAt:        c.UpdatedAt,
	}
	if c.PosterPath != "" {
		dto.PosterURL = collectionArtworkURL(c.ID, "poster", c.PosterPath)
	} else if c.FallbackPosterItemID != "" && c.FallbackPosterPath != "" {
		dto.PosterURL = itemArtworkURL(c.FallbackPosterItemID, "poster", c.FallbackPosterPath)
	}
	if c.BackdropPath != "" {
		dto.BackdropURL = collectionArtworkURL(c.ID, "backdrop", c.BackdropPath)
	}
	return dto
}

func toCollectionRefDTO(c store.Collection) CollectionRefDTO {
	ref := CollectionRefDTO{
		ID:        c.ID,
		Name:      c.Name,
		ItemCount: c.ItemCount,
	}
	if c.PosterPath != "" {
		ref.PosterURL = collectionArtworkURL(c.ID, "poster", c.PosterPath)
	} else if c.FallbackPosterItemID != "" && c.FallbackPosterPath != "" {
		ref.PosterURL = itemArtworkURL(c.FallbackPosterItemID, "poster", c.FallbackPosterPath)
	}
	return ref
}
