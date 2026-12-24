/**
 * User schedules ("automations"): run a benchmark for a user's own endpoint on a cron, from Cloudflare's
 * edge, and store the result publicly (leaderboard) or privately (owner-only). The site itself holds no
 * provider keys: the provider directory's rows (src/data/catalog.ts) are kept fresh by exactly these schedules —
 * see src/lib/directory.ts.
 *
 * This is the one place where the Worker holds a user's API key. Rules:
 *   - explicit consent on creation; the key + full base URL are stored only inside an AES-256-GCM box
 *     (worker/secretbox.ts) bound to the row; the clear columns keep just the hostname and a key hint
 *   - the key is decrypted only inside a run, only ever sent to that base URL, never logged: error
 *     messages are scrubbed of it before being stored
 *   - deleting a schedule deletes the key and its run history; results stay (deletable like any row)
 *
 * The scheduler tick (`triggers.crons` → "every 15 minutes") runs every due schedule sequentially within the
 * 15-minute wall-time budget of scheduled handlers, most-overdue first and round-robin across users, so a
 * single account cannot starve the others. Whatever does not fit stays due for the next tick.
 *
 *   BENCH_SCHEDULER_DISABLED   "1" skips the tick without removing the trigger
 *   BENCH_ENCRYPTION_KEY       32 random bytes, base64 — required (see secretbox.ts)
 */
import { isKnownModel } from './models'
import { runBenchmark } from '../src/lib/benchmark'
import { EDGE_REACHABILITY, cloudflareEdgeDiagnosis, describeError as describeHttpError, joinUrl } from '../src/lib/http'
import { hostOf, toPublishPayload } from '../src/lib/payload'
import { describeCron, nextCronRun, parseCron, validateCron } from '../src/lib/schedule'
import type { Endpoint, Protocol } from '../src/types'
import { addUsage, tokensOf } from './usage'
import type { Env } from './env'
import { parsePublishBody, storeResult } from './results'
import { SecretNotConfiguredError, encryptionConfigured, requireBox } from './secretbox'

export const SCHEDULES_CLIENT = 'Cloudflare Workers (scheduled)'
/** Cron Trigger that drives the tick (wrangler.json → triggers.crons). */
export const SCHEDULER_CRON = '*/15 * * * *'
export const MAX_SCHEDULES_PER_USER = 10
export const MAX_RUNS_PER_SCHEDULE = 200
/** Scheduled handlers get 15 min of wall time; stop starting new runs before that. */
export const SCHEDULER_TIME_BUDGET_MS = 12 * 60_000
/** ~2·reps+1 requests per run; this only guards against a provider that never answers. */
export const PER_RUN_TIMEOUT_MS = 3 * 60_000
/** Run history returned per schedule. */
export const RECENT_RUNS = 20

const PROTOCOLS: readonly Protocol[] = ['openai', 'anthropic', 'gemini']

export class ScheduleError extends Error {
  readonly status: number
  readonly code: string
  readonly field?: string

  constructor(status: number, code: string, message: string, field?: string) {
    super(message)
    this.status = status
    this.code = code
    this.field = field
  }
}

export interface ScheduleSpec {
  label: string
  protocol: Protocol
  /** Full base URL — kept only inside the encrypted box; clear rows carry `baseUrlHost`. */
  baseUrl: string
  /** Model id as the provider names it. */
  modelId: string
  catalogModelId: string
  reps: number
  cron: string
  timezone: string | null
  share: boolean
}

export interface ScheduleRecord extends ScheduleSpec {
  id: string
  userId: string
  baseUrlHost: string | null
  enabled: boolean
  encryptedSecret: string
  keyHint: string | null
  createdAt: number
  updatedAt: number
  lastRunAt: number | null
  nextRunAt: number | null
  lastStatus: 'ok' | 'error' | null
  lastError: string | null
  lastResultId: string | null
}

