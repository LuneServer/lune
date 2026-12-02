-- Preserve per-user watch progress and marks (watchlist/favorites) when a media file is
-- removed and later replaced by a new version of the same movie or episode.

CREATE TABLE IF NOT EXISTS archived_playback_progress (
    library_id     TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    identity_key   TEXT NOT NULL,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position_ms    INTEGER NOT NULL DEFAULT 0,
    duration_ms    INTEGER NOT NULL DEFAULT 0,
    completed      INTEGER NOT NULL DEFAULT 0,
    play_count     INTEGER NOT NULL DEFAULT 0,
    last_played_at TEXT NOT NULL,
    archived_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (library_id, identity_key, user_id)
);

CREATE TABLE IF NOT EXISTS archived_user_media_marks (
    library_id   TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    identity_key TEXT NOT NULL,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('watchlist', 'favorite')),
    created_at   TEXT NOT NULL,
    archived_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (library_id, identity_key, user_id, kind)
);
