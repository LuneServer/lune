-- Per-session detail captured at playback time (quality, client, network), plus episode labelling.

ALTER TABLE playback_history ADD COLUMN client_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE playback_history ADD COLUMN hw_accel TEXT NOT NULL DEFAULT '';
ALTER TABLE playback_history ADD COLUMN video_codec TEXT NOT NULL DEFAULT '';
ALTER TABLE playback_history ADD COLUMN video_height INTEGER NOT NULL DEFAULT 0;
ALTER TABLE playback_history ADD COLUMN video_hdr TEXT NOT NULL DEFAULT '';
ALTER TABLE playback_history ADD COLUMN audio_codec TEXT NOT NULL DEFAULT '';
ALTER TABLE playback_history ADD COLUMN audio_channels INTEGER NOT NULL DEFAULT 0;
ALTER TABLE playback_history ADD COLUMN bitrate INTEGER NOT NULL DEFAULT 0;
ALTER TABLE playback_history ADD COLUMN season_number INTEGER NOT NULL DEFAULT 0;
ALTER TABLE playback_history ADD COLUMN episode_number INTEGER NOT NULL DEFAULT 0;
ALTER TABLE playback_history ADD COLUMN year INTEGER NOT NULL DEFAULT 0;