export interface ScheduleRun {
  at: number
  durationMs: number
  status: 'ok' | 'error'
  ttftMs: number | null
  tokensPerSec: number | null
  latencyMs: number | null
  error: string | null
}

/** What the API returns — never the key, never the full URL. */
export interface ScheduleView {
  id: string
  label: string
  protocol: Protocol
  baseUrlHost: string | null
  /** Catalog model id. */
  modelId: string
  /** Model id at the provider. */
  providerModelId: string
  reps: number
  cron: string
  cronDescription: string
  timezone: string | null
  share: boolean
  enabled: boolean
  keyHint: string | null
  createdAt: number
  updatedAt: number
  lastRunAt: number | null
  nextRunAt: number | null
  lastStatus: 'ok' | 'error' | null
  lastError: string | null
  lastResultId: string | null
  runs: ScheduleRun[]
}

export interface SchedulePatch {
  label?: unknown
  enabled?: unknown
  cron?: unknown
  reps?: unknown
  share?: unknown
}

export interface TickOutcome {
  id: string
  label: string
  modelId: string
  status: 'ok' | 'failed'
  detail?: string
}

export interface SchedulerReport {
  now: number
  disabled: boolean
  due: number
  ran: number
  ok: number
  failed: number
  /** Due schedules left for the next tick because the time budget ran out. */
  deferred: number
  outcomes: TickOutcome[]
  durationMs: number
}

// ---------------------------------------------------------------------------
// Row mapping
// ---------------------------------------------------------------------------

interface Row {
  id: string
  user_id: string
  label: string
  protocol: Protocol
  base_url_host: string | null
  provider_model_id: string
  catalog_model_id: string
  reps: number
  cron: string
  timezone: string | null
  share: number
  enabled: number
  encrypted_secret: string
  key_hint: string | null
  created_at: number
  updated_at: number
  last_run_at: number | null
  next_run_at: number | null
  last_status: 'ok' | 'error' | null
  last_error: string | null
  last_result_id: string | null
}

const RECORD_COLUMNS = `id, user_id, label, protocol, base_url_host, provider_model_id, catalog_model_id, reps, cron, timezone,
  share, enabled, encrypted_secret, key_hint, created_at, updated_at, last_run_at, next_run_at, last_status, last_error, last_result_id`

function fromRow(row: Row): ScheduleRecord {
  return {
    id: row.id,
    userId: row.user_id,
    label: row.label,
    protocol: row.protocol,
    baseUrl: '', // lives only inside the box; filled in by runSchedule() after decryption
    modelId: row.provider_model_id,
    catalogModelId: row.catalog_model_id,
    reps: row.reps,
    cron: row.cron,
    timezone: row.timezone,
    share: row.share === 1,
    enabled: row.enabled === 1,
    baseUrlHost: row.base_url_host,
    encryptedSecret: row.encrypted_secret,
    keyHint: row.key_hint,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastResultId: row.last_result_id,
  }
}

export function toView(rec: ScheduleRecord, runs: ScheduleRun[]): ScheduleView {
  return {
    id: rec.id,
    label: rec.label,
    protocol: rec.protocol,
    baseUrlHost: rec.baseUrlHost,
    modelId: rec.catalogModelId,
    providerModelId: rec.modelId,
    reps: rec.reps,
    cron: rec.cron,
    cronDescription: describeCron(rec.cron),
    timezone: rec.timezone,
    share: rec.share,
    enabled: rec.enabled,
    keyHint: rec.keyHint,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    lastRunAt: rec.lastRunAt,
    nextRunAt: rec.nextRunAt,
    lastStatus: rec.lastStatus,
    lastError: rec.lastError,
    lastResultId: rec.lastResultId,
    runs,
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function str(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string') throw new ScheduleError(400, 'VALIDATION', `"${field}" must be a string.`, field)
  const t = v.trim()
  if (!t) throw new ScheduleError(400, 'VALIDATION', `"${field}" is required.`, field)
  if (t.length > max) throw new ScheduleError(400, 'VALIDATION', `"${field}" is too long (max ${max} characters).`, field)
  return t
}

function int(v: unknown, field: string, min: number, max: number): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) {
    throw new ScheduleError(400, 'VALIDATION', `"${field}" must be an integer between ${min} and ${max}.`, field)
  }
  return n
}

