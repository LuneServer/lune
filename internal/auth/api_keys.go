package auth

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/LuneServer/lune/internal/store"
)

const (
	// APIKeyPrefix distinguishes scoped API keys from session tokens.
	APIKeyPrefix = scopedTokenPrefix
	// scopedTokenPrefix is the literal prefix. A scoped API key is that prefix plus 256
	// random bits, an opaque token stored as hashOpaqueToken, never a user-chosen secret.
	scopedTokenPrefix = "lune_k_"

	ScopeLibraryRead   = "library:read"
	ScopeLibraryScan   = "library:scan"
	ScopeRequestsRead  = "requests:read"
	ScopeRequestsWrite = "requests:write"
	ScopeStatusRead    = "status:read"
	ScopeAdminRead     = "admin:read"
)

// APIKeyScopeDefinition describes an assignable API key scope for UI/API discovery.
type APIKeyScopeDefinition struct {
	Scope       string `json:"scope"`
	Label       string `json:"label"`
	Description string `json:"description"`
}

// AvailableAPIKeyScopes returns all valid API key scopes in display order.
func AvailableAPIKeyScopes() []APIKeyScopeDefinition {
	return []APIKeyScopeDefinition{
		{
			Scope:       ScopeLibraryScan,
			Label:       "Trigger Library Scans",
			Description: "Trigger full or targeted path scans (ideal for Radarr, Sonarr, and Bazarr) and view scan status.",
		},
		{
			Scope:       ScopeLibraryRead,
			Label:       "Read Catalog & Libraries",
			Description: "Read libraries, catalog items, series, collections, and scan status.",
		},
		{
			Scope:       ScopeStatusRead,
			Label:       "Dashboard & Server Status",
			Description: "Read server health, active streams, library counts, and request summaries (ideal for Homepage/Homarr).",
		},
		{
			Scope:       ScopeRequestsRead,
			Label:       "Read Media Requests",
			Description: "List media requests and browse TMDB discovery results.",
		},
		{
			Scope:       ScopeRequestsWrite,
			Label:       "Manage Media Requests",
			Description: "Create, approve, decline, and delete media requests.",
		},
		{
			Scope:       ScopeAdminRead,
			Label:       "Read-Only Admin",
			Description: "Read-only access to Admin Console telemetry, users, audit events, and server status.",
		},
	}
}

var validAPIKeyScopes = func() map[string]struct{} {
	m := make(map[string]struct{})
	for _, def := range AvailableAPIKeyScopes() {
		m[def.Scope] = struct{}{}
	}
	return m
}()

// APIKeyCreateResult returns the persisted API key record along with the one-time plaintext secret.
type APIKeyCreateResult struct {
	Key    store.APIKey
	RawKey string
}

// CreateAPIKey mints a new admin-issued scoped API key.
func (s *Service) CreateAPIKey(ctx context.Context, actor store.User, name string, scopes []string, expiresInDays int, clientIP string) (APIKeyCreateResult, error) {
	if actor.Role != "admin" {
		return APIKeyCreateResult{}, ErrForbidden
	}
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 80 {
		return APIKeyCreateResult{}, fmt.Errorf("%w: name must be between 1 and 80 characters", ErrValidation)
	}
	normScopes, err := normalizeAPIKeyScopes(scopes)
	if err != nil {
		return APIKeyCreateResult{}, err
	}
	if expiresInDays < 0 || expiresInDays > 3650 {
		return APIKeyCreateResult{}, fmt.Errorf("%w: expires_in_days must be between 0 and 3650", ErrValidation)
	}

	tok, err := randomToken(32)
	if err != nil {
		return APIKeyCreateResult{}, err
	}
	rawKey := scopedTokenPrefix + tok
	prefix := rawKey
	if len(prefix) > 14 {
		prefix = prefix[:14]
	}

	var expiresAt *time.Time
	if expiresInDays > 0 {
		t := s.now().UTC().Add(time.Duration(expiresInDays) * 24 * time.Hour)
		expiresAt = &t
	}

	key := store.APIKey{
		ID:        uuid.NewString(),
		Name:      name,
		KeyPrefix: prefix,
		KeyHash:   hashOpaqueToken(rawKey),
		Scopes:    normScopes,
		CreatedBy: actor.ID,
		ExpiresAt: expiresAt,
	}
	if err := s.store.CreateAPIKey(ctx, key); err != nil {
		return APIKeyCreateResult{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.api_key_created",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("created API key %q (%s…) scopes=%s", name, prefix, strings.Join(normScopes, ",")),
	})

	saved, err := s.store.GetAPIKey(ctx, key.ID)
	if err != nil {
		return APIKeyCreateResult{}, err
	}
	return APIKeyCreateResult{Key: saved, RawKey: rawKey}, nil
}

