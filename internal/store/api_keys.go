package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// APIKey represents an admin-issued scoped API key for automation and dashboards.
type APIKey struct {
	ID         string
	Name       string
	KeyPrefix  string
	KeyHash    string
	Scopes     []string
	CreatedBy  string
	ExpiresAt  *time.Time
	LastUsedAt *time.Time
	LastUsedIP string
	RevokedAt  *time.Time
	CreatedAt  time.Time
}

// IsActive reports whether the API key is not revoked and not expired at now.
func (k APIKey) IsActive(now time.Time) bool {
	if k.RevokedAt != nil {
		return false
	}
	if k.ExpiresAt != nil && !now.Before(*k.ExpiresAt) {
		return false
	}
	return true
}

// HasScope reports whether the key includes the given scope.
func (k APIKey) HasScope(scope string) bool {
	for _, s := range k.Scopes {
		if s == scope {
			return true
		}
	}
	return false
}

const apiKeyColumns = `
	id, name, key_prefix, key_hash, scopes_json, created_by,
	expires_at, last_used_at, last_used_ip, revoked_at, created_at
`

// CreateAPIKey persists a new scoped API key.
func (s *Store) CreateAPIKey(ctx context.Context, key APIKey) error {
	scopesJSON, err := json.Marshal(nonNilStrings(key.Scopes))
	if err != nil {
		return err
	}
	var exp sql.NullString
	if key.ExpiresAt != nil {
		exp = sql.NullString{String: formatTime(*key.ExpiresAt), Valid: true}
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO api_keys (id, name, key_prefix, key_hash, scopes_json, created_by, expires_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, key.ID, key.Name, key.KeyPrefix, key.KeyHash, string(scopesJSON), key.CreatedBy, exp)
	if err != nil && containsUnique(err.Error()) {
		return ErrAlreadyExists
	}
	return err
}

// GetAPIKeyByHash looks up an API key by its SHA-256 hex hash.
func (s *Store) GetAPIKeyByHash(ctx context.Context, keyHash string) (APIKey, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT `+apiKeyColumns+`
		FROM api_keys
		WHERE key_hash = ?
	`, keyHash)
	return scanAPIKey(row)
}

// GetAPIKey looks up an API key by its ID.
func (s *Store) GetAPIKey(ctx context.Context, id string) (APIKey, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT `+apiKeyColumns+`
		FROM api_keys
		WHERE id = ?
	`, id)
	return scanAPIKey(row)
}

// ListAPIKeys returns all API keys newest first.
func (s *Store) ListAPIKeys(ctx context.Context) ([]APIKey, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+apiKeyColumns+`
		FROM api_keys
		ORDER BY created_at DESC, id DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]APIKey, 0)
	for rows.Next() {
		k, err := scanAPIKey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

// TouchAPIKeyUsage updates last_used_at and last_used_ip for an API key.
func (s *Store) TouchAPIKeyUsage(ctx context.Context, id, clientIP string, usedAt time.Time) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE api_keys
		SET last_used_at = ?, last_used_ip = ?
		WHERE id = ?
	`, formatTime(usedAt), clientIP, id)
	return err
}

// RevokeAPIKey marks an API key as revoked so it is immediately rejected.
func (s *Store) RevokeAPIKey(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `
		UPDATE api_keys
		SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		WHERE id = ?
	`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ClearInactiveAPIKeys deletes revoked or expired API keys from history.
func (s *Store) ClearInactiveAPIKeys(ctx context.Context, now time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, `
		DELETE FROM api_keys
		WHERE revoked_at IS NOT NULL
		   OR (expires_at IS NOT NULL AND expires_at <= ?)
	`, formatTime(now))
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func scanAPIKey(row rowScanner) (APIKey, error) {
	var k APIKey
	var scopesJSON string
	var expStr, usedStr, revokedStr sql.NullString
	var createdStr string

	err := row.Scan(
		&k.ID, &k.Name, &k.KeyPrefix, &k.KeyHash, &scopesJSON, &k.CreatedBy,
		&expStr, &usedStr, &k.LastUsedIP, &revokedStr, &createdStr,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return APIKey{}, ErrNotFound
		}
		return APIKey{}, err
	}
	if scopesJSON != "" {
		_ = json.Unmarshal([]byte(scopesJSON), &k.Scopes)
	}
	if k.Scopes == nil {
		k.Scopes = []string{}
	}
	if expStr.Valid && expStr.String != "" {
		t := parseTime(expStr.String)
		k.ExpiresAt = &t
	}
	if usedStr.Valid && usedStr.String != "" {
		t := parseTime(usedStr.String)
		k.LastUsedAt = &t
	}
	if revokedStr.Valid && revokedStr.String != "" {
		t := parseTime(revokedStr.String)
		k.RevokedAt = &t
	}
	k.CreatedAt = parseTime(createdStr)
	return k, nil
}
