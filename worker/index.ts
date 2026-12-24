/**
 * bench.research.computer — Cloudflare Worker.
 *
 *   /api/auth/login                 → starts Ada AI OAuth 2.0 + PKCE sign-in
 *   /oauth/callback                 → handles Ada AI OAuth callback, sets first-party session cookie
 *   /api/auth/sign-out              → clears the session cookie
 *   /api/me                         → current user
 *   /api/models                     → GET the models visitors added from Hugging Face (public) · POST add (signed in)
 *   /api/models/lookup              → POST (signed in): verify a Hub repository and preview it before adding
 *   /api/models/:modelId/results    → GET public list · POST publish (session or `Bearer brc_pub_…` publish token)
 *   /api/models                      → POST add a public Hub repository (session, or the same publish token)
 *   /api/results/:id                → DELETE, owner only (session only — tokens cannot delete)
 *   /api/tokens                     → GET list · POST create · DELETE revoke (signed in) — publish tokens for the CLI
 *   /api/results/summary            → per-model counts for the index page
 *   /api/schedules[/:id[/run]]      → GET list · POST create · PATCH update · DELETE · POST run-now (signed in) — automations
 *   /api/me/results                 → GET everything the user has stored, public and private, across models (the dashboard)
 *   /api/me/usage                   → GET ledger · POST report a run (session or publish token) · DELETE clear (signed in) — token usage
 *   scheduled (Cron Trigger)        → every 15 minutes: due user schedules (worker/schedules.ts) — also what keeps the
 *                                      provider directory's rows fresh; the site holds no provider keys of its own
 *   everything else                 → the built SPA from dist/ (SPA fallback)
 */
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { toHfLookup } from '../src/lib/hf'
import {
  AUTH_BASE_PATH,
  OAUTH_CALLBACK_PATH,
  AuthUnavailableError,
  type AppEnv,
  type AuthUser,
  authConfigured,
  getSession,
  handleAdaCallback,
  handleAdaLogin,
  handleSignOut,
  requirePublisher,
  requireUser,
} from './auth'
import { ModelError, addModel, getModelRecord, isKnownModel, listModels, lookupOnHub, toModel } from './models'
import { MODELS } from '../src/data/catalog'
import { TokenError, createToken, listTokens, revokeToken } from './tokens'
import {
  MAX_BODY_BYTES,
  RATE_LIMITS,
  countAll,
  countPublishesSince,
  deleteResult,
  isReservedClientLabel,
  listHistory,
  listResults,
  listResultsOfUser,
  parsePublishBody,
  storeResult,
  summaryByModel,
  type NewResult,
  type PublicResult,
  type ResultRecord,
  ValidationError,
  listPublicResults,
} from './results'
import {
  ScheduleError,
  createSchedule,
  deleteSchedule,
  getSchedule,
  listSchedules,
  runDueSchedules,
  runScheduleNow,
  schedulerConfigured,
  summarizeTick,
  updateSchedule,
} from './schedules'
import { ENCRYPTION_KEY_VAR, SecretNotConfiguredError } from './secretbox'
import { addUsage, clearUsage, listUsage, parseUsageBody, tokensOf } from './usage'

class ApiError extends Error {
  readonly status: ContentfulStatusCode
  readonly code: string
  readonly field?: string

  constructor(status: ContentfulStatusCode, code: string, message: string, field?: string) {
    super(message)
    this.status = status
    this.code = code
    this.field = field
  }
}

/** ISO country of the Cloudflare colo that served the request, when known. */
function countryOf(request: Request): string | null {
  const country = (request as unknown as { cf?: { country?: unknown } }).cf?.country
  return typeof country === 'string' && country.length === 2 ? country : null
}

const app = new Hono<AppEnv>()

