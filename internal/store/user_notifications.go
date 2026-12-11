package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
)

const maxUserNotificationsPerUser = 50

// UserNotification is a single per-user in-app notification item.
type UserNotification struct {
	ID         string
	UserID     string
	Kind       string
	Title      string
	Body       string
	Severity   string // "info" | "success" | "warning" | "error"
	ActionPath string
	ReadAt     *time.Time
	CreatedAt  time.Time
}

// CreateUserNotification inserts a notification for one user and prunes older rows beyond
// maxUserNotificationsPerUser so inbox storage remains bounded.
func (s *Store) CreateUserNotification(ctx context.Context, n UserNotification) (UserNotification, error) {
	if n.ID == "" {
		n.ID = uuid.NewString()
	}
	n.Severity = normalizeNotificationSeverity(n.Severity)
	n.ActionPath = sanitizeNotificationActionPath(n.ActionPath)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return UserNotification{}, err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO user_notifications (id, user_id, kind, title, body, severity, action_path)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, n.ID, n.UserID, n.Kind, n.Title, n.Body, n.Severity, n.ActionPath)
	if err != nil {
		return UserNotification{}, err
	}

	_, err = tx.ExecContext(ctx, `
		DELETE FROM user_notifications
		WHERE user_id = ?
		  AND id NOT IN (
			SELECT id FROM user_notifications
			WHERE user_id = ?
			ORDER BY created_at DESC, rowid DESC
			LIMIT ?
		  )
	`, n.UserID, n.UserID, maxUserNotificationsPerUser)
	if err != nil {
		return UserNotification{}, err
	}

	if err := tx.Commit(); err != nil {
		return UserNotification{}, err
	}
	return s.GetUserNotification(ctx, n.UserID, n.ID)
}

// ListActiveAdminUserIDs returns the IDs of all non-disabled administrator accounts.
func (s *Store) ListActiveAdminUserIDs(ctx context.Context) ([]string, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id FROM users
		WHERE role = 'admin' AND disabled = 0 AND owner_id = ''
		ORDER BY created_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// GetUserNotification fetches a single notification strictly scoped to userID.
func (s *Store) GetUserNotification(ctx context.Context, userID, id string) (UserNotification, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT id, user_id, kind, title, body, severity, action_path, read_at, created_at
		FROM user_notifications
		WHERE user_id = ? AND id = ?
	`, userID, id)
	return scanUserNotification(row)
}

// ListUserNotifications returns the newest notifications for userID along with total unread count.
func (s *Store) ListUserNotifications(ctx context.Context, userID string, limit int) ([]UserNotification, int, error) {
	if limit <= 0 || limit > maxUserNotificationsPerUser {
		limit = 30
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, user_id, kind, title, body, severity, action_path, read_at, created_at
		FROM user_notifications
		WHERE user_id = ?
		ORDER BY created_at DESC, rowid DESC
		LIMIT ?
	`, userID, limit)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	out := make([]UserNotification, 0)
	for rows.Next() {
		n, err := scanUserNotification(rows)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	unread, err := s.CountUnreadUserNotifications(ctx, userID)
	if err != nil {
		return nil, 0, err
	}
	return out, unread, nil
}

// CountUnreadUserNotifications returns the number of unread notifications for userID.
func (s *Store) CountUnreadUserNotifications(ctx context.Context, userID string) (int, error) {
	var count int
	err := s.reader.QueryRowContext(ctx, `
		SELECT COUNT(1) FROM user_notifications
		WHERE user_id = ? AND read_at IS NULL
	`, userID).Scan(&count)
	return count, err
}

// MarkUserNotificationRead marks a single notification read for userID.
func (s *Store) MarkUserNotificationRead(ctx context.Context, userID, id string) error {
	res, err := s.db.ExecContext(ctx, `
		UPDATE user_notifications
		SET read_at = COALESCE(read_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		WHERE user_id = ? AND id = ?
	`, userID, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// MarkAllUserNotificationsRead marks every unread notification for userID as read.
func (s *Store) MarkAllUserNotificationsRead(ctx context.Context, userID string) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE user_notifications
		SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE user_id = ? AND read_at IS NULL
	`, userID)
	return err
}

// DeleteUserNotification removes a single notification belonging to userID.
func (s *Store) DeleteUserNotification(ctx context.Context, userID, id string) error {
	res, err := s.db.ExecContext(ctx, `
		DELETE FROM user_notifications
		WHERE user_id = ? AND id = ?
	`, userID, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ClearUserNotifications removes notifications for userID (all if includeUnread is true, else read only).
func (s *Store) ClearUserNotifications(ctx context.Context, userID string, includeUnread bool) (int64, error) {
	var (
		res sql.Result
		err error
	)
	if includeUnread {
		res, err = s.db.ExecContext(ctx, `DELETE FROM user_notifications WHERE user_id = ?`, userID)
	} else {
		res, err = s.db.ExecContext(ctx, `DELETE FROM user_notifications WHERE user_id = ? AND read_at IS NOT NULL`, userID)
	}
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func scanUserNotification(row rowScanner) (UserNotification, error) {
	var n UserNotification
	var readStr sql.NullString
	var createdStr string
	err := row.Scan(
		&n.ID, &n.UserID, &n.Kind, &n.Title, &n.Body, &n.Severity, &n.ActionPath, &readStr, &createdStr,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return UserNotification{}, ErrNotFound
		}
		return UserNotification{}, err
	}
	if readStr.Valid && readStr.String != "" {
		t := parseTime(readStr.String)
		n.ReadAt = &t
	}
	n.CreatedAt = parseTime(createdStr)
	return n, nil
}

func normalizeNotificationSeverity(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "success", "warning", "error":
		return strings.ToLower(strings.TrimSpace(s))
	default:
		return "info"
	}
}

// sanitizeNotificationActionPath guarantees only safe same-origin SPA paths are stored.
func sanitizeNotificationActionPath(p string) string {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" || !strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, "//") {
		return ""
	}
	return trimmed
}
