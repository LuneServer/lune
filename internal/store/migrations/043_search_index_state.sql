-- Catalog search keeps an in-memory index of titles, people and genres (internal/store/search_index.go).
-- These triggers bump one version number whenever a searchable column changes, so the server
-- knows to rebuild that index; a re-scan that rewrites rows unchanged leaves it alone.

CREATE TABLE IF NOT EXISTS search_index_state (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO search_index_state (id, version) VALUES (1, 1);

CREATE TRIGGER IF NOT EXISTS search_index_media_ai AFTER INSERT ON media_items BEGIN
    UPDATE search_index_state SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS search_index_media_ad AFTER DELETE ON media_items BEGIN
    UPDATE search_index_state SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS search_index_media_au AFTER UPDATE OF
    library_id, kind, title, original_title, sort_title, series_title, year,
    season_number, episode_number, absolute_episode_number, rating_votes,
    genres_json, cast_json, directors_json
ON media_items
WHEN old.library_id IS NOT new.library_id
  OR old.kind IS NOT new.kind
  OR old.title IS NOT new.title
  OR old.original_title IS NOT new.original_title
  OR old.sort_title IS NOT new.sort_title
  OR old.series_title IS NOT new.series_title
  OR old.year IS NOT new.year
  OR old.season_number IS NOT new.season_number
  OR old.episode_number IS NOT new.episode_number
  OR old.absolute_episode_number IS NOT new.absolute_episode_number
  OR old.rating_votes IS NOT new.rating_votes
  OR old.genres_json IS NOT new.genres_json
  OR old.cast_json IS NOT new.cast_json
  OR old.directors_json IS NOT new.directors_json
BEGIN
    UPDATE search_index_state SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS search_index_overrides_ai AFTER INSERT ON series_overrides BEGIN
    UPDATE search_index_state SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS search_index_overrides_ad AFTER DELETE ON series_overrides BEGIN
    UPDATE search_index_state SET version = version + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS search_index_overrides_au AFTER UPDATE ON series_overrides BEGIN
    UPDATE search_index_state SET version = version + 1 WHERE id = 1;
END;
