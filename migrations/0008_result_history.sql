-- Every run of an endpoint's series now stays in `results` (the listings show the newest one, worker/results.ts):
-- an index in the series' own order keeps that "newest per series" cheap as the history grows.
CREATE INDEX IF NOT EXISTS results_series_idx
  ON results (user_id, model_id, provider_label, base_url_host, provider_model_id, created_at DESC);