/** Cookie-bearing responses must never be cached. */
app.use('/api/*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})
app.use('/oauth/*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

/** Defense in depth on top of SameSite=Lax cookies: mutations must be same-origin. */
const sameOriginOnly = createMiddleware<AppEnv>(async (c, next) => {
  const origin = c.req.header('origin')
  if (origin && origin !== new URL(c.req.url).origin) {
    return c.json({ error: { code: 'FORBIDDEN', message: 'Cross-origin request rejected.' } }, 403)
  }
  await next()
})
app.post(`${AUTH_BASE_PATH}/*`, sameOriginOnly)
app.post('/api/models', sameOriginOnly)
app.post('/api/models/lookup', sameOriginOnly)
app.post('/api/models/:modelId/results', sameOriginOnly)
app.delete('/api/results/:id', sameOriginOnly)
app.post('/api/tokens', sameOriginOnly)
app.delete('/api/tokens/:id', sameOriginOnly)
app.post('/api/schedules', sameOriginOnly)
app.patch('/api/schedules/:id', sameOriginOnly)
app.delete('/api/schedules/:id', sameOriginOnly)
app.post('/api/schedules/:id/run', sameOriginOnly)
app.post('/api/me/usage', sameOriginOnly)
app.delete('/api/me/usage', sameOriginOnly)

// --- Ada AI OAuth -----------------------------------------------------------

app.get(`${AUTH_BASE_PATH}/login`, (c) => handleAdaLogin(c))
app.post(`${AUTH_BASE_PATH}/sign-out`, (c) => handleSignOut(c))
app.get(OAUTH_CALLBACK_PATH, (c) => handleAdaCallback(c))

// --- Session ----------------------------------------------------------------

function publicUser(user: AuthUser) {
  return { id: user.id, email: user.email, name: user.name, image: user.image ?? null }
}

app.get('/api/me', async (c) => {
  const session = await getSession(c)
  return c.json({ user: session?.user ? publicUser(session.user) : null })
})

// --- Models (the registry: everything added from Hugging Face; worker/models.ts) ----

/** Small JSON bodies (lookup / add); anything bigger is not ours. */
const MAX_MODEL_BODY_BYTES = 4 * 1024

async function hfIdBody(c: Context<AppEnv>): Promise<string> {
  const length = Number(c.req.header('content-length') ?? '0')
  if (length > MAX_MODEL_BODY_BYTES) throw new ModelError(400, 'PAYLOAD_TOO_LARGE', 'Body too large.')
  const text = await c.req.text()
  if (text.length > MAX_MODEL_BODY_BYTES) throw new ModelError(400, 'PAYLOAD_TOO_LARGE', 'Body too large.')
  let body: { hfId?: unknown } = {}
  try {
    body = JSON.parse(text) as { hfId?: unknown }
  } catch {
    throw new ModelError(400, 'INVALID_JSON', 'Body is not valid JSON.')
  }
  if (typeof body.hfId !== 'string')
    throw new ModelError(400, 'VALIDATION', '"hfId" must be a Hugging Face repository id, e.g. "Qwen/Qwen3-32B".', 'hfId')
  return body.hfId
}

app.get('/api/models', async (c) => {
  // Every model on the site: the built-in ones first (none in production today — see src/data/catalog.ts), then the
  // ones visitors added from the Hub. The CLI reads this list to know where a result may be published.
  const added = (await listModels(c.env.DB)).map(toModel).filter((m) => !MODELS.some((b) => b.id === m.id))
  return c.json({ models: [...MODELS, ...added] })
})

/** Preview of a Hub repository — name, creator, context window, pipeline — before the visitor adds it. Signed-in only. */
app.post('/api/models/lookup', requireUser, async (c) => {
  const hfId = await hfIdBody(c)
  const { fields, contextWindow } = await lookupOnHub(c.env, hfId)
  const existing = await getModelRecord(c.env.DB, toHfLookup(fields, contextWindow).slug)
  return c.json({ lookup: toHfLookup(fields, contextWindow, existing ? toModel(existing) : undefined) })
})

/** Adds a Hub repository to the site. Idempotent: an existing model is returned with `created: false`. */
/** A session, or a publish token — the CLI gives a model its page on the way to publishing a result for it. */
app.post('/api/models', requirePublisher, async (c) => {
  const hfId = await hfIdBody(c)
  const { record, created } = await addModel(c.env.DB, c.env, hfId, c.get('user').id)
  return c.json({ model: toModel(record), created }, created ? 201 : 200)
})

// --- Results ----------------------------------------------------------------

function toPublic(r: ResultRecord, mine: boolean): PublicResult {
  const { userId: _userId, ...rest } = r
  return { ...rest, mine }
}

app.get('/api/models/:modelId/results', async (c) => {
  const modelId = c.req.param('modelId')
  if (!(await isKnownModel(c.env.DB, modelId))) return c.json({ error: { code: 'NOT_FOUND', message: `Unknown model "${modelId}"` } }, 404)

  // The public listing must stay available even if the auth service is having a bad day.
  let me: AuthUser | null = null
  try {
    me = (await getSession(c))?.user ?? null
  } catch (err) {
    if (!(err instanceof AuthUnavailableError)) throw err
  }
  const rows = await listResults(c.env.DB, modelId, me?.id)
  return c.json({ results: rows.map((r) => toPublic(r, r.userId === me?.id)) })
})

app.post('/api/models/:modelId/results', requirePublisher, async (c) => {
  const user = c.get('user')
  const modelId = c.req.param('modelId')
  if (!(await isKnownModel(c.env.DB, modelId))) return c.json({ error: { code: 'NOT_FOUND', message: `Unknown model "${modelId}"` } }, 404)

  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Result payload is too large.')
  const raw = await c.req.text()
  if (raw.length > MAX_BODY_BYTES) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Result payload is too large.')

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Body must be valid JSON.')
  }
  let parsed: NewResult
  try {
    parsed = parsePublishBody(body)
  } catch (err) {
    if (err instanceof ValidationError) throw new ApiError(400, 'VALIDATION', err.message, err.field)
    throw err
  }
  if (parsed.modelId !== modelId) throw new ApiError(400, 'VALIDATION', 'modelId in the path and body differ.', 'modelId')
  // Rows executed by the server (the scheduler) carry its client label and source='scheduled'; a visitor cannot mint either.
  if (isReservedClientLabel(parsed.client))
    throw new ApiError(400, 'VALIDATION', 'This client label is reserved for runs executed by the server.', 'client')

  const now = Date.now()
  const hourCount = await countPublishesSince(c.env.DB, user.id, now - 3_600_000)
  if (hourCount >= RATE_LIMITS.perHour) {
    c.header('Retry-After', String(Math.ceil((now % 3_600_000) / 1000)))
    throw new ApiError(429, 'RATE_LIMITED', `You have published ${hourCount} results in the last hour. Please wait a bit.`)
  }
  const dayCount = await countPublishesSince(c.env.DB, user.id, now - 86_400_000)
  if (dayCount >= RATE_LIMITS.perDay) throw new ApiError(429, 'RATE_LIMITED', 'Daily publish limit reached. Please come back tomorrow.')

  try {
    const { record, replaced } = await storeResult(c.env.DB, c.env.AUTH_SESSION_SECRET, user.id, parsed, {
      region: countryOf(c.req.raw),
      createdAt: now,
    })
    // A CLI/GitHub Action publish is the only trace of that run the server ever sees, so it counts towards the
    // token ledger here. Browser runs are reported by the site when they finish (POST /api/me/usage), scheduled
    // runs by the scheduler — a browser publish must not count twice.
    if (c.get('via') === 'token') {
      try {
        const t = tokensOf(record.samples)
        await addUsage(c.env.DB, user.id, {
          providerLabel: record.providerLabel,
          baseUrlHost: record.baseUrlHost,
          providerModelId: record.providerModelId,
          modelId: record.modelId,
          runs: 1,
          outputTokens: t.outputTokens,
          promptTokens: t.promptTokens,
          estimatedRuns: t.estimated ? 1 : 0,
        })
      } catch {
        /* the ledger is best-effort: never fail a publish over it */
      }
    }
    return c.json({ result: toPublic(record, true), replaced }, 201)
  } catch (err) {
    if (err instanceof ValidationError) throw new ApiError(400, 'VALIDATION', err.message, err.field)
    throw err
  }
})

app.delete('/api/results/:id', requireUser, async (c) => {
  const removed = await deleteResult(c.env.DB, c.req.param('id'), c.get('user').id)
  if (!removed) return c.json({ error: { code: 'NOT_FOUND', message: 'No such result (or it is not yours).' } }, 404)
  return c.json({ ok: true })
})

// --- Publish tokens (CLI) -----------------------------------------------------

app.get('/api/tokens', requireUser, async (c) => {
  return c.json({ tokens: await listTokens(c.env.DB, c.get('user').id) })
})

app.post('/api/tokens', requireUser, async (c) => {
  let body: { name?: unknown } = {}
  try {
    body = (await c.req.json()) as { name?: unknown }
  } catch {
    /* validated below */
  }
  try {
    const { view, secret } = await createToken(c.env.DB, c.get('user'), body.name)
    return c.json({ token: view, secret }, 201)
  } catch (err) {
    if (err instanceof TokenError) throw new ApiError(400, err.code, err.message, 'name')
    throw err
  }
})

app.delete('/api/tokens/:id', requireUser, async (c) => {
  const removed = await revokeToken(c.env.DB, c.get('user').id, c.req.param('id'))
  if (!removed) return c.json({ error: { code: 'NOT_FOUND', message: 'No such token (or it is already revoked).' } }, 404)
  return c.json({ ok: true })
})

// --- Schedules / automations (worker/schedules.ts) ----------------------------

/** Schedule bodies are tiny; anything bigger is not ours. */
const MAX_SCHEDULE_BODY_BYTES = 16 * 1024

async function scheduleBody(c: Context<AppEnv>): Promise<unknown> {
  const length = Number(c.req.header('content-length') ?? '0')
  if (length > MAX_SCHEDULE_BODY_BYTES) throw new ScheduleError(413, 'PAYLOAD_TOO_LARGE', 'Body too large.')
  const text = await c.req.text()
  if (text.length > MAX_SCHEDULE_BODY_BYTES) throw new ScheduleError(413, 'PAYLOAD_TOO_LARGE', 'Body too large.')
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new ScheduleError(400, 'INVALID_JSON', 'Body is not valid JSON.')
  }
}

