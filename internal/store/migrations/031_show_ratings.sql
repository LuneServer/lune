-- A show's own TMDB score. media_items.rating on an episode row is that episode's score, so the
-- series score cannot be derived from it.
CREATE TABLE IF NOT EXISTS tmdb_show_ratings (
    tmdb_id TEXT PRIMARY KEY,
    rating  REAL NOT NULL
);
