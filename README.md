# bench.research.computer

LLM provider benchmarks in the style of
[artificialanalysis.ai/models/<model>/providers](https://artificialanalysis.ai/models/glm-5-2/providers) —
with one big difference: **anyone can plug in their own endpoint + API key and benchmark it live from the browser**,
and **publish the result** to the public comparison table for everyone to see.

React 19 + TypeScript + Vite + Tailwind CSS v4, served by a **Cloudflare Worker** with **Cloudflare D1** storage and
**Ada AI OAuth 2.0 (+ PKCE)** for sign-in. Deployed at **https://bench.research.computer**.

**The site holds no provider keys and takes no measurements of its own.** Every number on it was measured with a
visitor's own key — in their browser, with the CLI, or by the Worker on a schedule they created.

## What it does

- **`/`** — **Rankings**: every published run by model and provider as a ranked bar chart — switch between output speed,
  time to first token and latency; provider chips switch providers on and off; hovering a row lines up a model's
  providers and fills a readout; a speed-vs-first-token scatter sits beside it; a browser with unpublished runs of its
  own gets a **My runs** switch that overlays them. Bars are relative to the best, as on the model pages; the faint band
  past a bar and the cross through a scatter point are the run's range over its repetitions (min–max of the reps — a
  range, not a confidence interval; more repetitions narrow it).
- the model index: per-model provider counts (listed · yours · published) and the fastest measured speed;
  **Bench a model** (signed in) — the one form; a public Hugging Face repository typed into it gets a model page when
  you save — see _Extending the catalog_.
- **Account menu** (signed in, top right): **Your dashboard** (`/dashboard`: every result your endpoints produced,
  across models, devices and the scheduler, plus your token ledger) and **Bench a model** — the one form, from any
  page. Its first field, _model to bench_, is a combobox over the models on the site (search by name; site id and Hub
  id resolve directly); a Hub id that is not on the site yet is verified as you type and gets a page when you save.
  Then the endpoint: a dropdown of your saved endpoints (only the _provider model id_ is left to fill, prefilled from
  the model) or a new one; **Save & run** lands on the model page with the benchmark already going, **Save without
  running** just stores it. Tick **Also run it on a schedule** and the same form sets the recurring run (the _When_
  picker, private by default, the consent to store the key encrypted): **Save & schedule** then opens Your automations
  with the new entry, **Save & run** measures it now as well.
- **`/models/:id/providers`** — the comparison page for one model (also reachable as `/models/<org>/<name>/providers`,
  e.g. `/models/Qwen/Qwen3-32B/providers`):
  - sortable table of **Time to First Token**, **Output Speed (tok/s)** and **Latency** across providers
  - three kinds of rows: **listed provider** rows (the provider _directory_ in `src/data/catalog.ts` — only a built-in
    model has one, and production ships none today; each showing the latest **public scheduled run** against that
    provider's official endpoint, and `—` until someone schedules one), **Your benchmark** rows (measured in this browser, kept in `localStorage`) and
    **published** rows from other visitors (served from D1). A new run of an endpoint does not pile up a second row:
    it becomes that row, and the earlier runs stay as its **history** — expand the row for **Over time**, one point per
    run at its median with the range over its repetitions, switchable between the three metrics
  - **Benchmark your endpoint** (the page's header button, or the account menu's **Bench a model**): the same form — pick a
    provider preset, paste a key, _Save & run benchmark_ (or _Save without running_). Signed-in only: asked for signed
    out, the sign-in modal opens first and the form follows, prefilled with the model you started from. An endpoint is
    entered once and reused from every model page: the form's **Endpoint** dropdown lists the saved ones (pick one →
    only the _provider model id_ is left to fill, prefilled for that model). The model page itself carries no form —
    only the running/finished run's card
  - live progress card with the model's output streaming in token-by-token
  - after a run: **Publish** (or _Sign in to publish_), with an optional _auto-publish future runs_ switch
  - **Schedule** on any of your measured rows, on a saved endpoint from your dashboard, _or on any listed provider_ (signed in): run it hourly / daily / weekly from
    Cloudflare's edge while your browser is closed — with your key, opt-in, encrypted at rest. For a listed provider
    the endpoint URL and model id are the site's, so the run lands under that provider's name (public by default);
    for your own endpoint the results are private to you unless you flip the schedule to public. This is also
    the only way to benchmark providers whose APIs send no CORS headers (CSCS Inference, for one): a browser
    run cannot reach them, a scheduled run executes on the server and can
  - expand any row to see every individual sample; delete or unpublish your own
- **`/automations`** — your schedules: next slot, last run, a 20-run history, share / pause / run now / delete.
- **Color theme** — light or dark, following the device (`prefers-color-scheme`) until you pick one from the button next
  to the sign-in control. The choice is kept in this browser (`brc.theme.v1`), and the page is themed before its first
  paint (an inline snippet in `index.html` that mirrors `src/lib/theme.ts`). Every color in the UI is a semantic token
  in `src/index.css`: the `@theme` block is the light theme, `:root[data-theme='dark']` swaps all of them.

### Supported endpoint protocols

| Protocol               | Use with                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OpenAI-compatible**  | OpenAI, Z.ai, OpenRouter, Together, Groq, Fireworks, DeepInfra, Novita, SiliconFlow, CSCS Inference (schedule only — no CORS), vLLM, Ollama, llama.cpp, LM Studio, … |
| **Anthropic Messages** | api.anthropic.com or any `/v1/messages` endpoint (sends the CORS-enabling header)                                                                                    |
| **Google Gemini**      | generativelanguage.googleapis.com, Vertex AI express mode                                                                                                            |

## Architecture

