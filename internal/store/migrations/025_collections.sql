-- Collections (off by default): supports both TMDB auto-synced movie collections
-- and admin-curated manual collections, with ordered item membership.

CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_name TEXT NOT NULL DEFAULT '',
    overview TEXT NOT NULL DEFAULT '',
    poster_path TEXT NOT NULL DEFAULT '',
    backdrop_path TEXT NOT NULL DEFAULT '',
    tmdb_collection_id INTEGER,
    source TEXT NOT NULL DEFAULT 'manual',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_collections_tmdb_id
    ON collections(tmdb_collection_id)
    WHERE tmdb_collection_id IS NOT NULL AND tmdb_collection_id > 0;

CREATE INDEX IF NOT EXISTS idx_collections_sort_name
    ON collections(sort_name COLLATE NOCASE, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS collection_items (
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    PRIMARY KEY (collection_id, media_item_id)
);

CREATE INDEX IF NOT EXISTS idx_collection_items_collection
    ON collection_items(collection_id, position, added_at);

CREATE INDEX IF NOT EXISTS idx_collection_items_media
    ON collection_items(media_item_id);
