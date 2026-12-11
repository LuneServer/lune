-- Per-series remembered audio and subtitle track preferences per user.
-- Overrides global audio_language / subtitle_language / anime_audio defaults for episodes
-- of the matching series.
CREATE TABLE IF NOT EXISTS series_track_preferences (
    user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    library_id        TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    series_title      TEXT NOT NULL COLLATE NOCASE,
    audio_language    TEXT NOT NULL DEFAULT '',
    audio_title       TEXT NOT NULL DEFAULT '',
    subtitle_mode     TEXT NOT NULL DEFAULT '', -- '' (inherit), 'off', 'track'
    subtitle_language TEXT NOT NULL DEFAULT '',
    subtitle_title    TEXT NOT NULL DEFAULT '',
    subtitle_forced   INTEGER NOT NULL DEFAULT 0,
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (user_id, library_id, series_title)
);
