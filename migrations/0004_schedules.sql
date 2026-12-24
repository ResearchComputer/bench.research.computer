-- Visibility of a result row. 'public' rows are on the leaderboard; 'private' rows (a schedule whose owner chose
-- not to share) are only ever returned to their publisher. Existing rows are public.
ALTER TABLE results ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public';

-- Recurring benchmark runs configured from the site ("automations", /automations). The endpoint's full base URL and
-- API key live only inside `encrypted_secret` (AES-256-GCM under the BENCH_ENCRYPTION_KEY Worker secret, bound to this
-- row's id and user id); the clear columns hold what the UI needs: hostname, model ids, schedule and last-run state.
CREATE TABLE IF NOT EXISTS schedules (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  label               TEXT NOT NULL,
  protocol            TEXT NOT NULL,
  -- Hostname of the endpoint (no scheme, path or credentials), as on published results.
  base_url_host       TEXT,
  -- Model id as the provider names it.
  provider_model_id   TEXT NOT NULL,
  -- Catalog slug on the site.
  catalog_model_id    TEXT NOT NULL,
  reps                INTEGER NOT NULL,
  -- 5-field cron expression, evaluated in UTC (worker/schedules.ts, src/lib/schedule.ts).
  cron                TEXT NOT NULL,
  -- IANA zone of the browser that created the schedule — display only.
  timezone            TEXT,
  -- 1 = results are published to the leaderboard, 0 = stored privately for the owner.
  share               INTEGER NOT NULL,
  enabled             INTEGER NOT NULL DEFAULT 1,
  -- base64(iv || ciphertext) of {"baseUrl": "...", "apiKey": "..."}.
  encrypted_secret    TEXT NOT NULL,
  -- Masked hint of the key for the UI ("…abcd"); never the key.
  key_hint            TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  last_run_at         INTEGER,
  -- When the scheduler tick should run this next (NULL when the expression matches nothing).
  next_run_at         INTEGER,
  -- 'ok' | 'error' | NULL (never ran).
  last_status         TEXT,
  last_error          TEXT,
  last_result_id      TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS schedules_user_idx ON schedules (user_id, created_at);
CREATE INDEX IF NOT EXISTS schedules_due_idx ON schedules (enabled, next_run_at);

-- One row per execution of a schedule: aggregates only (the samples live in the result row), for the owner's history.
CREATE TABLE IF NOT EXISTS schedule_runs (
  id                INTEGER PRIMARY KEY,
  schedule_id       TEXT NOT NULL,
  user_id           TEXT NOT NULL,
  started_at        INTEGER NOT NULL,
  duration_ms       INTEGER NOT NULL,
  -- 'ok' | 'error'
  status            TEXT NOT NULL,
  ttft_ms           REAL,
  tokens_per_second REAL,
  latency_ms        REAL,
  result_id         TEXT,
  error             TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS schedule_runs_schedule_idx ON schedule_runs (schedule_id, started_at DESC);
