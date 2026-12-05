-- TMDB collections list their titles by release date until an admin reorders them by hand;
-- custom_order records that the stored positions are an admin's order and should win.
ALTER TABLE collections ADD COLUMN custom_order INTEGER NOT NULL DEFAULT 0;