function bool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') throw new ScheduleError(400, 'VALIDATION', `"${field}" must be true or false.`, field)
  return v
}

export function validCron(v: unknown, now: number): string {
  const raw = str(v, 'cron', 120)
  const check = validateCron(raw, now)
  if (!check.ok) throw new ScheduleError(400, 'VALIDATION', check.error, 'cron')
  return check.expr.raw
}

function validBaseUrl(v: unknown): string {
  const url = str(v, 'baseUrl', 500)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ScheduleError(400, 'VALIDATION', '"baseUrl" must be a full URL, e.g. https://api.example.com/v1.', 'baseUrl')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    throw new ScheduleError(400, 'VALIDATION', '"baseUrl" must use http or https.', 'baseUrl')
  if (!parsed.hostname) throw new ScheduleError(400, 'VALIDATION', '"baseUrl" has no hostname.', 'baseUrl')
  return url
}

/** `Intl` is the oracle: it accepts IANA names ("Europe/Berlin"), "UTC", "Etc/UTC" and the legacy aliases, and rejects everything else. */
function validTimezone(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  const tz = str(v, 'timezone', 64).trim()
  if (!tz) return null
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
  } catch {
    throw new ScheduleError(400, 'VALIDATION', `"timezone" "${tz}" is not a known time zone.`, 'timezone')
  }
  return tz
}

function validLabel(v: unknown): string {
  return str(v, 'label', 64)
}

function validProtocol(v: unknown): Protocol {
  const p = str(v, 'protocol', 16) as Protocol
  if (!PROTOCOLS.includes(p)) throw new ScheduleError(400, 'VALIDATION', `"protocol" must be one of ${PROTOCOLS.join(', ')}.`, 'protocol')
  return p
}

/** Format only — whether the id is on the site (built-in or added from Hugging Face) is checked against the database. */
function validCatalogModel(v: unknown): string {
  return str(v, 'catalogModelId', 120)
}

function keyHint(key: string): string | null {
  if (!key) return null
  return key.length > 8 ? `…${key.slice(-4)}` : '••••'
}

/** Removes every occurrence of the key from a message that will be stored or logged. */
export function scrub(text: string, secrets: Array<string | null | undefined>): string {
  let out = text
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('…')
  return out.length > 300 ? `${out.slice(0, 297)}…` : out
}

/** First slot strictly after `from` — null for an expression that matches nothing (the row then stays idle). */
export function planNext(cron: string, from: number): number | null {
  const parsed = parseCron(cron)
  return parsed.ok ? nextCronRun(parsed.expr, from) : null
}

function aad(id: string, userId: string): string {
  return `schedule:${id}:${userId}`
}

// ---------------------------------------------------------------------------
// D1 access
// ---------------------------------------------------------------------------

export async function getSchedule(db: D1Database, userId: string, id: string): Promise<ScheduleRecord | null> {
  const row = await db.prepare(`SELECT ${RECORD_COLUMNS} FROM schedules WHERE id = ? AND user_id = ?`).bind(id, userId).first<Row>()
  return row ? fromRow(row) : null
}

