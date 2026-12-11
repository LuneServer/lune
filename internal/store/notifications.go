package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// NotificationChannel persists an outbound notification destination and its event subscriptions.
type NotificationChannel struct {
	ID         string
	Name       string
	Provider   string // "discord" | "ntfy" | "pushover" | "smtp" | "webhook"
	Enabled    bool
	Events     []string
	ConfigJSON string
	LastEvent  string
	LastSentAt *time.Time
	LastError  string
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

const notificationChannelColumns = `
	id, name, provider, enabled, events_json, config_json,
	last_event, last_sent_at, last_error, created_at, updated_at
`

// CreateNotificationChannel inserts a new notification channel.
func (s *Store) CreateNotificationChannel(ctx context.Context, ch NotificationChannel) error {
	enabled := 0
	if ch.Enabled {
		enabled = 1
	}
	eventsJSON, err := json.Marshal(nonNilStrings(ch.Events))
	if err != nil {
		return err
	}
	cfgJSON := ch.ConfigJSON
	if cfgJSON == "" {
		cfgJSON = "{}"
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO notification_channels (id, name, provider, enabled, events_json, config_json)
		VALUES (?, ?, ?, ?, ?, ?)
	`, ch.ID, ch.Name, ch.Provider, enabled, string(eventsJSON), cfgJSON)
	if err != nil && containsUnique(err.Error()) {
		return ErrAlreadyExists
	}
	return err
}

// GetNotificationChannel returns a single notification channel by ID.
func (s *Store) GetNotificationChannel(ctx context.Context, id string) (NotificationChannel, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT `+notificationChannelColumns+`
		FROM notification_channels
		WHERE id = ?
	`, id)
	return scanNotificationChannel(row)
}

// ListNotificationChannels lists all configured notification channels ordered by creation time.
func (s *Store) ListNotificationChannels(ctx context.Context) ([]NotificationChannel, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+notificationChannelColumns+`
		FROM notification_channels
		ORDER BY created_at ASC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]NotificationChannel, 0)
	for rows.Next() {
		ch, err := scanNotificationChannel(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, ch)
	}
	return out, rows.Err()
}

// ListEnabledNotificationChannels returns all currently enabled notification channels.
func (s *Store) ListEnabledNotificationChannels(ctx context.Context) ([]NotificationChannel, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+notificationChannelColumns+`
		FROM notification_channels
		WHERE enabled = 1
		ORDER BY created_at ASC, id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]NotificationChannel, 0)
	for rows.Next() {
		ch, err := scanNotificationChannel(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, ch)
	}
	return out, rows.Err()
}

// UpdateNotificationChannel replaces a channel's mutable configuration fields.
func (s *Store) UpdateNotificationChannel(ctx context.Context, ch NotificationChannel) error {
	enabled := 0
	if ch.Enabled {
		enabled = 1
	}
	eventsJSON, err := json.Marshal(nonNilStrings(ch.Events))
	if err != nil {
		return err
	}
	cfgJSON := ch.ConfigJSON
	if cfgJSON == "" {
		cfgJSON = "{}"
	}
	res, err := s.db.ExecContext(ctx, `
		UPDATE notification_channels
		SET name = ?,
		    provider = ?,
		    enabled = ?,
		    events_json = ?,
		    config_json = ?,
		    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE id = ?
	`, ch.Name, ch.Provider, enabled, string(eventsJSON), cfgJSON, ch.ID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// RecordNotificationDelivery updates a channel's last delivery timestamp, event name, and error message.
func (s *Store) RecordNotificationDelivery(ctx context.Context, id, eventType string, sentAt time.Time, errMsg string) error {
	_, err := s.db.ExecContext(ctx, `
		UPDATE notification_channels
		SET last_event = ?,
		    last_sent_at = ?,
		    last_error = ?,
		    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		WHERE id = ?
	`, eventType, formatTime(sentAt), errMsg, id)
	return err
}

// DeleteNotificationChannel removes a notification channel by ID.
func (s *Store) DeleteNotificationChannel(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM notification_channels WHERE id = ?`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func scanNotificationChannel(row rowScanner) (NotificationChannel, error) {
	var ch NotificationChannel
	var enabled int
	var eventsJSON string
	var lastSentStr sql.NullString
	var createdStr, updatedStr string

	err := row.Scan(
		&ch.ID, &ch.Name, &ch.Provider, &enabled, &eventsJSON, &ch.ConfigJSON,
		&ch.LastEvent, &lastSentStr, &ch.LastError, &createdStr, &updatedStr,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return NotificationChannel{}, ErrNotFound
		}
		return NotificationChannel{}, err
	}
	ch.Enabled = enabled != 0
	if eventsJSON != "" {
		_ = json.Unmarshal([]byte(eventsJSON), &ch.Events)
	}
	if ch.Events == nil {
		ch.Events = []string{}
	}
	if lastSentStr.Valid && lastSentStr.String != "" {
		t := parseTime(lastSentStr.String)
		ch.LastSentAt = &t
	}
	ch.CreatedAt = parseTime(createdStr)
	ch.UpdatedAt = parseTime(updatedStr)
	return ch, nil
}
