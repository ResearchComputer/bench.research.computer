-- Token usage ledger behind "Your dashboard" (/dashboard): what every benchmark run consumed, summed per user,
-- endpoint (the label the user gave it + its hostname), provider model id and site model.
-- Browser runs are reported by the site right after each run (POST /api/me/usage); CLI publishes are counted by
-- the publish route; scheduled runs by the scheduler. Measurements only — never a key, never a full URL.
CREATE TABLE IF NOT EXISTS usage (
  user_id            TEXT NOT NULL,
  provider_label     TEXT NOT NULL,
  -- Hostname of the measured endpoint only ('' when unknown); no scheme, path or credentials.
  base_url_host      TEXT NOT NULL DEFAULT '',
  provider_model_id  TEXT NOT NULL,
  model_id           TEXT NOT NULL,
  runs               INTEGER NOT NULL,
  output_tokens      INTEGER NOT NULL,
  prompt_tokens      INTEGER NOT NULL,
  -- Runs in which at least one sample's prompt token count was estimated rather than reported by the provider.
  estimated_runs     INTEGER NOT NULL DEFAULT 0,
  last_at            INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider_label, base_url_host, provider_model_id, model_id)
) STRICT;

CREATE INDEX IF NOT EXISTS usage_user_last_idx ON usage (user_id, last_at DESC);
