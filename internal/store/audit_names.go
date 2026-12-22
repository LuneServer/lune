package store

import (
	"context"
	"strings"
	"time"
)

// AuditPerson is the little an audit log entry needs to name an account.
type AuditPerson struct {
	ID          string
	Username    string
	DisplayName string
	CreatedAt   time.Time
}

// AuditTitle is the little an audit log entry needs to name a library item.
type AuditTitle struct {
	ID                    string
	Title                 string
	SeriesTitle           string
	SeasonNumber          *int
	EpisodeNumber         *int
	AbsoluteEpisodeNumber *int
}

// AuditPeople looks up accounts by ID or username in one query. Unknown ones are left out.
func (s *Store) AuditPeople(ctx context.Context, ids, usernames []string) ([]AuditPerson, error) {
	var where []string
	args := make([]any, 0, len(ids)+len(usernames))
	if len(ids) > 0 {
		where = append(where, `id IN (`+sqlPlaceholders(len(ids))+`)`)
		for _, id := range ids {
			args = append(args, id)
		}
	}
	if len(usernames) > 0 {
		where = append(where, `username COLLATE NOCASE IN (`+sqlPlaceholders(len(usernames))+`)`)
		for _, name := range usernames {
			args = append(args, name)
		}
	}
	if len(where) == 0 {
		return nil, nil
	}
	rows, err := s.reader.QueryContext(ctx,
		`SELECT id, username, display_name, created_at FROM users WHERE `+strings.Join(where, ` OR `), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AuditPerson
	for rows.Next() {
		var p AuditPerson
		var created string
		if err := rows.Scan(&p.ID, &p.Username, &p.DisplayName, &created); err != nil {
			return nil, err
		}
		p.CreatedAt = parseTime(created)
		out = append(out, p)
	}
	return out, rows.Err()
}

// AuditTitles looks up library items by ID in one query. Unknown ones are left out.
func (s *Store) AuditTitles(ctx context.Context, ids []string) ([]AuditTitle, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, title, series_title, season_number, episode_number, absolute_episode_number
		FROM media_items WHERE id IN (`+sqlPlaceholders(len(ids))+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AuditTitle
	for rows.Next() {
		var t AuditTitle
		if err := rows.Scan(&t.ID, &t.Title, &t.SeriesTitle, &t.SeasonNumber, &t.EpisodeNumber, &t.AbsoluteEpisodeNumber); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
