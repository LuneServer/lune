-- Refresh-token reuse detection. Each rotation keeps the previous refresh hash so a replayed
-- (stolen) refresh token can be recognised and its session revoked.
ALTER TABLE sessions ADD COLUMN prev_refresh_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_sessions_prev_refresh_hash ON sessions(prev_refresh_hash);
