-- Publish tokens: long-lived bearer credentials for publishing from CI (GitHub Actions) or the CLI.
-- Only the SHA-256 of the token is stored; the plaintext is shown to the user exactly once.
-- Tokens can publish results and nothing else — they never grant read access to anything private.
CREATE TABLE IF NOT EXISTS publish_tokens (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  user_email    TEXT NOT NULL,
  user_name     TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  revoked_at    INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS publish_tokens_user_idx ON publish_tokens (user_id);
