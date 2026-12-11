package api

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/store"
)

type APIKeyDTO struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	KeyPrefix  string     `json:"key_prefix"`
	Scopes     []string   `json:"scopes"`
	Status     string     `json:"status" enum:"active,expired,revoked"`
	CreatedBy  string     `json:"created_by"`
	ExpiresAt  *time.Time `json:"expires_at,omitempty"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
	LastUsedIP string     `json:"last_used_ip,omitempty"`
	RevokedAt  *time.Time `json:"revoked_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
}

type APIKeysListResponse struct {
	Body struct {
		Keys            []APIKeyDTO                  `json:"keys"`
		AvailableScopes []auth.APIKeyScopeDefinition `json:"available_scopes"`
	}
}

type CreateAPIKeyInput struct {
	Body struct {
		Name          string   `json:"name" minLength:"1" maxLength:"80"`
		Scopes        []string `json:"scopes" minItems:"1"`
		ExpiresInDays int      `json:"expires_in_days,omitempty" minimum:"0" maximum:"3650" doc:"0 or omitted means the key never expires"`
	}
}

type CreateAPIKeyResponse struct {
	Body struct {
		APIKey APIKeyDTO `json:"api_key"`
		Key    string    `json:"key" doc:"Raw API key value; shown only once upon creation"`
	}
}

type APIKeyIDInput struct {
	ID string `path:"id"`
}

type ClearAPIKeysResponse struct {
	Body struct {
		Removed int64 `json:"removed"`
	}
}

func toAPIKeyDTO(k store.APIKey, now time.Time) APIKeyDTO {
	status := "active"
	if k.RevokedAt != nil {
		status = "revoked"
	} else if k.ExpiresAt != nil && !now.Before(*k.ExpiresAt) {
		status = "expired"
	}
	scopes := k.Scopes
	if scopes == nil {
		scopes = []string{}
	}
	return APIKeyDTO{
		ID:         k.ID,
		Name:       k.Name,
		KeyPrefix:  k.KeyPrefix,
		Scopes:     scopes,
		Status:     status,
		CreatedBy:  k.CreatedBy,
		ExpiresAt:  k.ExpiresAt,
		LastUsedAt: k.LastUsedAt,
		LastUsedIP: k.LastUsedIP,
		RevokedAt:  k.RevokedAt,
		CreatedAt:  k.CreatedAt,
	}
}

func registerAPIKeyAdminRoutes(api huma.API, authSvc *auth.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "admin-list-api-keys",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/api-keys",
		Summary:     "List scoped API keys (admin only)",
		Tags:        []string{"Admin", "API Keys"},
	}, func(ctx context.Context, _ *struct{}) (*APIKeysListResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		keys, err := authSvc.ListAPIKeys(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list API keys", err)
		}
		now := time.Now().UTC()
		out := &APIKeysListResponse{}
		out.Body.Keys = make([]APIKeyDTO, 0, len(keys))
		for _, k := range keys {
			out.Body.Keys = append(out.Body.Keys, toAPIKeyDTO(k, now))
		}
		out.Body.AvailableScopes = auth.AvailableAPIKeyScopes()
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-create-api-key",
		Method:        http.MethodPost,
		Path:          "/api/v1/admin/api-keys",
		Summary:       "Create a new scoped API key (admin only)",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Admin", "API Keys"},
	}, func(ctx context.Context, in *CreateAPIKeyInput) (*CreateAPIKeyResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		res, err := authSvc.CreateAPIKey(ctx, user, in.Body.Name, in.Body.Scopes, in.Body.ExpiresInDays, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		out := &CreateAPIKeyResponse{}
		out.Body.APIKey = toAPIKeyDTO(res.Key, time.Now().UTC())
		out.Body.Key = res.RawKey
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-revoke-api-key",
		Method:        http.MethodDelete,
		Path:          "/api/v1/admin/api-keys/{id}",
		Summary:       "Revoke an API key immediately (admin only)",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Admin", "API Keys"},
	}, func(ctx context.Context, in *APIKeyIDInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if err := authSvc.RevokeAPIKey(ctx, user, in.ID, clientIPFromContext(ctx)); err != nil {
			return nil, mapAuthError(err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-clear-inactive-api-keys",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/api-keys/clear-inactive",
		Summary:     "Remove revoked and expired API keys from history (admin only)",
		Tags:        []string{"Admin", "API Keys"},
	}, func(ctx context.Context, _ *struct{}) (*ClearAPIKeysResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		n, err := authSvc.ClearInactiveAPIKeys(ctx, user, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		out := &ClearAPIKeysResponse{}
		out.Body.Removed = n
		return out, nil
	})
}