async function recentRuns(db: D1Database, userId: string, ids: string[]): Promise<Map<string, ScheduleRun[]>> {
  const out = new Map<string, ScheduleRun[]>()
  if (ids.length === 0) return out
  const { results } = await db
    .prepare(
      `SELECT schedule_id, started_at, duration_ms, status, ttft_ms, tokens_per_second, latency_ms, error FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY schedule_id ORDER BY started_at DESC, id DESC) AS rn
         FROM schedule_runs WHERE user_id = ? AND schedule_id IN (${ids.map(() => '?').join(', ')})
       ) WHERE rn <= ? ORDER BY started_at ASC`,
    )
    .bind(userId, ...ids, RECENT_RUNS)
    .all<{
      schedule_id: string
      started_at: number
      duration_ms: number
      status: 'ok' | 'error'
      ttft_ms: number | null
      tokens_per_second: number | null
      latency_ms: number | null
      error: string | null
    }>()
  for (const r of results) {
    const list = out.get(r.schedule_id) ?? []
    list.push({
      at: r.started_at,
      durationMs: r.duration_ms,
      status: r.status,
      ttftMs: r.ttft_ms,
      tokensPerSec: r.tokens_per_second,
      latencyMs: r.latency_ms,
      error: r.error,
    })
    out.set(r.schedule_id, list)
  }
  return out
}

export async function listSchedules(db: D1Database, userId: string): Promise<ScheduleView[]> {
  const { results } = await db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM schedules WHERE user_id = ? ORDER BY created_at ASC, id ASC`)
    .bind(userId)
    .all<Row>()
  const runs = await recentRuns(
    db,
    userId,
    results.map((r) => r.id),
  )
  return results.map((row) => toView(fromRow(row), runs.get(row.id) ?? []))
}

export async function countSchedules(db: D1Database, userId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM schedules WHERE user_id = ?`).bind(userId).first<{ n: number }>()
  return row?.n ?? 0
}

// ---------------------------------------------------------------------------
// Create / update / delete
// ---------------------------------------------------------------------------

/**
 * Validates the creation body and stores the schedule. `body.consent` must be literally true: it is the
 * user's OK to keep this endpoint's key on the server. Throws ScheduleError (400/409/503).
 */
export async function createSchedule(env: Env, userId: string, body: unknown, now: number = Date.now()): Promise<ScheduleView> {
  if (!isRecord(body)) throw new ScheduleError(400, 'VALIDATION', 'Body must be a JSON object.')
  if (body.consent !== true) {
    throw new ScheduleError(
      400,
      'VALIDATION',
      'Scheduled runs need your consent to store this endpoint’s URL and API key, encrypted, on the server.',
      'consent',
    )
  }
  const box = await requireBox(env).catch((err: unknown) => {
    if (err instanceof SecretNotConfiguredError) throw new ScheduleError(503, 'SCHEDULES_UNAVAILABLE', err.message)
    throw err
  })
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (apiKey.length > 4096) throw new ScheduleError(400, 'VALIDATION', '"apiKey" is too long.', 'apiKey')

  const spec: ScheduleSpec = {
    label: validLabel(body.label),
    protocol: validProtocol(body.protocol),
    baseUrl: validBaseUrl(body.baseUrl),
    modelId: str(body.modelId, 'modelId', 200),
    catalogModelId: validCatalogModel(body.catalogModelId),
    reps: body.reps === undefined ? 3 : int(body.reps, 'reps', 1, 10),
    cron: validCron(body.cron, now),
    timezone: validTimezone(body.timezone),
    share: bool(body.share, 'share'),
  }
  if (!(await isKnownModel(env.DB, spec.catalogModelId))) {
    throw new ScheduleError(400, 'VALIDATION', `"catalogModelId" "${spec.catalogModelId}" is not on the site.`, 'catalogModelId')
  }
  const count = await countSchedules(env.DB, userId)
  if (count >= MAX_SCHEDULES_PER_USER) {
    throw new ScheduleError(409, 'SCHEDULE_LIMIT', `You can have at most ${MAX_SCHEDULES_PER_USER} schedules. Delete one to add another.`)
  }

  await preflightEndpoint(spec.baseUrl)
  const id = crypto.randomUUID()
  const encryptedSecret = await box.encrypt(JSON.stringify({ baseUrl: spec.baseUrl, apiKey }), aad(id, userId))
  const nextRunAt = planNext(spec.cron, now)
  if (nextRunAt === null) throw new ScheduleError(400, 'VALIDATION', 'This expression never matches a real date.', 'cron')

  const record: ScheduleRecord = {
    ...spec,
    id,
    userId,
    baseUrlHost: hostOf(spec.baseUrl),
    enabled: true,
    encryptedSecret,
    keyHint: keyHint(apiKey),
    createdAt: now,
    updatedAt: now,
    lastRunAt: null,
    nextRunAt,
    lastStatus: null,
    lastError: null,
    lastResultId: null,
  }
  await insertRecord(env.DB, record)
  return toView(record, [])
}