app.get('/api/schedules', requireUser, async (c) => {
  return c.json({ schedules: await listSchedules(c.env.DB, c.get('user').id), configured: schedulerConfigured(c.env) })
})

app.post('/api/schedules', requireUser, async (c) => {
  const schedule = await createSchedule(c.env, c.get('user').id, await scheduleBody(c))
  return c.json({ schedule }, 201)
})

app.patch('/api/schedules/:id', requireUser, async (c) => {
  const schedule = await updateSchedule(c.env, c.get('user').id, c.req.param('id'), await scheduleBody(c))
  return c.json({ schedule })
})

app.delete('/api/schedules/:id', requireUser, async (c) => {
  const removed = await deleteSchedule(c.env.DB, c.get('user').id, c.req.param('id'))
  if (!removed) return c.json({ error: { code: 'NOT_FOUND', message: 'No such schedule (or it is not yours).' } }, 404)
  return c.json({ ok: true })
})

/** Starts a run in the background (the benchmark takes ~30 s); the client polls GET /api/schedules. */
app.post('/api/schedules/:id/run', requireUser, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  const rec = await getSchedule(c.env.DB, user.id, id)
  if (!rec) return c.json({ error: { code: 'NOT_FOUND', message: 'No such schedule (or it is not yours).' } }, 404)
  if (!schedulerConfigured(c.env))
    return c.json({ error: { code: 'SCHEDULES_UNAVAILABLE', message: `${ENCRYPTION_KEY_VAR} is not set on this Worker.` } }, 503)
  c.executionCtx.waitUntil(
    runScheduleNow(c.env, user.id, id).catch((err: unknown) =>
      console.error('[scheduler] run-now failed:', err instanceof Error ? err.message : err),
    ),
  )
  return c.json({ ok: true, started: true }, 202)
})

