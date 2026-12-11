-- Append-only playback history: one row per playback session (Direct Play, remux or transcode).
-- Title/kind/series are denormalised so history survives item removal and rescans.

CREATE TABLE IF NOT EXISTS playback_history (
    id           TEXT PRIMARY KEY,
    session_id   TEXT NOT NULL UNIQUE,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id      TEXT NOT NULL,
    library_id   TEXT NOT NULL DEFAULT '',
    kind         TEXT NOT NULL DEFAULT '',
    title        TEXT NOT NULL DEFAULT '',
    series_title TEXT NOT NULL DEFAULT '',
    mode         TEXT NOT NULL DEFAULT '',
    client_name  TEXT NOT NULL DEFAULT '',
    started_at   TEXT NOT NULL,
    ended_at     TEXT NOT NULL,
    watched_ms   INTEGER NOT NULL DEFAULT 0,
    position_ms  INTEGER NOT NULL DEFAULT 0,
    duration_ms  INTEGER NOT NULL DEFAULT 0,
    completed    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_playback_history_user_started
    ON playback_history(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_playback_history_started
    ON playback_history(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_playback_history_item
    ON playback_history(item_id);