function insertRecord(db: D1Database, r: ScheduleRecord): Promise<D1Result> {
  return db
    .prepare(`INSERT INTO schedules (${RECORD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      r.id,
      r.userId,
      r.label,
      r.protocol,
      r.baseUrlHost,
      r.modelId,
      r.catalogModelId,
      r.reps,
      r.cron,
      r.timezone,
      r.share ? 1 : 0,
      r.enabled ? 1 : 0,
      r.encryptedSecret,
      r.keyHint,
      r.createdAt,
      r.updatedAt,
      r.lastRunAt,
      r.nextRunAt,
      r.lastStatus,
      r.lastError,
      r.lastResultId,
    )
    .run()
}

/** Partial update of the user-facing knobs. Changing the cron re-plans from now; re-enabling never fires immediately. */
export async function updateSchedule(
  env: Env,
  userId: string,
  id: string,
  patch: unknown,
  now: number = Date.now(),
): Promise<ScheduleView> {
  if (!isRecord(patch)) throw new ScheduleError(400, 'VALIDATION', 'Body must be a JSON object.')
  const rec = await getSchedule(env.DB, userId, id)
  if (!rec) throw new ScheduleError(404, 'NOT_FOUND', 'No such schedule (or it is not yours).')

  const next: ScheduleRecord = { ...rec }
  let replan = false
  if (patch.label !== undefined) next.label = validLabel(patch.label)
  if (patch.reps !== undefined) next.reps = int(patch.reps, 'reps', 1, 10)
  if (patch.share !== undefined) next.share = bool(patch.share, 'share')
  if (patch.cron !== undefined) {
    next.cron = validCron(patch.cron, now)
    replan = true
  }
  if (patch.enabled !== undefined) {
    const enabled = bool(patch.enabled, 'enabled')
    if (enabled && !next.enabled) replan = true // paused through one or more slots: resume with the next one, not a catch-up burst
    next.enabled = enabled
  }
  if (replan) next.nextRunAt = next.enabled ? planNext(next.cron, now) : next.nextRunAt
  next.updatedAt = now

  await env.DB.prepare(
    `UPDATE schedules SET label = ?, reps = ?, share = ?, cron = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
  )
    .bind(next.label, next.reps, next.share ? 1 : 0, next.cron, next.enabled ? 1 : 0, next.nextRunAt, next.updatedAt, id, userId)
    .run()
  const runs = await recentRuns(env.DB, userId, [id])
  return toView(next, runs.get(id) ?? [])
}

