-- External ratings cache (IMDb non-commercial dataset + optional MDBList for Rotten Tomatoes & Metacritic).
-- Keyed by canonical lookup key: "imdb:tt..." (shared across episodes of a series and multi-version movies),
-- or "tmdb:movie:<id>" / "tmdb:tv:<id>" as a fallback when no IMDb ID is present.
CREATE TABLE IF NOT EXISTS external_ratings (
    lookup_key           TEXT PRIMARY KEY,
    imdb_rating          REAL,
    imdb_votes           INTEGER,
    rt_critic            INTEGER,
    rt_critic_certified  INTEGER NOT NULL DEFAULT 0,
    rt_audience          INTEGER,
    metacritic           INTEGER,
    imdb_updated_at      TEXT,
    mdblist_updated_at   TEXT
);