```
browser (React SPA, static assets on the Worker)
  │  GET     /api/me                                            ← who is signed in (HttpOnly first-party cookie)
  │  GET     /api/auth/login · POST /api/auth/sign-out          ← Ada AI OAuth 2.0 + PKCE sign-in / sign-out
  │  GET     /oauth/callback                                    ← OAuth redirect target (handled by the Worker)
  │  GET     /api/models                                        ← models visitors added from Hugging Face (JSON)
  │  GET/POST/DELETE /api/models/:id/results, /api/results/:id    ← community results (JSON)
  │  /api/schedules[/:id][/run]                                 ← your recurring runs ("automations")
  └── provider endpoints directly (SSE) — never proxied

bench CLI (scripts/benchmark.ts, Node) ── provider endpoints directly ── POST results with a publish token

Cloudflare Worker `scheduled` (Cron Trigger) ── your scheduled endpoints (key = yours, stored encrypted, opt-in) ── D1

Cloudflare Worker (Hono)  ── worker/index.ts
  ├─ /api/auth/login · /oauth/callback · /api/auth/sign-out  Ada AI OAuth 2.0 + PKCE (worker/auth.ts): first-party
  │                                                          HttpOnly; Secure; SameSite=Lax JWT session cookie
  ├─ /api/models        GET (public) · POST /api/models, /api/models/lookup (signed in): the Hugging Face registry
  ├─ /api/models/:id/results  GET (public) · POST (signed in, validated, rate-limited)
  ├─ /api/results/:id   DELETE (owner only)      /api/results/summary (public)      /api/me
  ├─ /api/tokens        GET · POST · DELETE (signed in) — publish tokens for the CLI
  ├─ /api/schedules    GET · POST · PATCH · DELETE, POST /run (signed in) — recurring runs, keys encrypted at rest
  ├─ /api/me/results   GET (signed in) — everything you stored, public and private, across models: the dashboard
  ├─ /api/me/usage     GET · POST · DELETE (signed in) — your token ledger: browser runs reported here, schedules and CLI publishes counted server-side
  └─ /*                 the built SPA (dist/) with single-page fallback
  scheduled()           "*/15 * * * *" scheduler tick (worker/schedules.ts): due automations, most-overdue first
          │
          ▼
Cloudflare D1 (migrations/)  tables: results, publish_events, publish_tokens, schedules, schedule_runs, models, usage
```

Everything that touches a provider API key stays in the browser — or, for the CLI, in the environment of whoever runs
it. The Worker only ever receives what is explicitly published: the samples, the endpoint's **hostname** (no scheme,
path or credentials), the provider model id, a label, and an anonymous per-user tag. The one exception is opt-in: a
_scheduled_ run needs the key while your browser is closed, so the automations feature asks for explicit consent and
keeps the key AES-256-GCM-encrypted in D1 (see below). There are no `PROVIDER_KEY_*` secrets, no site-owned keys, no
server-side measurement the visitor did not ask for.

### Privacy model

- API keys live in the browser's `localStorage` and are sent only to the base URL you typed in. The UI masks them.
  A saved endpoint is one record (URL + key) however many models you run it for; the model id it sent for each model
  is remembered alongside it (`modelIds`), so reusing it elsewhere never duplicates the key.
- Nothing is uploaded unless you click **Publish** (or enable auto-publish). Publishing sends the measurements, the
  endpoint **hostname** and an anonymous tag — never the key, never the full URL.
- Sign-in uses Ada AI OAuth 2.0 + PKCE (`identity:read` scope only). The Worker handles the code exchange, reads
  `/oauth/userinfo`, revokes the one-time SSO bearer token, and sets a first-party `HttpOnly` JWT session cookie.
- **Automations are opt-in.** Creating one asks for a literal "I'm OK with …" before anything leaves the browser. Before
  the key is sealed, the Worker checks from Cloudflare's own network that the host answers (`GET /models`, no key sent): a
  hostname that only resolves on a VPN, or an IP-allow-listed host, is refused up front with `ENDPOINT_UNREACHABLE` — a
  scheduled run could never reach it, while browser runs on your network keep working. The endpoint's base URL + key are
  then sealed with AES-256-GCM under the Worker secret `BENCH_ENCRYPTION_KEY`, bound to
  the schedule's row and your user id; they are opened only inside a run, sent only to that base URL, never logged
  (error text is scrubbed of the key), never returned by any API (the UI gets a `…abcd` hint and the hostname), and
  erased the moment you delete the schedule. Results are **private by default** — visible only to you, with a
  "Private" badge — until you flip the schedule to public.
- Delete an endpoint to remove its key and results locally; unpublish to remove the server copy. You can also delete
  published rows from another browser by signing in with the same account.
- **Token usage** is a ledger, not a log: per endpoint × model, the number of runs and the output / prompt token
  counts summed from the recorded samples — never prompts or completions. This browser's copy is in `localStorage`
  (`brc.usage.v1`); signed in, each run is reported to your account (`POST /api/me/usage`, same key + counts) so the
  dashboard can add scheduled runs and CLI publishes, which the server counts itself. **Reset usage** empties both.

### Trust model for published rows

The server trusts nothing the client computes:

- every aggregate (TTFT, tok/s, latency, totals) is **recomputed from the raw samples** on insert
- strict payload validation (types, bounds, `2 × reps` samples, no duplicates), 64 KB body cap
- rate limits: 30 publishes per user per hour, 300 per day (counted as _events_, so re-publishing cannot bypass them)
- re-benchmarking the **same endpoint identity** (model × label × hostname × provider model id) **replaces** your
  earlier published row instead of piling up duplicates
