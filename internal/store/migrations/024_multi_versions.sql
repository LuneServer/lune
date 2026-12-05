-- Multi-versions & editions support: tracks an item's edition (e.g. "Director's Cut", "Extended")
-- and a logical version_group_key so multiple files of the same movie or episode collapse in
-- catalog listings while remaining selectable as versions on the detail page.

ALTER TABLE media_items ADD COLUMN edition TEXT NOT NULL DEFAULT '';
ALTER TABLE media_items ADD COLUMN version_group_key TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_media_items_version_group
    ON media_items(library_id, version_group_key)
    WHERE version_group_key != '';
