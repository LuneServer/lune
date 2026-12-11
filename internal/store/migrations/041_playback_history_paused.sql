-- The player state at a session's last heartbeat, so time spent paused is never counted as watched.

ALTER TABLE playback_history ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