- rows carry the publisher's Cloudflare colo region and time; the publisher is shown as `u/xxxxxxxx` (HMAC of the user id)
- rows carry a client label (`Cloudflare Workers (scheduled)`, `CLI · Linux x64 · node 22`, a browser string), so
  you can see where a number came from; scheduled rows belong to the user who created the schedule, like any other row
- rows carry a `source`: `publish` (browser or CLI, client-claimed) or `scheduled` (set by the Worker when _it_ ran the
  measurement — a publish body cannot claim it). The provider directory only ever shows `scheduled` + `public` rows whose
  **host and provider model id equal the site's own preset** for that provider, so the number under "Z.ai" was measured by
  the Worker against the URL the site lists, and nothing a browser publishes can pose as it (`src/lib/directory.ts`)
- publish tokens (`brc_pub_…`) are stored as SHA-256 hashes, can only publish, and are shown exactly once

## Getting started

Requirements: Node 20+, a Cloudflare account (for deploy), and either an Ada AI OAuth app **or** nothing at
all (the bundled mock is enough for development and tests).

```bash
npm install
cp .dev.vars.example .dev.vars      # fill in the two values (see below) — or point them at the mock
npm run dev:api                     # Cloudflare Worker on http://127.0.0.1:8787 (D1 local, hot reload)
npm run dev                         # Vite dev server on http://localhost:5173, /api/* proxied to :8787
```

`npm run preview` builds the app and serves everything from the Worker on http://127.0.0.1:8787 — exactly the production
shape. Both `dev:api` and `preview` apply the D1 migrations to the local database first (`wrangler dev` does not do that
by itself); `npm run db:migrate:local` runs it standalone.

### `.dev.vars` / `deploy.env` — two ways

```ini
ADA_AI_CLIENT_ID=...        # Ada AI OAuth app client ID (https://docs.ada.ai/docs/oauth-apps)
ADA_AI_CLIENT_SECRET=...    # Ada AI OAuth app client secret
ADA_AI_CALLBACK=https://bench.research.computer/oauth/callback
AUTH_SESSION_SECRET=...     # any random string ≥ 32 chars (openssl rand -base64 32); signs session & OAuth state cookies
```

**Option A — real Ada AI OAuth locally.** Register `http://127.0.0.1:8787/oauth/callback` as an allowed redirect URI
on your Ada AI OAuth app, put `ADA_AI_CLIENT_ID`, `ADA_AI_CLIENT_SECRET`, `ADA_AI_CALLBACK`, and `AUTH_SESSION_SECRET`
in `.dev.vars`.

**Option B — the bundled mock.** `node scripts/mock-ada-oauth.mjs` starts an OAuth 2.0 + PKCE server on
http://127.0.0.1:7070 (authorize consent page, `/oauth/token` with Basic auth + PKCE S256, `/oauth/userinfo`,
`/oauth/revoke`). Set `ADA_AI_AUTHORIZE_URL=http://127.0.0.1:7070/oauth/authorize`,
`ADA_AI_API_BASE_URL=http://127.0.0.1:7070`, `ADA_AI_CALLBACK=http://127.0.0.1:8787/oauth/callback`, and any
`ADA_AI_CLIENT_ID` / `ADA_AI_CLIENT_SECRET` / ≥ 32-char `AUTH_SESSION_SECRET`. This is what `npm test` uses.

> Cookies are `Secure`. Chrome, Edge and Firefox accept them on `http://localhost` / `http://127.0.0.1`; Safari may not.

## Deploying

```bash
npm run cf:login        # interactive OAuth (or export CLOUDFLARE_API_TOKEN)
# put ADA_AI_CLIENT_ID, ADA_AI_CLIENT_SECRET (and optionally ADA_AI_CALLBACK) in deploy.env
npm run deploy
```

`scripts/deploy.mjs` is idempotent and does, in order: check Cloudflare auth → create the D1 database if `wrangler.json`
still has the placeholder id and write the real id back → apply migrations remotely → build → `wrangler deploy`
(Worker + static assets + the `bench.research.computer` custom domain) → set Ada AI OAuth Worker secrets (from
`deploy.env` / `.dev.vars` / the env; skipped if absent, the site then runs with sign-in disabled) → generate and set
`AUTH_SESSION_SECRET` and `BENCH_ENCRYPTION_KEY` if the Worker does not have them yet → `GET /api/health`.
`npm run deploy -- --dry-run` prints the plan; `--no-secrets` leaves secrets alone.

Requirements on the Cloudflare side: the `research.computer` zone must be in the account (custom domains are created on
it, with TLS issued automatically).

The deploy also registers the one Cron Trigger in `wrangler.json` (`*/15 * * * *`), which runs users' automations. There
is nothing else to configure: the site needs no provider keys of its own. If you want numbers under a listed provider
before anyone else does, schedule it from the UI like everybody else — your key, your schedule, deletable by you.

In your Ada AI OAuth app settings, confirm that `https://bench.research.computer/oauth/callback` is registered as an
allowed redirect URI and that the `identity:read` scope is enabled.

## Methodology

Two fixed tasks, run `reps` times each after one discarded warm-up request:

| Metric              | Task                                 | Calculation                                        |
| ------------------- | ------------------------------------ | -------------------------------------------------- |
| Time to First Token | short prompt, ≤32 output tokens      | median wall-clock until the first streamed token   |
| Output Speed        | ~300-word answer, ≤512 output tokens | `output tokens / (total − TTFT)`, median over reps |
| Latency             | same long task                       | median total wall-clock for the complete answer    |

Token counts come from the provider's usage report when available; otherwise a 4 chars/token estimate is used.
A 3× run costs roughly 1.6K output tokens.

## HTTP API

