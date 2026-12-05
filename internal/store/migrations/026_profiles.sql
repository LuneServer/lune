-- Household Profiles & Parental Controls: per-user maximum content rating,
-- Kids profile flag, optional Argon2id PIN hash for fast household switching,
-- and visibility in the household profile picker.

ALTER TABLE users ADD COLUMN max_content_rating TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN is_kids INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN pin_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN household_visible INTEGER NOT NULL DEFAULT 1;
