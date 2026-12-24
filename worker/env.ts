/** Bindings declared in wrangler.json plus secrets set via `wrangler secret put`. */
export interface Env {
  /** Cloudflare D1 database holding published results. */
  DB: D1Database
  /** Static assets (the built SPA in dist/), served with SPA fallback. */
  ASSETS: Fetcher

  // ---- Ada AI OAuth 2.0 + PKCE (worker/auth.ts) ----
  /** OAuth 2.0 client ID from Ada AI (https://docs.ada.ai/docs/oauth-apps). */
  ADA_AI_CLIENT_ID: string
  /** OAuth 2.0 client secret from Ada AI. */
  ADA_AI_CLIENT_SECRET: string
  /** Registered OAuth callback URL, e.g. https://bench.research.computer/oauth/callback */
  ADA_AI_CALLBACK?: string
  /** Optional override for the Ada AI authorize endpoint (tests point it at the mock). */
  ADA_AI_AUTHORIZE_URL?: string
  /** Optional override for the Ada AI API base URL (tests point it at the mock). */
  ADA_AI_API_BASE_URL?: string
  /** ≥32 random chars used to sign session and OAuth state JWT cookies (and HMAC user tags). Generate with `openssl rand -base64 32`. */
  AUTH_SESSION_SECRET: string

  // ---- user schedules / automations (worker/schedules.ts) ----
  /**
   * 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts the API keys of scheduled endpoints at rest.
   * Set it once: rotating it makes every existing schedule undecryptable, so `npm run deploy` only sets it when missing.
   */
  BENCH_ENCRYPTION_KEY?: string
  /** "1"/"true" skips the scheduler tick (the `every 15 minutes` Cron Trigger) without removing it. */
  BENCH_SCHEDULER_DISABLED?: string

  // ---- models added from Hugging Face (worker/models.ts) ----
  /** Root of the Hub API, `https://huggingface.co` unless overridden (tests point it at the mock). */
  HF_API_BASE_URL?: string
}
