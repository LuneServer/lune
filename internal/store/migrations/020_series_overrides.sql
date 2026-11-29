-- Admin-edited (locked) series metadata. Series are grouped from episodes by series_title, so
-- an override records how to find its series again after scans re-parse titles: the series
-- TMDB ID and the normalised title keys (NormalizeSeriesKey) the series has gone by.
-- series_title is the grouping title the override is attached to (NULL while no episodes
-- match); CanonicalizeSeriesTitles keeps it current.
CREATE TABLE IF NOT EXISTS series_overrides (
    id             TEXT PRIMARY KEY,
    library_id     TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    series_title   TEXT COLLATE NOCASE,
    tmdb_id        TEXT NOT NULL DEFAULT '',
    aliases        TEXT NOT NULL DEFAULT '[]',
    base_title     TEXT NOT NULL DEFAULT '',
    title          TEXT NOT NULL DEFAULT '',
    original_title TEXT NOT NULL DEFAULT '',
    year           INTEGER,
    overview       TEXT NOT NULL DEFAULT '',
    tagline        TEXT NOT NULL DEFAULT '',
    rating         REAL NOT NULL DEFAULT 0,
    content_rating TEXT NOT NULL DEFAULT '',
    genres_json    TEXT NOT NULL DEFAULT '[]',
    studios_json   TEXT NOT NULL DEFAULT '[]',
    cast_json      TEXT NOT NULL DEFAULT '[]',
    poster_path    TEXT NOT NULL DEFAULT '',
    backdrop_path  TEXT NOT NULL DEFAULT '',
    locked_fields  TEXT NOT NULL DEFAULT '[]',
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_series_overrides_attached
    ON series_overrides(library_id, series_title)
    WHERE series_title IS NOT NULL;
