-- Feature #4: Multiple root folders per library & per-library ignore rules.

ALTER TABLE libraries ADD COLUMN additional_paths_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE libraries ADD COLUMN ignore_patterns_json  TEXT NOT NULL DEFAULT '[]';
