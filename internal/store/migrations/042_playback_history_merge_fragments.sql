-- Merge history rows that were one viewing split apart by mid-playback renegotiation (a seek
-- outside the buffer, a quality or audio change). Until now every renegotiation started a new row.
-- A row continues the one before it (same user, item, client and address) when that one was not
-- finished and ended at most five minutes before it started. The merged row keeps the first start,
-- the last position, the summed watched time and the heaviest playback mode.

CREATE TEMP TABLE history_chain AS
WITH ordered AS (
    SELECT id, user_id, item_id, client_name, client_ip, started_at,
           LAG(ended_at)  OVER w AS prev_ended,
           LAG(completed) OVER w AS prev_completed
    FROM playback_history
    WINDOW w AS (PARTITION BY user_id, item_id, client_name, client_ip ORDER BY started_at, id)
),
grouped AS (
    SELECT id, user_id, item_id, client_name, client_ip, started_at,
           SUM(CASE WHEN prev_ended IS NOT NULL AND prev_completed = 0
                     AND julianday(started_at) - julianday(prev_ended) <= 5.0 / 1440
                    THEN 0 ELSE 1 END)
               OVER (PARTITION BY user_id, item_id, client_name, client_ip ORDER BY started_at, id
                     ROWS UNBOUNDED PRECEDING) AS grp
    FROM ordered
)
SELECT id,
       FIRST_VALUE(id) OVER (PARTITION BY user_id, item_id, client_name, client_ip, grp
                             ORDER BY started_at, id) AS head_id
FROM grouped;

CREATE TEMP TABLE history_merge AS
SELECT c.head_id,
       MIN(h.started_at) AS started_at,
       MAX(h.ended_at)   AS ended_at,
       SUM(h.watched_ms) AS watched_ms,
       MAX(h.completed)  AS completed
FROM history_chain c
JOIN playback_history h ON h.id = c.id
GROUP BY c.head_id
HAVING COUNT(*) > 1;

-- Position, duration and session come from the latest fragment.
CREATE TEMP TABLE history_last AS
SELECT head_id, position_ms, duration_ms, session_id FROM (
    SELECT c.head_id, h.position_ms, h.duration_ms, h.session_id,
           ROW_NUMBER() OVER (PARTITION BY c.head_id ORDER BY h.ended_at DESC, h.started_at DESC, h.id DESC) AS rn
    FROM history_chain c
    JOIN playback_history h ON h.id = c.id
    WHERE c.head_id IN (SELECT head_id FROM history_merge)
) WHERE rn = 1;

-- Mode and hardware acceleration come from the heaviest fragment (transcode > remux > direct).
CREATE TEMP TABLE history_heavy AS
SELECT head_id, mode, hw_accel FROM (
    SELECT c.head_id, h.mode, h.hw_accel,
           ROW_NUMBER() OVER (PARTITION BY c.head_id ORDER BY
               CASE h.mode WHEN 'transcode' THEN 3 WHEN 'remux' THEN 2 WHEN 'direct' THEN 1 ELSE 0 END DESC,
               h.started_at, h.id) AS rn
    FROM history_chain c
    JOIN playback_history h ON h.id = c.id
    WHERE c.head_id IN (SELECT head_id FROM history_merge)
) WHERE rn = 1;

DELETE FROM playback_history
WHERE id IN (
    SELECT c.id FROM history_chain c
    JOIN history_merge m ON m.head_id = c.head_id
    WHERE c.id <> c.head_id
);

UPDATE playback_history
SET started_at  = m.started_at,
    ended_at    = m.ended_at,
    watched_ms  = m.watched_ms,
    completed   = m.completed,
    position_ms = l.position_ms,
    duration_ms = l.duration_ms,
    session_id  = l.session_id,
    mode        = hv.mode,
    hw_accel    = hv.hw_accel
FROM history_merge m
JOIN history_last l ON l.head_id = m.head_id
JOIN history_heavy hv ON hv.head_id = m.head_id
WHERE playback_history.id = m.head_id;

DROP TABLE history_chain;
DROP TABLE history_merge;
DROP TABLE history_last;
DROP TABLE history_heavy;
