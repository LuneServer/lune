-- TMDB vote counts behind media_items.rating and tmdb_show_ratings.rating. NULL means unknown
-- (rows indexed before this migration until the startup backfill fills them). Exposed to
-- clients as rating_votes for display only (whether a TMDB score may stand in for a missing
-- selected source); rating filters and sorting never read it.
ALTER TABLE media_items ADD COLUMN rating_votes INTEGER;
ALTER TABLE tmdb_show_ratings ADD COLUMN votes INTEGER;