// ListAPIKeys returns all API keys newest first.
func (s *Service) ListAPIKeys(ctx context.Context) ([]store.APIKey, error) {
	return s.store.ListAPIKeys(ctx)
}

// RevokeAPIKey revokes an existing API key immediately.
func (s *Service) RevokeAPIKey(ctx context.Context, actor store.User, id, clientIP string) error {
	if actor.Role != "admin" {
		return ErrForbidden
	}
	existing, err := s.store.GetAPIKey(ctx, id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if err := s.store.RevokeAPIKey(ctx, id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.api_key_revoked",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("revoked API key %q (%s…)", existing.Name, existing.KeyPrefix),
	})
	return nil
}

// ClearInactiveAPIKeys deletes revoked and expired keys from the list.
func (s *Service) ClearInactiveAPIKeys(ctx context.Context, actor store.User, clientIP string) (int64, error) {
	if actor.Role != "admin" {
		return 0, ErrForbidden
	}
	n, err := s.store.ClearInactiveAPIKeys(ctx, s.now().UTC())
	if err != nil {
		return 0, err
	}
	if n > 0 {
		_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "admin.api_keys_cleared",
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("cleared %d inactive API key(s)", n),
		})
	}
	return n, nil
}

// AuthenticateAPIKey validates a raw scoped API key and returns its issuing admin user and key record.
func (s *Service) AuthenticateAPIKey(ctx context.Context, rawKey, clientIP string) (store.User, store.APIKey, error) {
	rawKey = strings.TrimSpace(rawKey)
	if !strings.HasPrefix(rawKey, APIKeyPrefix) {
		return store.User{}, store.APIKey{}, ErrUnauthorized
	}
	key, err := s.store.GetAPIKeyByHash(ctx, hashOpaqueToken(rawKey))
	if err != nil {
		return store.User{}, store.APIKey{}, ErrUnauthorized
	}
	now := s.now().UTC()
	if !key.IsActive(now) {
		return store.User{}, store.APIKey{}, ErrUnauthorized
	}

	issuer, err := s.store.GetUserByID(ctx, key.CreatedBy)
	if err != nil || issuer.Disabled || issuer.Role != "admin" {
		return store.User{}, store.APIKey{}, ErrUnauthorized
	}

	if key.LastUsedAt == nil || now.Sub(*key.LastUsedAt) >= time.Minute || key.LastUsedIP != clientIP {
		_ = s.store.TouchAPIKeyUsage(ctx, key.ID, clientIP, now)
		key.LastUsedAt = &now
		key.LastUsedIP = clientIP
	}
	return issuer, key, nil
}

func normalizeAPIKeyScopes(scopes []string) ([]string, error) {
	seen := make(map[string]struct{}, len(scopes))
	out := make([]string, 0, len(scopes))
	for _, s := range scopes {
		sc := strings.TrimSpace(s)
		if sc == "" {
			continue
		}
		if _, ok := validAPIKeyScopes[sc]; !ok {
			return nil, fmt.Errorf("%w: unknown scope %q", ErrValidation, sc)
		}
		if _, dup := seen[sc]; dup {
			continue
		}
		seen[sc] = struct{}{}
		out = append(out, sc)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: at least one scope is required", ErrValidation)
	}
	sort.Strings(out)
	return out, nil
}
