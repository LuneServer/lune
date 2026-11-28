-- Series a user removed from Continue Watching / Next Up. A series stays hidden
-- until the user plays one of its episodes after hidden_at.
CREATE TABLE IF NOT EXISTS next_up_hidden (
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    library_id   TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    series_title TEXT NOT NULL COLLATE NOCASE,
    hidden_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (user_id, library_id, series_title)
);
