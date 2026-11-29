-- Signature of the sidecar files an item's metadata is read from (.nfo, local artwork,
-- subtitles), so incremental scans re-process an item when one of them is added, edited
-- or removed even though the media file itself is unchanged. Empty means not yet recorded:
-- the next scan stores it without re-processing the item.
ALTER TABLE media_items ADD COLUMN sidecar_sig TEXT NOT NULL DEFAULT '';