| Method & path                  | Auth             | Purpose                                                                                                                                                                                                                                                                       |
| ------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`              | –                | `{ ok, results, authConfigured, schedulesConfigured, region }`                                                                                                                                                                                                                |
| `GET /api/me`                  | session          | current user or `null`                                                                                                                                                                                                                                                        |
| `GET /api/models/:id/results`  | optional         | latest ≤200 published rows for a model; `mine` flag per row when signed in; `source` is `publish` or `scheduled` (server-set)                                                                                                                                                 |
| `POST /api/models/:id/results` | session or token | publish; body = `{ providerLabel, protocol, baseUrlHost, providerModelId, reps, samples, client }` (`source` is ignored — always stored as `publish`); returns `{ result, replaced[] }`. Tokens: `Authorization: Bearer brc_pub_…`                                            |
| `DELETE /api/results/:id`      | owner            | unpublish — the endpoint's whole series, earlier runs included (404 for everyone else)                                                                                                                                                                                                                                             |
| `GET /api/results`            | –                | `{ results: CommunityResult[] }` — the newest public run of every endpoint series across all models (`mine` for their publisher): the index's rankings |
| `GET /api/results/:id/history` | –               | `{ results: CommunityResult[] }` — every run of the result's endpoint series the viewer may see, oldest first: the "Over time" chart |
| `GET /api/results/summary`     | –                | per model: `{ count, bestTokensPerSecond, latest }`                                                                                                                                                                                                                           |
| `GET /api/models`              | –                | `{ models: Model[] }` — every model on the site: built-in ones first (none in production today), then those visitors added from Hugging Face                                                                                                                                                                         |
| `POST /api/models/lookup`      | session          | verify a Hub repository before adding it; body `{ hfId }` → `{ lookup: { hfId, name, creator, contextWindow, tags, pipelineTag, downloads, likes, gated, slug, existing? } }`; 404 `MODEL_NOT_FOUND` (unknown _or_ private), 422 `UNSUPPORTED_PIPELINE`, 502 `HF_UNAVAILABLE` |
| `POST /api/models`             | session · token  | add it: body `{ hfId }` → 201 `{ model, created: true }`; an existing repository answers 200 with `created: false`; 429 after 30 adds per user per 24 h                                                                                                                       |
| `GET /api/tokens`              | session          | your publish tokens: `{ tokens: [{ id, name, createdAt, lastUsedAt, revokedAt }] }`                                                                                                                                                                                           |
| `POST /api/tokens`             | session          | create: body `{ name }` → `{ token, secret }` — `secret` is shown **only once**                                                                                                                                                                                               |
| `DELETE /api/tokens/:id`       | owner            | revoke a token (tokens cannot delete results or tokens)                                                                                                                                                                                                                       |
| `GET /api/schedules`           | session          | your automations: `{ schedules: [{ id, label, cron, cronDescription, timezone, reps, share, enabled, baseUrlHost, keyHint, modelId, catalogModelId, nextRunAt, lastRunAt, lastStatus, lastError, runs[≤20] … }] }` — never the key or full URL. `lastError` is the raw line + a one-sentence diagnosis (`describeError(…, 'cloudflare')`, ≤ 300 chars); the card explains it through `src/lib/scheduleError.ts`: headline, what to do, raw text under "Technical details", and a "failing for N runs in a row" count |
| `POST /api/schedules`          | session          | create; body `{ label, protocol, baseUrl, modelId, catalogModelId, apiKey, reps, cron, timezone, share, consent: true }` → 201 `{ schedule }`. `cron` is 5-field UTC, ≤ 48 runs/day. Before sealing the key the Worker preflights the host from Cloudflare's edge (`GET /models`, no key): a Cloudflare 52x/530 or a failed connection → 422 `ENDPOINT_UNREACHABLE` (`baseUrl`); any other status is fine |
| `PATCH /api/schedules/:id`     | owner            | update any of `label · cron · reps · share · enabled` → `{ schedule }`                                                                                                                                                                                                        |
| `POST /api/schedules/:id/run`  | owner            | "Run now" → 202; the run happens in the background, poll `GET /api/schedules`                                                                                                                                                                                                 |
| `DELETE /api/schedules/:id`    | owner            | delete the schedule, its encrypted key and its history                                                                                                                                                                                                                        |
| `GET /api/me/results`          | session          | everything you stored across models — published rows and your private scheduled rows — `{ results: PublicResult[] }` with `mine: true` (the dashboard)                                                                                                                        |
| `GET /api/me/usage`            | session          | your token ledger: `{ usage: [{ providerLabel, baseUrlHost, providerModelId, modelId, runs, outputTokens, promptTokens, estimatedRuns, lastAt }] }`                                                                                                                           |
| `POST /api/me/usage`           | session or token | report runs; body = `{ providerLabel, baseUrlHost, providerModelId, modelId, runs ≥ 1, outputTokens, promptTokens, estimatedRuns }` (integers, body ≤ 4 KB) → 201 with the accumulated row; 404 `NOT_FOUND` for an unknown model                                              |
| `DELETE /api/me/usage`         | session          | clear the ledger → `{ ok, cleared }`                                                                                                                                                                                                                                          |
| `GET /api/auth/login`          | –                | Starts Ada AI OAuth 2.0 + PKCE sign-in (`?returnTo=...`); sets HttpOnly tx cookie; 503 `AUTH_NOT_CONFIGURED` until secrets are set                                                                                                                                            |
| `GET /oauth/callback`          | –                | Ada AI OAuth callback: verifies state/PKCE, fetches `/oauth/userinfo`, revokes the one-time SSO token, sets session JWT cookie, redirects to `returnTo` (or `?auth_error=…`)                                                                                                  |
| `POST /api/auth/sign-out`      | –                | Clears the session cookie (same-origin only)                                                                                                                                                                                                                                  |

Errors are `{ error: { code, message, field? } }` with 400 `VALIDATION` (or `INVALID_JSON`), 401, 403 `FORBIDDEN_ORIGIN`,
404, 409 `SCHEDULE_LIMIT`, 413, 429 `RATE_LIMITED`, 503 `SCHEDULES_UNAVAILABLE` (no `BENCH_ENCRYPTION_KEY`).

## Automated measurements

Three ways to keep numbers fresh; they share the measurement code and land in the same table. The site itself runs
none of them on its own behalf — the first two are a signed-in user's schedule, the third is the user's own CLI run.

### The provider directory — listed providers and their numbers

`REFERENCE_PROVIDERS` in `src/data/catalog.ts` is a **directory**, not a dataset: each entry names a provider, its
website and the quick-fill preset (`src/data/presets.ts`) whose protocol + base URL define its **official endpoint**.
It carries no measurements. Only a built-in model can have directory entries, and production ships none — the table
is empty there; the test suites compile fixtures in (see _Extending the catalog_). On a model page the entry's row shows the newest **public scheduled run** whose stored
`baseUrlHost` and `providerModelId` equal that preset's host and model id (`src/lib/directory.ts`); older ones are
listed in the row's details. Until somebody schedules the provider, the row shows `—` and a **Schedule** button that
opens the usual dialog with the endpoint and model id fixed (only the key is yours) and **Public** preselected.

Why this is as trustworthy as a site-run nightly job: the host is the URL the Worker actually requested (not a
client-claimed label), the samples were produced by the Worker's own measurement code, and `source = scheduled` is set
server-side. What it does _not_ give you: all providers measured at the same minute, or a guarantee anyone has
scheduled a given provider yet.

### Recurring runs from the site — Automations (`/automations`)

For people who do not want to run the CLI themselves: sign in and open **Schedule** — on one of your measured rows or on a
listed provider's row on a model page, or next to a saved endpoint on your dashboard — and pick **when** (hourly · every 6 h · daily · weekly, or a custom 5-field cron in UTC — at most 48 runs a day,
never-matching expressions such as `0 0 30 2 *` are rejected), **how many** repetitions (1–10), and **whether to share**
the results:

- **Private** (default for your own endpoints) — rows are stored with `visibility = private`: only you see them, on
  the model page behind a "Private" badge; they are not in the leaderboard, not counted in the summary, not in
  `/api/models/:id/results` for anyone else.
- **Public** (default for a listed provider) — exactly like a manual publish, under your anonymous tag; each run
  replaces the previous one. For a listed provider it also becomes the number under that provider's name.
- Either way the schedule keeps a history of its last 20 runs (status, TTFT, tok/s, latency, duration) for you.

Consent is explicit: the dialog's checkbox names the host the key will be sent to, and the API refuses to create a
schedule unless `consent` is literally `true`. The key is sealed with AES-256-GCM (`worker/secretbox.ts`, key =
`BENCH_ENCRYPTION_KEY`, set by the first `npm run deploy` and never rotated — rotating it would make every existing
schedule undecryptable), bound to the row id + user id, and deleted with the schedule.

Execution: the Cron Trigger (`*/15 * * * *`) runs every due schedule sequentially within a 12-minute budget,
most-overdue first, 3 minutes per run; anything left over spills into the next tick. Results go through the same
validation as HTTP publishes (aggregates recomputed from samples), attributed to you with the client label
`Cloudflare Workers (scheduled)`. **Run now** executes immediately regardless of the schedule and leaves the planned
slot untouched. Limits: 10 schedules per account. Tunables: `BENCH_SCHEDULER_DISABLED=1` pauses the tick.

Tick the scheduler locally while `wrangler dev` is up:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?format=json&cron=*%2F15+*+*+*+*"
```

