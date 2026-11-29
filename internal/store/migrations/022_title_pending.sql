-- When an episode was first matched on TMDB without a real name ("TBA", or empty), so scans can
-- re-check TMDB for it on a timer while its file is unchanged. Empty means not pending.
ALTER TABLE media_items ADD COLUMN title_pending_since TEXT NOT NULL DEFAULT '';

-- Episodes indexed before this with a "TBA" style title are re-checked from the next scan.
UPDATE media_items
SET title_pending_since = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE kind = 'episode'
  AND lower(trim(title)) IN ('tba', 'tbd', 'tbc', 'to be announced', 'to be determined', 'to be confirmed')
  AND locked_fields NOT LIKE '%"title"%';
