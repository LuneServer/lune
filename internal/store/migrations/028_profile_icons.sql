-- Customizable Profile Icons: allow users and managed profiles to select a
-- curated preset icon (empty string defaults to the user's monogram).

ALTER TABLE users ADD COLUMN avatar_icon TEXT NOT NULL DEFAULT '';