/** Deletes the schedule, its encrypted key and its run history. Published results are left alone. */
export async function deleteSchedule(db: D1Database, userId: string, id: string): Promise<boolean> {
  // The schedule row holds the encrypted key: removing it is the point, so that goes first (and decides "found").
  const info = await db.prepare(`DELETE FROM schedules WHERE id = ? AND user_id = ?`).bind(id, userId).run()
  const removed = (info.meta.changes ?? 0) > 0
  if (removed) await db.prepare(`DELETE FROM schedule_runs WHERE schedule_id = ? AND user_id = ?`).bind(id, userId).run()
  return removed
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

export interface RunOutcome {
  status: 'ok' | 'error'
  ttftMs?: number
  tokensPerSec?: number
  latencyMs?: number
  resultId?: string
  error?: string
}

/** Decrypts the endpoint, runs the benchmark and stores the result with the schedule's visibility. */
export async function runSchedule(env: Env, rec: ScheduleRecord, opts: { signal?: AbortSignal } = {}): Promise<RunOutcome> {
  const box = await requireBox(env)
  let baseUrl = ''
  let apiKey = ''
  try {
    const secret = JSON.parse(await box.decrypt(rec.encryptedSecret, aad(rec.id, rec.userId))) as { baseUrl?: unknown; apiKey?: unknown }
    if (typeof secret.baseUrl === 'string') baseUrl = secret.baseUrl
    if (typeof secret.apiKey === 'string') apiKey = secret.apiKey
  } catch (err) {
    return {
      status: 'error',
      error: scrub(
        `Could not decrypt the stored endpoint (${err instanceof Error ? err.name : 'unknown error'}). Re-create this schedule.`,
        [apiKey],
      ),
    }
  }
  if (!baseUrl) return { status: 'error', error: 'Stored endpoint has no base URL. Re-create this schedule.' }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PER_RUN_TIMEOUT_MS)
  opts.signal?.addEventListener('abort', () => controller.abort(), { once: true })
  const endpoint: Endpoint = {
    id: `schedule:${rec.id}`,
    label: rec.label,
    protocol: rec.protocol,
    baseUrl,
    apiKey,
    modelId: rec.modelId,
    createdAt: rec.createdAt,
  }
  try {
    const result = await runBenchmark(endpoint, {
      catalogModelId: rec.catalogModelId,
      reps: rec.reps,
      warmup: true,
      signal: controller.signal,
      client: SCHEDULES_CLIENT,
    })
    const parsed = parsePublishBody(toPublishPayload(result, endpoint))
    const stored = await storeResult(env.DB, env.AUTH_SESSION_SECRET, rec.userId, parsed, {
      region: null,
      createdAt: Date.now(),
      visibility: rec.share ? 'public' : 'private',
      source: 'scheduled',
      countEvent: false,
    })
    // The ledger counts this run even though the stored row replaces the previous one (the dashboard's token usage). Best-effort.
    try {
      const used = tokensOf(parsed.samples)
      await addUsage(env.DB, rec.userId, {
        providerLabel: parsed.providerLabel,
        baseUrlHost: parsed.baseUrlHost,
        providerModelId: parsed.providerModelId,
        modelId: parsed.modelId,
        runs: 1,
        outputTokens: used.outputTokens,
        promptTokens: used.promptTokens,
        estimatedRuns: used.estimated ? 1 : 0,
      })
    } catch {
      /* never fail a measured run over the ledger */
    }
    return {
      status: 'ok',
      ttftMs: result.ttftMs,
      tokensPerSec: result.tokensPerSec,
      latencyMs: result.latencyMs,
      resultId: stored.record.id,
    }
  } catch (err) {
    const message =
      err instanceof Error && err.name === 'AbortError' ? `timed out after ${Math.round(PER_RUN_TIMEOUT_MS / 1000)}s` : describeError(err)
    return { status: 'error', error: scrub(message, [apiKey, baseUrl]) }
  } finally {
    clearTimeout(timer)
  }
}

