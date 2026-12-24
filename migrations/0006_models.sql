-- Models visitors added from the Hugging Face Hub ("Add a model" on the index page, signed in). The built-in
-- catalog stays in src/data/catalog.ts; this table is the rest of the catalog, read by every model page,
-- publish and schedule (worker/models.ts). The Worker verifies a repository against the Hub before inserting it
-- (worker/models.ts) and stores the Hub's canonical id (`hf_id`), so `id` — the slug, `qwen--qwen3-32b` — and
-- `hf_id` are both unique. Rows are never edited and never deleted: results and schedules point at `id`.
CREATE TABLE IF NOT EXISTS models (
  id                  TEXT PRIMARY KEY,
  -- Hub repository id with its original case, e.g. 'Qwen/Qwen3-32B'.
  hf_id               TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  creator             TEXT NOT NULL,
  description         TEXT NOT NULL,
  -- JSON array of short tags.
  tags_json           TEXT NOT NULL,
  -- From the repository's config.json when it is public and has one; NULL when unknown.
  context_window      INTEGER,
  -- Hub pipeline tag ('text-generation', …); NULL when the Hub could not classify the architecture.
  pipeline_tag        TEXT,
  -- Hub commit the lookup saw.
  hf_sha              TEXT,
  -- Opaque Neon Auth user id of whoever added it.
  added_by            TEXT NOT NULL,
  created_at          INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS models_created_idx ON models (created_at DESC);
