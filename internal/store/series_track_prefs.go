package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// SeriesTrackPreference stores a user's remembered audio and/or subtitle preference for a series.
type SeriesTrackPreference struct {
	UserID           string    `json:"user_id"`
	LibraryID        string    `json:"library_id"`
	SeriesTitle      string    `json:"series_title"`
	AudioLanguage    string    `json:"audio_language,omitempty"`
	AudioTitle       string    `json:"audio_title,omitempty"`
	SubtitleMode     string    `json:"subtitle_mode,omitempty"` // "" (inherit), "off", "track"
	SubtitleLanguage string    `json:"subtitle_language,omitempty"`
	SubtitleTitle    string    `json:"subtitle_title,omitempty"`
	SubtitleForced   bool      `json:"subtitle_forced,omitempty"`
	UpdatedAt        time.Time `json:"updated_at,omitempty"`
}

// GetSeriesTrackPreference returns a user's remembered audio/subtitle preference for a series,
// or ErrNotFound if none is saved.
func (s *Store) GetSeriesTrackPreference(ctx context.Context, userID, libraryID, seriesTitle string) (SeriesTrackPreference, error) {
	var p SeriesTrackPreference
	var forced int
	var updated string
	err := s.reader.QueryRowContext(ctx, `
		SELECT user_id, library_id, series_title,
		       audio_language, audio_title,
		       subtitle_mode, subtitle_language, subtitle_title, subtitle_forced,
		       updated_at
		FROM series_track_preferences
		WHERE user_id = ? AND library_id = ? AND series_title = ? COLLATE NOCASE
	`, userID, libraryID, strings.TrimSpace(seriesTitle)).Scan(
		&p.UserID, &p.LibraryID, &p.SeriesTitle,
		&p.AudioLanguage, &p.AudioTitle,
		&p.SubtitleMode, &p.SubtitleLanguage, &p.SubtitleTitle, &forced,
		&updated,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return SeriesTrackPreference{}, ErrNotFound
		}
		return SeriesTrackPreference{}, err
	}
	p.SubtitleForced = forced != 0
	p.UpdatedAt = parseTime(updated)
	return p, nil
}

// UpsertSeriesTrackPreference creates or updates a user's remembered track preference for a series.
func (s *Store) UpsertSeriesTrackPreference(ctx context.Context, pref SeriesTrackPreference) (SeriesTrackPreference, error) {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	forced := 0
	if pref.SubtitleForced {
		forced = 1
	}
	seriesTitle := strings.TrimSpace(pref.SeriesTitle)
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO series_track_preferences (
			user_id, library_id, series_title,
			audio_language, audio_title,
			subtitle_mode, subtitle_language, subtitle_title, subtitle_forced,
			updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, library_id, series_title) DO UPDATE SET
			audio_language    = excluded.audio_language,
			audio_title       = excluded.audio_title,
			subtitle_mode     = excluded.subtitle_mode,
			subtitle_language = excluded.subtitle_language,
			subtitle_title    = excluded.subtitle_title,
			subtitle_forced   = excluded.subtitle_forced,
			updated_at        = excluded.updated_at
	`, pref.UserID, pref.LibraryID, seriesTitle,
		pref.AudioLanguage, pref.AudioTitle,
		pref.SubtitleMode, pref.SubtitleLanguage, pref.SubtitleTitle, forced,
		now,
	)
	if err != nil {
		return SeriesTrackPreference{}, err
	}
	return s.GetSeriesTrackPreference(ctx, pref.UserID, pref.LibraryID, seriesTitle)
}

// DeleteSeriesTrackPreference removes a user's remembered track preference for a series.
func (s *Store) DeleteSeriesTrackPreference(ctx context.Context, userID, libraryID, seriesTitle string) error {
	_, err := s.db.ExecContext(ctx, `
		DELETE FROM series_track_preferences
		WHERE user_id = ? AND library_id = ? AND series_title = ? COLLATE NOCASE
	`, userID, libraryID, strings.TrimSpace(seriesTitle))
	return err
}

// UpdateMediaItemSubtitles updates only subtitles_json and sidecar_sig for an item.
func (s *Store) UpdateMediaItemSubtitles(ctx context.Context, itemID, subtitlesJSON, sidecarSig string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	res, err := s.db.ExecContext(ctx, `
		UPDATE media_items
		SET subtitles_json = ?, sidecar_sig = ?, updated_at = ?
		WHERE id = ?
	`, defaultJSONArray(subtitlesJSON), sidecarSig, now, itemID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return ErrNotFound
	}
	return nil
}
