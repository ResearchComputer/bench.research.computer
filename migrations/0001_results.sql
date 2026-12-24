-- Community benchmark results published to bench.research.computer.
-- Stores measurements only: never API keys, never full endpoint URLs (host only),
-- never raw emails. Identity is an opaque Neon Auth user id plus a public tag.

CREATE TABLE IF NOT EXISTS results (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL,
  -- Stable, non-reversible public label derived from user_id (shown as "u/xxxxxxxx").
  user_tag            TEXT NOT NULL,
  model_id            TEXT NOT NULL,
  provider_label      TEXT NOT NULL,
  protocol            TEXT NOT NULL,
  -- Hostname of the measured endpoint only (no scheme, path, or credentials).
  base_url_host       TEXT,
  provider_model_id   TEXT NOT NULL,
  -- Aggregates are recomputed server-side from samples_json on insert.
  ttft_ms             REAL NOT NULL,
  tokens_per_second   REAL NOT NULL,
  latency_ms          REAL NOT NULL,
  total_tokens        INTEGER NOT NULL,
  reps                INTEGER NOT NULL,
  samples_json        TEXT NOT NULL,
  client              TEXT,
  -- ISO country code of the Cloudflare colo that received the publish request.
  region              TEXT,
  created_at          INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS results_model_created_idx ON results (model_id, created_at DESC);
CREATE INDEX IF NOT EXISTS results_user_created_idx ON results (user_id, created_at DESC);
