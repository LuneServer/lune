-- Household-Scoped Managed Profiles: associate managed sub-profiles with their
-- owning account so each user owns an isolated household.

ALTER TABLE users ADD COLUMN owner_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_users_owner_id ON users(owner_id) WHERE owner_id != '';