### Your dashboard (`/dashboard`)

The account menu's first item: every result your endpoints produced — across models, devices and the scheduler — and
what those runs consumed. Two sources are folded into one row per endpoint × model (the latest run wins):

- this browser's rows (`localStorage`: every run made here, published or not, labelled **This browser**), and
- your account's rows on the server (`GET /api/me/results`: published results and the private rows of your
  automations, labelled **Published** / **Scheduled**) — a browser run whose published copy is on the server is shown
  once; a newer un-published re-run replaces it until you publish.

Endpoints saved in this browser that have no run anywhere yet (saved with _Save without running_) are listed
separately with their **Schedule** button — with no model page in context, the dialog asks which site model to
schedule them for — and a delete action. A saved endpoint can also be removed from its card, which drops its results
here and their published copies.

Below, the **token ledger** (`GET /api/me/usage` merged with this browser's `brc.usage.v1`): runs, output tokens and
prompt tokens per endpoint × model, plus the total. Output tokens are counted from the streamed samples; prompt tokens
are what the provider reported, or an estimate from the task's prompt where it reported none (marked `≈`). The
server counts scheduled runs and CLI publishes itself; runs made in a browser are reported when signed in (and kept
pending, with a sync icon, while offline). Signed out, the page shows this browser's half and a sign-in nudge.

### Your own endpoints on your own schedule — the CLI

For endpoints that are not on the site (your deployment, a provider we do not list, a self-hosted vLLM box nearer
to your machines), run the CLI wherever you like and publish with a token:

1. Sign in → account menu → **Publish tokens** → create a token (`brc_pub_…`, shown once). Keep it in an environment
   variable, e.g. `BENCH_PUBLISH_TOKEN`.
2. Point the CLI at it. API keys are read from environment variables named by `apiKeyEnv` — they never appear in
   the config file or on a command line.

```bash
npx tsx scripts/benchmark.ts --config bench.config.json --reps 3            # print only
npx tsx scripts/benchmark.ts --config bench.config.json --publish --token-env BENCH_PUBLISH_TOKEN
npx tsx scripts/benchmark.ts --endpoint https://api.z.ai/api/paas/v4 --model glm-5.3-flash --label Z.ai --catalog-model zai-org--glm-5.3-flash --api-key-env ZAI_API_KEY   # a provider that spells the model its own way → name the page
npx tsx scripts/benchmark.ts --endpoint https://openrouter.ai/api/v1 --model Qwen/Qwen3-32B --label OpenRouter --api-key-env OPENROUTER_API_KEY --publish
npx tsx scripts/benchmark.ts --config bench.config.json --rpm 14       # paced: ≤ 14 requests/min (gateways with a per-minute limit)
```

`--rpm N` keeps a run to at most N requests a minute, across endpoints — for a provider with a per-minute limit
(CSCS Inference's gateway, for one, answers the 16th request with 429). A 429 is retried on its own either way, after the
provider's `Retry-After` (or the delay its message names), up to 3 times; the retried request is the measured one.

A daily cron job is the way to keep a provider's rows current (the site's own schedules are per endpoint, ten per
user): `scripts/daily-bench.sh` replays `bench.config.json` with the secrets in `bench.secrets.env`, logs to `logs/`,
locks against overlap and retries once — `--check` verifies the environment, `--now` runs immediately. The crontab
entry sets `CRON_TZ` so "03:30" is local time on a machine whose clock runs in UTC.

`examples/bench.config.json` is a config-file template. Each endpoint's `catalogModelId` is the model page a
published row lands on — the model's id on the site, `org--name` for a model added from Hugging Face
(`qwen--qwen3-32b`); it can be left out when `modelId` is itself a model on the site or a Hub repository id (the last
line above publishes to `/models/qwen--qwen3-32b/providers`, the CLI creates that page on the way when
the model is a public Hugging Face repository — with the publish token; the site verifies the repository, as **Bench a
model** does — and skips an endpoint whose page is refused). When publishing, the CLI
reads the site's model list first and refuses ids that are not on it. Endpoints whose key variable is unset are
skipped (a nightly job does not fail because one secret is missing); any other failure exits 1 and the JSON output
lists every endpoint. Results are labelled with the client (e.g. `CLI · Linux x64 · node 22`) so the table shows where
a number came from. Re-running replaces your earlier result for the same endpoint identity — it never piles up.

## Testing

```bash
npm test
```

Self-contained — no Cloudflare or Ada AI account needed. It builds the app, starts the mock OAuth server and an isolated
`wrangler dev` (scratch config in `.wrangler/test/`, its own `.dev.vars`, its own D1 state), then runs:

| Suite                        | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts/test/bundle.mjs`    | Build guard: verifies no Neon Auth / Better Auth / `jose` code is in `dist/assets/*.js` and total first-load JS stays within budget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `scripts/test/unit.mjs`      | Unit checks, no network: the provider directory ↔ stored rows (`src/lib/directory.ts`); OAuth error messages, `adaLoginUrl` and pending auth action storage (`src/lib/auth.ts`); endpoint reuse; the dashboard's merge and the token ledger                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `scripts/test/api.mjs`       | HTTP checks: Ada AI OAuth 2.0 + PKCE login redirect, state/code/token/userinfo error paths, first-party cookies, token revocation, legacy routes return 404, sign-out, same-origin guard, validation, recomputed aggregates, `source` is server-set, replacement, rate limits, owner-only deletes, publish tokens, the dashboard (`/api/me/results`) and the token ledger (`/api/me/usage`)                                                                                                                                                                                                                                                                                                                                                                 |
| `scripts/test/cli.mjs`       | `scripts/benchmark.ts` end-to-end against a fake SSE provider — flags, config validation, key handling, publishing with a token, bad URLs/ports, JSON output, CLI publishes land in the token ledger                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `scripts/test/schedules.mjs` | Cron library and `secretbox` without network; the schedules API; the real scheduler tick through `/cdn-cgi/local/scheduled`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `scripts/test/ui.mjs`        | Browser checks: Ada AI OAuth sign-in modal (no email/password or OTP fields), consent Deny/Authorize flow, cross-redirect resume for publish / bench / schedule, visibility to anonymous visitors, unpublish/delete, privacy, listed-provider rows, lazy publish-tokens dialog, lazy automations page, console errors                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `scripts/test/ui-run.mjs`    | 28 browser checks: a real run against an intercepted fake provider (warm-up + 2 tasks), success card, publish, auto-publish, replacement on re-run, the token ledger (browser row → reported → server row), the dashboard (stat tiles, endpoint card with the published row, token table, nothing pending), signed out (this browser's rows + the sign-in nudge), reload persistence                                                                                                                                                                                                                                                                                                                                                                         |

The browser suites need Playwright once: `npx playwright install chromium` (the package is a devDependency).
Individual suites can be run against a running `wrangler dev` + mock: `npm run test:api`, `npm run test:ui`;
the bundle guard only needs a build: `npm run test:bundle`.

## Extending the catalog

The catalog has two halves, and every page reads both (`src/hooks/useCatalog.tsx`):

**1. Visitors add models on the site — any public Hugging Face repository.** **Bench a model** (the index page's
button, the account menu, or a not-found page's — signed in) takes a repository id in its model field
(`Qwen/Qwen3-32B`), and the repository is added when an endpoint is saved for it; the Worker — never the browser — verifies it against the Hub
(`worker/models.ts`): it must exist, be public, and answer text prompts (`text-generation`, `text2text-generation`,
`image-text-to-text`, `any-to-any`; image, audio and embedding models get 422 `UNSUPPORTED_PIPELINE`). Name, creator,
tags (pipeline, conversational, licence), downloads and the context window (from the repository's `config.json` when
it is public; `—` otherwise) are read from the Hub, and the row goes into the D1 `models` table — once per repository,
for everyone, never edited, never deleted (results and schedules point at it). Its slug is the repository id
lowercased with `/` → `--`: `Qwen/Qwen3-32B` → `qwen--qwen3-32b`, page `/models/qwen--qwen3-32b/providers` (typing
`/models/Qwen/Qwen3-32B/providers` works too, and a 404 page for such a slug offers to bench exactly that repository).
The **Provider model id** field is prefilled with the Hub id and follows the preset (OpenRouter and Groq lowercase
it; "Hugging Face Inference" — `router.huggingface.co/v1` — is a preset of its own), so any provider serving the
model can be benchmarked under whatever name it uses. Such models have no provider-directory row; they get
published rows, your rows and schedules like any other. Limits: signed in, or a publish token (the CLI, before publishing), 30 adds per user per 24 h; lookups are
cached per Worker isolate for an hour. `HF_API_BASE_URL` overrides the Hub (tests use the mock).

**2. Built-in models — `src/data/catalog.ts`**, which is also where the **provider directory** lives. Production ships
**none**: every model on the site today was added by a visitor (1). The mechanism stays for a model the site should
ship with — a card and a page before anyone adds it, and the only way to get a provider directory:

```ts
export const MODELS: Model[] = [
  { id: 'org--name', name: '…', creator: '…', providerModelId: '…', contextWindow: 200_000, maxOutputTokens: 128_000,
    tags: [...], origin: 'catalog', description: '...' },
  // add a model → it immediately gets a card and /models/<id>/providers, and becomes publishable
]

export const REFERENCE_PROVIDERS: ReferenceProvider[] = [
  { id: 'ref-…', modelId: 'org--name', name: 'Provider', url: 'https://…', presetId: '…',
    priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
]
```

`REFERENCE_PROVIDERS` is the **provider directory** (see _Automated measurements_): one line per provider serving the
model, pointing at the quick-fill preset in **`src/data/presets.ts`** whose base URL is that provider's official
endpoint — add the preset first if the endpoint is new. No numbers: the row shows the latest public scheduled run
against that endpoint, and `—` until there is one. `providerModelId` only when the provider names the model differently
from `providerModelId` above; `priceInPerM` / `priceOutPerM` only once verified (any non-null price turns the Price
column on; `null` throughout hides it).

**Test fixtures.** The suites need a model with a directory to exercise a comparison page, so they build with three of
them compiled in: `src/data/catalog.fixtures.ts`, included only when the bundler is told `__BENCH_FIXTURES__` is `true`
(Vite `define` from `BENCH_FIXTURES=1`, wrangler `--define` — both set by `scripts/test/run.mjs`; `wrangler.json` says
`false` for every other build, and `scripts/deploy.mjs` refuses a bundle that carries them). `scripts/test/unit.mjs` runs
without a bundler and sets `globalThis.__BENCH_FIXTURES__` itself. `npm run dev` is production-like: no models until
you add one.

## Project layout

```
src/
  App.tsx                     shell: route → page, localStorage state, <AuthProvider> + <CatalogProvider>, the bench dialog
  types.ts                    Model, Endpoint, BenchmarkResult, Sample, PublishPayload, CommunityResult, TableRow, HfModelLookup, …
  data/catalog.ts             MODELS + REFERENCE_PROVIDERS (built-in half of the catalog — empty in production)       data/presets.ts  quick-fill presets (+ presetModelId)
  data/catalog.fixtures.ts    test-only fixtures: three models + their provider directory, compiled in only for the suites (`__BENCH_FIXTURES__`)
  lib/
    benchmark.ts              runBenchmark(): warm-up → reps×TTFT → reps×speed; median aggregation
    protocols/                openai.ts · anthropic.ts · gemini.ts · index.ts (adapter registry)
    api.ts                    typed client for /api/*, error → human message
    directory.ts              provider directory ↔ stored rows: which scheduled runs a listed provider's row shows (dependency-free)
    hf.ts                      Hugging Face ↔ site models: repo-id validation, org/name → org--name slug, Hub API JSON → model fields (dependency-free)
    schedule.ts               cron without a library: parse (5 fields, ranges/steps/lists), next run, site limits, presets,
                              describe-in-local-time — shared by the Worker, the browser chunk and the tests
    payload.ts                toPublishPayload() — the one publish shape, shared by browser and CLI (dependency-free)
    auth.ts                   session user shape, Ada AI login URL builder, OAuth error messages, pending auth action storage
    modelPicker.ts            "Bench a model" model combobox: typed text → the one model (slug / Hub id / name), or ranked suggestions
    endpoints.ts              a saved endpoint is a connection reused across models: providerModelIdFor (remembered per model, else the model's default),
                              withModelId (remember what a run sent), endpointFor (the record as run for a model)
    usage.ts                  the token ledger: recordUsage (tokens from the samples), syncUsage (report pending rows to /api/me/usage),
                              mergeUsage (server rows + this browser's unsent reports), totalsOf
    dashboard.ts              mergeResults (browser + server results → one row per endpoint × model), groupByEndpoint
    theme.ts                   the color theme: the stored choice ("system" | "light" | "dark") → the theme applied (dependency-free)
    sse.ts · http.ts · stats.ts · format.ts · routing.ts · storage.ts
  hooks/
    useAuth.ts                session context: user (from GET /api/me), pending, modal state, openSignIn/closeModal/signOut
    useCatalog.ts             catalog context: built-in + Hugging Face models, status, get/lookup/add
    useBenchDialog.ts         context for the account menu's "Bench a model" (the dialog lives in App's shell)
    useCommunityResults.ts    published rows per model: load / publish / remove
    useBenchmark.ts           run/cancel/reset + live progress + streaming ticker
    useLocalUsage.ts         this browser's token ledger as an external store (brc.usage.v1); reports pending rows once signed in
    useScheduleWhen.ts        state + derived cron of the schedule "When" picker (reference time captured once per dialog opening)
    useTheme.ts                the theme as external state: the stored choice, the device's preference under "system", applied to <html>
  components/
    ModelPage.tsx             header + provider table + the run's card (started from the "Bench a model" dialog) + methodology; publish + schedule orchestration
    ProviderTable.tsx         sortable table (directory / measured / community rows), expandable per-sample details
    EndpointForm.tsx          the endpoint fields (preset, protocol, URL, provider model id, key, reps) of the "Bench a model" dialog; with saved
    ScheduleFields.tsx        the pieces every schedule is made of, shared by the two dialogs that create one: the "When" picker (frequency, day/time in the browser's zone, custom cron), the consent to store the key, the explained error
    RankingsSection.tsx        the index's rankings: ranked bars per (model, provider) for one metric at a time + a speed-vs-first-token scatter; provider chips filter, "My runs" overlays this browser's unpublished runs (series colours: --color-series-* in index.css)
                              endpoints around, an "Endpoint" dropdown offers them for reuse (details read-only, only the model id to fill)
    BenchDialog.tsx           lazy chunk "Bench a model" (account menu, index page, a not-found page, or a model page's button — signed-in only): model combobox (site search; Hub id → lookup → page on save) + endpoint dropdown/form, Save & run
    BenchmarkProgress.tsx     live progress / error / success cards + publish box
    AutomationsPage.tsx        /automations (lazy chunk): the "Schedule recurring runs" dialog + Your automations list
    DashboardPage.tsx          /dashboard (lazy chunk): stat strip, results grouped per endpoint (browser + server rows), saved endpoints without runs, the token table + reset
    CatalogProvider.tsx       <CatalogProvider>: fetches GET /api/models once; add() updates it
    AuthProvider.tsx · AuthModal.tsx · AuthMenu.tsx (account menu: Your dashboard, Bench a model, Your automations, Publish tokens, Sign out) · TokensDialog.tsx (lazy chunk: publish tokens) · IndexPage.tsx · ModelHeader.tsx · Methodology.tsx · Nav.tsx · Footer.tsx
    ThemeMenu.tsx              the nav's color-theme control: System · Light · Dark
worker/
  index.ts                    Hono app: auth proxy mount, results + tokens + schedules routes, SPA fallback, same-origin guard; `scheduled` → scheduler
  schedules.ts                Automations: validation, encrypted storage, D1 queries, the 15-minute tick (most-overdue first, budgeted), run-now
  secretbox.ts                AES-256-GCM at rest for scheduled endpoints' keys (WebCrypto; key from BENCH_ENCRYPTION_KEY)
  auth.ts                     Ada AI OAuth 2.0 + PKCE handler, HS256 JWT session/tx cookies, getSession, requireUser/requirePublisher
  models.ts                   the Hugging Face registry: Hub lookup + config.json context window (cached), D1 rows, isKnownModel for both halves
  results.ts                  validation, aggregation, D1 queries (storeResult with replacement, rate-limit counters)
  usage.ts                    the token ledger: parseUsageBody (validation), addUsage (accumulate per user × endpoint × model, 200 rows max), listUsage, clearUsage, tokensOf
  tokens.ts                   publish tokens (brc_pub_…): SHA-256 at rest, create/list/revoke, bearer parsing
  env.ts                      bindings (D1, assets, secrets)
migrations/                   D1 schema (results, publish_events, publish_tokens, schedules, schedule_runs, models, usage)
scripts/
  benchmark.ts                the CLI (Node): same runBenchmark(), config/flags, Hub-id → slug mapping, publish with a token
  deploy.mjs                  idempotent deploy (see above)
  mock-ada-oauth.mjs          Ada AI OAuth 2.0 + PKCE mock for local dev and tests; also mocks the Hub API under /hf
  test/                       run.mjs (orchestrator) · bundle.mjs · unit.mjs · api.mjs · cli.mjs · schedules.mjs · ui.mjs · ui-run.mjs · fake-provider.mjs
examples/bench.config.json    config-file template for the CLI
wrangler.json                 Worker config: assets + D1 binding + custom domain + one cron trigger (the scheduler)
```

### Adding a protocol

Implement `ProtocolAdapter` in `src/lib/protocols/` (`run(cfg, req)` → call `req.onToken(delta)` for each streamed
delta and return `{ outputTokens, promptTokens }`), register it in `ADAPTERS`, and add the `Protocol` union member
in `types.ts` **and** the server-side list in `worker/results.ts`. The form, UI and harness pick it up automatically.

## CORS notes for self-hosted endpoints

Browsers only let `fetch` call hosts that allow cross-origin requests. Public APIs do. For local servers:

- **vLLM** — `vllm serve … --allowed-origins "http://localhost:5173 https://bench.research.computer" --allowed-headers "*"`
- **Ollama** — `OLLAMA_ORIGINS=* ollama serve` (or your site's origin)
- **llama.cpp** — `llama-server … --cors-origin "http://localhost:5173"`

If you see _"The browser could not reach this endpoint (network or CORS)"_, that is the cause.