/** Records a finished run: history row + the schedule's last/next state in one batch. */
async function finishRun(db: D1Database, rec: ScheduleRecord, startedAt: number, outcome: RunOutcome, advance: boolean): Promise<void> {
  const durationMs = Date.now() - startedAt
  const nextRunAt = advance ? planNext(rec.cron, startedAt) : rec.nextRunAt
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO schedule_runs (schedule_id, user_id, started_at, duration_ms, status, ttft_ms, tokens_per_second, latency_ms, result_id, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        rec.id,
        rec.userId,
        startedAt,
        durationMs,
        outcome.status,
        outcome.ttftMs ?? null,
        outcome.tokensPerSec ?? null,
        outcome.latencyMs ?? null,
        outcome.resultId ?? null,
        outcome.error ?? null,
      ),
    db
      .prepare(
        `DELETE FROM schedule_runs WHERE schedule_id = ? AND id NOT IN (SELECT id FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC, id DESC LIMIT ?)`,
      )
      .bind(rec.id, rec.id, MAX_RUNS_PER_SCHEDULE),
    db
      .prepare(
        `UPDATE schedules SET last_run_at = ?, next_run_at = ?, last_status = ?, last_error = ?, last_result_id = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(startedAt, nextRunAt, outcome.status, outcome.error ?? null, outcome.resultId ?? rec.lastResultId, Date.now(), rec.id),
  ]
  await db.batch(statements)
}

/** "Run now": executes regardless of `enabled`, leaves the planned next slot untouched. */
export async function runScheduleNow(
  env: Env,
  userId: string,
  id: string,
  opts: { log?: (line: string) => void } = {},
): Promise<RunOutcome> {
  const log = opts.log ?? ((line: string) => console.log(`[scheduler] ${line}`))
  const rec = await getSchedule(env.DB, userId, id)
  if (!rec) throw new ScheduleError(404, 'NOT_FOUND', 'No such schedule (or it is not yours).')
  const startedAt = Date.now()
  const outcome = await runSchedule(env, rec)
  await finishRun(env.DB, rec, startedAt, outcome, false)
  log(
    `${outcome.status === 'ok' ? '✓' : '✗'} ${rec.label} · ${rec.catalogModelId} (manual run): ${outcome.status === 'ok' ? `${Math.round(outcome.ttftMs!)} ms ttft · ${Math.round(outcome.tokensPerSec!)} tok/s` : outcome.error}`,
  )
  return outcome
}

/** Scheduled runs fetch from Cloudflare's edge, so network advice must say that — not "the browser / CORS". */
function describeError(err: unknown): string {
  return describeHttpError(err, 'cloudflare')
}

const PREFLIGHT_TIMEOUT_MS = 10_000

/**
 * Scheduled runs fetch from Cloudflare's edge, not from the browser that created the schedule — an endpoint
 * that only resolves on a VPN or campus network passes the browser run and then fails every tick. So ask from
 * here before the key is sealed: any HTTP status at all (401, 404, 405 …) means the host is reachable; a
 * Cloudflare 52x/530 or a failed connection does not. GET /models, no key sent.
 */
export async function preflightEndpoint(baseUrl: string, timeoutMs: number = PREFLIGHT_TIMEOUT_MS): Promise<void> {
  const host = hostOf(baseUrl) ?? undefined
  const unreachable = (what: string) => new ScheduleError(422, 'ENDPOINT_UNREACHABLE', `${what} ${EDGE_REACHABILITY}`, 'baseUrl')
  let res: Response
  try {
    res = await fetch(joinUrl(baseUrl, 'models'), {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    const why =
      err instanceof Error && err.name === 'AbortError'
        ? `did not answer within ${Math.round(timeoutMs / 1000)} s`
        : 'the connection failed'
    throw unreachable(`Cloudflare's edge could not connect to ${host}: ${why}.`)
  }
  if (res.status < 520) {
    await res.body?.cancel().catch(() => {})
    return
  }
  throw unreachable(cloudflareEdgeDiagnosis(res.status, await res.text().catch(() => ''), host))
}

/** First line is the summary in the Worker logs; then one line per run. */
export function summarizeTick(report: SchedulerReport): string {
  const head = report.disabled
    ? 'bench scheduler: disabled (BENCH_SCHEDULER_DISABLED)'
    : `bench scheduler: ${report.ran} run (${report.ok} ok, ${report.failed} failed), ${report.deferred} deferred of ${report.due} due, in ${Math.round(report.durationMs / 1000)}s`
  const lines = report.outcomes.map((o) => (o.status === 'ok' ? `✓ ${o.label} · ${o.modelId}` : `✗ ${o.label} · ${o.modelId}: ${o.detail}`))
  return [head, ...lines].join('\n')
}

