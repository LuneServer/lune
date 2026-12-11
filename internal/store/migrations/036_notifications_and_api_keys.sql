-- Outbound notification channels (Discord, ntfy, Pushover, SMTP, signed webhooks)
-- and admin-issued scoped API keys for automation and dashboards.

CREATE TABLE IF NOT EXISTS notification_channels (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    provider     TEXT NOT NULL CHECK (provider IN ('discord', 'ntfy', 'pushover', 'smtp', 'webhook')),
    enabled      INTEGER NOT NULL DEFAULT 1,
    events_json  TEXT NOT NULL DEFAULT '[]',
    config_json  TEXT NOT NULL DEFAULT '{}',
    last_event   TEXT NOT NULL DEFAULT '',
    last_sent_at TEXT,
    last_error   TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_notification_channels_enabled
    ON notification_channels(enabled);

CREATE TABLE IF NOT EXISTS api_keys (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    key_prefix   TEXT NOT NULL,
    key_hash     TEXT NOT NULL UNIQUE,
    scopes_json  TEXT NOT NULL DEFAULT '[]',
    created_by   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at   TEXT,
    last_used_at TEXT,
    last_used_ip TEXT NOT NULL DEFAULT '',
    revoked_at   TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_api_keys_created_at
    ON api_keys(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_api_keys_revoked_at
    ON api_keys(revoked_at);
