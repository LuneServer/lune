-- Metadata fields an admin edited and locked (JSON array of field names, e.g. ["title","year"]).
-- Scans and refreshes keep the stored value of every locked field.
ALTER TABLE media_items ADD COLUMN locked_fields TEXT NOT NULL DEFAULT '[]';
