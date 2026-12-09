-- Watch Together people. together_contacts holds, per user, everyone they've been in a room with
-- (invite suggestions, newest first) and the people they've marked as favourites; favourites can
-- also be added by exact username. Groups are named sets of a user's people, invited in one go.
CREATE TABLE IF NOT EXISTS together_contacts (
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    favourite       INTEGER NOT NULL DEFAULT 0,
    last_watched_at TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (user_id, contact_id)
);

CREATE TABLE IF NOT EXISTS together_groups (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_together_groups_user ON together_groups(user_id, name);

CREATE TABLE IF NOT EXISTS together_group_members (
    group_id  TEXT NOT NULL REFERENCES together_groups(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, member_id)
);

-- Who may invite a user to a room: 'everyone' on the server (default), 'favourites' (only
-- people this user has marked as a favourite), or 'nobody'.
CREATE TABLE IF NOT EXISTS together_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    invites TEXT NOT NULL DEFAULT 'everyone'
);
