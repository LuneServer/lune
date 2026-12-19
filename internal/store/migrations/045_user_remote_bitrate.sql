-- Per-user cap on playback bitrate for sessions from outside the local network (bits/s).
-- 0 means no cap. LAN playback is never limited by it.
ALTER TABLE users ADD COLUMN remote_max_bitrate INTEGER NOT NULL DEFAULT 0;