/**
 * The tick: runs everything that is due (`enabled` and `next_run_at` in the past) in order of lateness,
 * interleaving users, until the time budget is spent. Never throws per schedule.
 */
export async function runDueSchedules(env: Env, opts: { now?: number; log?: (line: string) => void } = {}): Promise<SchedulerReport> {
  const log = opts.log ?? ((line: string) => console.log(`[scheduler] ${line}`))
  const started = Date.now()
  const now = opts.now ?? started
  const report: SchedulerReport = { now, disabled: false, due: 0, ran: 0, ok: 0, failed: 0, deferred: 0, outcomes: [], durationMs: 0 }
  if (
    ['1', 'true', 'yes'].includes(
      String((env as unknown as Record<string, unknown>).BENCH_SCHEDULER_DISABLED ?? '')
        .trim()
        .toLowerCase(),
    )
  ) {
    report.disabled = true
    report.durationMs = Date.now() - started
    return report
  }
  const { results } = await env.DB.prepare(
    `SELECT ${RECORD_COLUMNS} FROM schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 500`,
  )
    .bind(now)
    .all<Row>()
  const due = results.map(fromRow)
  report.due = due.length

  // Round-robin across users: take each user's most overdue schedule in turn, so one account cannot monopolise a tick.
  const queues = new Map<string, ScheduleRecord[]>()
  for (const rec of due) queues.set(rec.userId, [...(queues.get(rec.userId) ?? []), rec])
  const order: ScheduleRecord[] = []
  while (queues.size) {
    for (const [userId, list] of [...queues]) {
      const rec = list.shift()
      if (rec) order.push(rec)
      if (list.length === 0) queues.delete(userId)
    }
  }

  for (const rec of order) {
    if (Date.now() - started > SCHEDULER_TIME_BUDGET_MS) {
      report.deferred++
      continue
    }
    const runStarted = Date.now()
    let outcome: RunOutcome
    try {
      outcome = await runSchedule(env, rec)
      await finishRun(env.DB, rec, runStarted, outcome, true)
    } catch (err) {
      // Could not even record the run (e.g. D1 hiccup): leave it due so the next tick retries it.
      outcome = { status: 'error', error: scrub(describeError(err), []) }
      log(`✗ ${rec.label} · ${rec.catalogModelId}: ${outcome.error}`)
      report.outcomes.push({ id: rec.id, label: rec.label, modelId: rec.catalogModelId, status: 'failed', detail: outcome.error })
      report.ran++
      report.failed++
      continue
    }
    report.ran++
    if (outcome.status === 'ok') {
      report.ok++
      report.outcomes.push({ id: rec.id, label: rec.label, modelId: rec.catalogModelId, status: 'ok' })
      log(
        `✓ ${rec.label} · ${rec.catalogModelId}: ${Math.round(outcome.ttftMs!)} ms ttft · ${Math.round(outcome.tokensPerSec!)} tok/s · ${Math.round(outcome.latencyMs! / 100) / 10}s${rec.share ? '' : ' (private)'}`,
      )
    } else {
      report.failed++
      report.outcomes.push({ id: rec.id, label: rec.label, modelId: rec.catalogModelId, status: 'failed', detail: outcome.error })
      log(`✗ ${rec.label} · ${rec.catalogModelId}: ${outcome.error}`)
    }
  }
  report.durationMs = Date.now() - started
  log(summarizeTick(report).split('\n')[0])
  return report
}

/** Whether this deployment can store keys (drives the UI's "not configured" notice and /api/health). */
export const schedulerConfigured = (env: Env | Record<string, unknown>): boolean =>
  encryptionConfigured(env as unknown as Record<string, unknown>)
