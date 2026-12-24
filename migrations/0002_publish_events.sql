-- One row per accepted publish *event*. Results rows can be replaced when a user re-benchmarks
-- the same endpoint, so counting stored rows would under-count; the rate limit reads this table.
-- Rows are pruned per user on each publish (only the last ~day matters).
CREATE TABLE IF NOT EXISTS publish_events (
  id          INTEGER PRIMARY KEY,
  user_id     TEXT NOT NULL,
  created_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS publish_events_user_created_idx ON publish_events (user_id, created_at);