app.get('/api/results/summary', async (c) => {
  return c.json({ models: await summaryByModel(c.env.DB) })
})

/** Every published (public) run across all models — the rankings on the index. `mine` marks the viewer's own rows. */
app.get('/api/results', async (c) => {
  let me: AuthUser | null = null
  try {
    me = (await getSession(c))?.user ?? null
  } catch (err) {
    if (!(err instanceof AuthUnavailableError)) throw err
  }
  const rows = await listPublicResults(c.env.DB)
  return c.json({ results: rows.map((r) => toPublic(r, r.userId === me?.id)) })
})

// --- Your dashboard: results across models + the token ledger (worker/usage.ts) ---

/** The history behind one result: every run of that endpoint's series the viewer may see, oldest first. */
app.get('/api/results/:id/history', async (c) => {
  let me: AuthUser | null = null
  try {
    me = (await getSession(c))?.user ?? null
  } catch (err) {
    if (!(err instanceof AuthUnavailableError)) throw err
  }
  const rows = await listHistory(c.env.DB, c.req.param('id'), me?.id)
  if (!rows) return c.json({ error: { code: 'NOT_FOUND', message: 'No such result.' } }, 404)
  return c.json({ results: rows.map((r) => toPublic(r, r.userId === me?.id)) })
})

/** Everything the user has stored — published rows and the private rows of their schedules — across all models. */
app.get('/api/me/results', requireUser, async (c) => {
  const rows = await listResultsOfUser(c.env.DB, c.get('user').id)
  return c.json({ results: rows.map((r) => toPublic(r, true)) })
})

app.get('/api/me/usage', requireUser, async (c) => {
  return c.json({ usage: await listUsage(c.env.DB, c.get('user').id) })
})

