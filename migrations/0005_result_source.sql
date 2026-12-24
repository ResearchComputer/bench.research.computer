-- How a result entered the table. 'publish' = POSTed by a client (browser, CLI, GitHub Action) under a session or a
-- publish token; 'scheduled' = measured by this Worker's scheduler from one of a user's schedules. Set by the server
-- only (worker/results.ts) — the publish body never carries it — so the UI can badge server-measured rows and fold
-- them into the provider directory's rows (src/lib/directory.ts) without trusting a client-supplied label.
ALTER TABLE results ADD COLUMN source TEXT NOT NULL DEFAULT 'publish';
