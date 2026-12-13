-- Resolution needs width as well as height: a 1080p scope film is 1920x800, which a height-only
-- rule files as 720p. Backfill from the catalog where the item still exists.

ALTER TABLE playback_history ADD COLUMN video_width INTEGER NOT NULL DEFAULT 0;

UPDATE playback_history
SET video_width = COALESCE((SELECT m.video_width FROM media_items m WHERE m.id = playback_history.item_id), 0)
WHERE video_width = 0;