/** A browser reports a finished run (session); the CLI is counted by the publish route instead. Bearer tokens are accepted for symmetry. */
app.post('/api/me/usage', requirePublisher, async (c) => {
  const raw = await c.req.text()
  if (raw.length > 4096) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Usage report is too large.')
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Body must be valid JSON.')
  }
  let report: ReturnType<typeof parseUsageBody>
  try {
    report = parseUsageBody(body)
  } catch (err) {
    if (err instanceof ValidationError) throw new ApiError(400, 'VALIDATION', err.message, err.field)
    throw err
  }
  if (!(await isKnownModel(c.env.DB, report.modelId))) {
    const message = `Unknown model "${report.modelId}"`
    return c.json({ error: { code: 'NOT_FOUND', message } }, 404)
  }
  try {
    return c.json({ usage: await addUsage(c.env.DB, c.get('user').id, report) }, 201)
  } catch (err) {
    if (err instanceof ValidationError) throw new ApiError(400, 'VALIDATION', err.message, err.field)
    throw err
  }
})

/** Empties the ledger (results are untouched). */
app.delete('/api/me/usage', requireUser, async (c) => {
  return c.json({ ok: true, cleared: await clearUsage(c.env.DB, c.get('user').id) })
})

app.get('/api/health', async (c) => {
  let results: number | null = null
  let dbError: string | null = null
  try {
    results = await countAll(c.env.DB)
  } catch (err) {
    // Most often: local D1 has no schema yet (`npm run db:migrate:local`).
    dbError = err instanceof Error ? err.message : String(err)
  }
  return c.json({
    ok: dbError === null,
    results,
    authConfigured: authConfigured(c.env),
    // Whether user schedules can store keys (BENCH_ENCRYPTION_KEY present); the UI hides the feature otherwise.
    schedulesConfigured: schedulerConfigured(c.env),
    region: countryOf(c.req.raw),
    ...(dbError ? { dbError, hint: 'D1 schema missing? run: npm run db:migrate:local' } : {}),
  })
})

// --- Everything else: the SPA -----------------------------------------------

app.all('*', async (c) => {
  if (c.req.path.startsWith('/api/')) {
    return Response.json({ error: { code: 'NOT_FOUND', message: 'Unknown API endpoint.' } }, { status: 404 })
  }
  if (c.req.path.startsWith('/oauth/')) {
    return Response.json({ error: { code: 'NOT_FOUND', message: 'Unknown OAuth endpoint.' } }, { status: 404 })
  }
  const response = await c.env.ASSETS.fetch(c.req.raw)
  // Static assets are served by the binding before this Worker runs, except for paths
  // listed under run_worker_first. For a missing hashed asset the binding's SPA fallback
  // would answer with index.html; a 404 is the honest answer.
  if (c.req.path.startsWith('/assets/') && (response.headers.get('content-type') ?? '').includes('text/html')) {
    return new Response('Not found', { status: 404 })
  }
  return response
})

app.onError((err, c) => {
  const isApi = c.req.path.startsWith('/api/')
  if (err instanceof ModelError) {
    return c.json({ error: { code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) } }, err.status)
  }
  if (err instanceof ScheduleError || err instanceof SecretNotConfiguredError) {
    const e = err as ScheduleError
    const status = (err instanceof ScheduleError ? e.status : 503) as ContentfulStatusCode
    const code = err instanceof ScheduleError ? e.code : 'SCHEDULES_UNAVAILABLE'
    return c.json({ error: { code, message: err.message, ...('field' in err && err.field ? { field: err.field } : {}) } }, status)
  }
  if (err instanceof ApiError) {
    return c.json({ error: { code: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) } }, err.status)
  }
  if (err instanceof AuthUnavailableError) {
    return c.json(
      { error: { code: 'AUTH_UNAVAILABLE', message: 'The sign-in service is unreachable. Please try again in a moment.' } },
      502,
    )
  }
  console.error('unhandled', err)
  return isApi
    ? c.json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } }, 500)
    : new Response('Internal Server Error', { status: 500 })
})

export default {
  fetch: (request: Request, env: AppEnv['Bindings'], ctx: ExecutionContext) => app.fetch(request, env, ctx),
  /**
   * The Cron Trigger (wrangler.json → triggers.crons, every 15 minutes) drives the scheduler tick for user
   * automations (worker/schedules.ts). The returned text is the report (visible via `wrangler tail`).
   */
  scheduled: async (_event: ScheduledController, env: AppEnv['Bindings'], _ctx: ExecutionContext): Promise<string> =>
    summarizeTick(await runDueSchedules(env)),
}
