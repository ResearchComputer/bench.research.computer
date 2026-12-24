/**
 * Published benchmark results: validation, aggregation and D1 access.
 *
 * Trust model: the client is honest-but-curious at best. The server accepts only the
 * raw per-request samples plus descriptive metadata, recomputes every aggregate from
 * those samples, enforces physical bounds, and stores no secrets of any kind.
 */
import { median } from '../src/lib/stats'
import type { Protocol, Sample, TaskId } from '../src/types'

/** Largest publish payload we will even read (samples are ~3 KB; 64 KB is generous). */
export const MAX_BODY_BYTES = 64 * 1024
/** Publish rate limits, per user. */
export const RATE_LIMITS = { perHour: 30, perDay: 300 } as const
/** Newest results returned per model. */
export const LIST_LIMIT = 200

/**
 * `public` rows are the leaderboard. `private` rows come from schedules whose owner chose not to share;
 * they are only ever returned to their publisher and never counted in summaries.
 */
export type Visibility = 'public' | 'private'

/**
 * How a row entered the table. `publish` — POSTed by a client (browser, CLI, GitHub Action) under a session or a
 * publish token. `scheduled` — measured by this Worker's scheduler from one of a user's schedules. Set by the
 * server only (`parsePublishBody` never reads it from a body), so the UI can badge server-measured rows and fold
 * them into the provider directory's rows (src/lib/directory.ts) without trusting a client-supplied label.
 */
export type ResultSource = 'publish' | 'scheduled'

/**
 * Client labels only the server may set: anything shaped like "Cloudflare Workers (…)". The HTTP route refuses
 * them so a visitor cannot make a browser-published row look like a server-executed one.
 */
export function isReservedClientLabel(client: string | null): boolean {
  return client !== null && /^cloudflare\s+workers\s*\(/i.test(client.trim())
}

export class ValidationError extends Error {
  readonly field?: string

  constructor(message: string, field?: string) {
    super(message)
    this.field = field
  }
}

export interface NewResult {
  modelId: string
  providerLabel: string
  protocol: Protocol
  baseUrlHost: string | null
  providerModelId: string
  reps: number
  samples: Sample[]
  client: string | null
}

export interface ResultRecord {
  id: string
  userId: string
  userTag: string
  modelId: string
  providerLabel: string
  protocol: Protocol
  baseUrlHost: string | null
  providerModelId: string
  ttftMs: number
  tokensPerSec: number
  latencyMs: number
  totalTokens: number
  reps: number
  samples: Sample[]
  client: string | null
  region: string | null
  visibility: Visibility
  source: ResultSource
  createdAt: number
}

export type PublicResult = Omit<ResultRecord, 'userId'> & { mine: boolean }

export interface ModelSummary {
  count: number
  bestTokensPerSecond: number | null
  latest: number | null
}

const PROTOCOLS: readonly Protocol[] = ['openai', 'anthropic', 'gemini']
const TASKS: readonly TaskId[] = ['ttft', 'speed']

// Physical bounds. Anything outside these is not a measurement, it is a mistake or a lie.
const BOUNDS = {
  providerLabel: 64,
  providerModelId: 200,
  baseUrlHost: 253,
  client: 120,
  maxReps: 10,
  ttftMs: [0, 120_000],
  totalMs: [0, 600_000],
  outputTokens: [0, 200_000],
  promptTokens: [0, 200_000],
  tokensPerSec: [0, 10_000],
} as const

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function text(v: unknown, field: string, max: number, min = 1): string {
  if (typeof v !== 'string') throw new ValidationError(`${field} must be a string`, field)
  const s = v
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
  if (s.length < min || s.length > max) throw new ValidationError(`${field} must be ${min}–${max} characters`, field)
  return s
}

export function number(v: unknown, field: string, [min, max]: readonly [number, number]): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(`${field} must be a finite number`, field)
  if (v < min || v > max) throw new ValidationError(`${field} must be between ${min} and ${max}`, field)
  return v
}

export function integer(v: unknown, field: string, [min, max]: readonly [number, number]): number {
  const n = number(v, field, [min, max])
  if (!Number.isInteger(n)) throw new ValidationError(`${field} must be an integer`, field)
  return n
}

/** Validates a publish payload and derives the aggregates from its samples. */
export function parsePublishBody(input: unknown): NewResult {
  if (!isObj(input)) throw new ValidationError('Body must be a JSON object')

  // Which ids exist (built-in catalog or the Hugging Face registry) is the route's call — it has the database.
  const modelId = text(input.modelId, 'modelId', 120)

  const protocol = input.protocol as Protocol
  if (!PROTOCOLS.includes(protocol)) throw new ValidationError('protocol must be openai, anthropic or gemini', 'protocol')

  let baseUrlHost: string | null = null
  if (input.baseUrlHost !== null && input.baseUrlHost !== undefined) {
    baseUrlHost = text(input.baseUrlHost, 'baseUrlHost', BOUNDS.baseUrlHost)
    // Host[:port] only — never a scheme, path, query or credentials.
    if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(baseUrlHost)) {
      throw new ValidationError('baseUrlHost must be a bare hostname (optionally with a port)', 'baseUrlHost')
    }
  }

  const reps = integer(input.reps, 'reps', [1, BOUNDS.maxReps])
  if (!Array.isArray(input.samples)) throw new ValidationError('samples must be an array', 'samples')
  if (input.samples.length !== reps * TASKS.length) {
    throw new ValidationError(`expected ${reps * TASKS.length} samples (${reps} per task), got ${input.samples.length}`, 'samples')
  }

  const samples: Sample[] = []
  const seen = new Set<string>()
  for (const raw of input.samples) {
    if (!isObj(raw)) throw new ValidationError('each sample must be an object', 'samples')
    const task = raw.task as TaskId
    if (!TASKS.includes(task)) throw new ValidationError('sample task must be "ttft" or "speed"', 'samples')
    const rep = integer(raw.rep, 'sample.rep', [1, reps])
    const key = `${task}:${rep}`
    if (seen.has(key)) throw new ValidationError(`duplicate sample for ${key}`, 'samples')
    seen.add(key)

    const ttftMs = number(raw.ttftMs, 'sample.ttftMs', BOUNDS.ttftMs)
    const totalMs = number(raw.totalMs, 'sample.totalMs', BOUNDS.totalMs)
    if (totalMs < ttftMs) throw new ValidationError('sample.totalMs cannot be smaller than sample.ttftMs', 'samples')
    const outputTokens = integer(raw.outputTokens, 'sample.outputTokens', BOUNDS.outputTokens)
    const promptTokens = raw.promptTokens == null ? null : integer(raw.promptTokens, 'sample.promptTokens', BOUNDS.promptTokens)
    const tokensPerSec = number(raw.tokensPerSec, 'sample.tokensPerSec', BOUNDS.tokensPerSec)
    samples.push({ task, rep, ttftMs, totalMs, outputTokens, promptTokens, tokensPerSec })
  }

  const client = input.client == null ? null : text(input.client, 'client', BOUNDS.client)

  return {
    modelId,
    providerLabel: text(input.providerLabel, 'providerLabel', BOUNDS.providerLabel),
    protocol,
    baseUrlHost,
    providerModelId: text(input.providerModelId, 'providerModelId', BOUNDS.providerModelId),
    reps,
    samples,
    client,
  }
}

/** Same definitions as the client harness: medians over each task's recorded samples. */
export function aggregate(samples: Sample[]): { ttftMs: number; tokensPerSec: number; latencyMs: number; totalTokens: number } {
  const ttft = samples.filter((s) => s.task === 'ttft')
  const speed = samples.filter((s) => s.task === 'speed')
  return {
    ttftMs: median(ttft.map((s) => s.ttftMs)),
    tokensPerSec: median(speed.map((s) => s.tokensPerSec)),
    latencyMs: median(speed.map((s) => s.totalMs)),
    totalTokens: samples.reduce((n, s) => n + s.outputTokens + (s.promptTokens ?? 0), 0),
  }
}

/** Non-reversible public label for a user, e.g. "3fa9c1d2". HMAC so it cannot be enumerated offline. */
export async function userTag(userId: string, secret: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, enc.encode(`user-tag:${userId}`))
  return [...new Uint8Array(digest)]
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export function newId(): string {
  return crypto.randomUUID()
}

export interface StoredResult {
  record: ResultRecord
  /** Ids of the publisher's earlier results for the same endpoint that this one replaced. */
  replaced: string[]
}

/**
 * Validates the aggregates of a parsed result and stores it for `userId`, replacing that user's
 * earlier results for the same endpoint. Shared by the HTTP publish route and the scheduler.
 * Throws ValidationError (field "samples") when the samples do not yield finite numbers.
 */
export async function storeResult(
  db: D1Database,
  sessionSecret: string,
  userId: string,
  parsed: NewResult,
  opts: { region: string | null; createdAt: number; visibility?: Visibility; source?: ResultSource; countEvent?: boolean },
): Promise<StoredResult> {
  const agg = aggregate(parsed.samples)
  if (!Number.isFinite(agg.ttftMs) || !Number.isFinite(agg.tokensPerSec) || !Number.isFinite(agg.latencyMs)) {
    throw new ValidationError('Samples do not yield finite aggregates.', 'samples')
  }
  const record: ResultRecord = {
    id: newId(),
    userId,
    userTag: await userTag(userId, sessionSecret),
    ...parsed,
    ...agg,
    region: opts.region,
    visibility: opts.visibility ?? 'public',
    source: opts.source ?? 'publish',
    createdAt: opts.createdAt,
  }
  return { record, replaced: await insertResult(db, record, { countEvent: opts.countEvent }) }
}

// ---------------------------------------------------------------------------
// D1
// ---------------------------------------------------------------------------

const COLUMNS = `id, user_id, user_tag, model_id, provider_label, protocol, base_url_host, provider_model_id,
  ttft_ms, tokens_per_second, latency_ms, total_tokens, reps, samples_json, client, region, visibility, source, created_at`

/**
 * An endpoint's series: one user's runs against the same provider endpoint (label, host, provider model id) for the
 * same model. Every run stays in the table — that is the history charts draw on — while listings show only the
 * newest run of each series (CURRENT), whatever its visibility; the older ones are superseded, not deleted.
 */
const SERIES_KEY = `user_id, model_id, provider_label, base_url_host, provider_model_id`
const RANKED = `SELECT *, ROW_NUMBER() OVER (PARTITION BY ${SERIES_KEY} ORDER BY created_at DESC, id DESC) AS rn FROM results`
const CURRENT = `SELECT * FROM (${RANKED}) WHERE rn = 1`

interface Row {
  id: string
  user_id: string
  user_tag: string
  model_id: string
  provider_label: string
  protocol: Protocol
  base_url_host: string | null
  provider_model_id: string
  ttft_ms: number
  tokens_per_second: number
  latency_ms: number
  total_tokens: number
  reps: number
  samples_json: string
  client: string | null
  region: string | null
  visibility: Visibility
  source: ResultSource
  created_at: number
}

function fromRow(row: Row): ResultRecord {
  return {
    id: row.id,
    userId: row.user_id,
    userTag: row.user_tag,
    modelId: row.model_id,
    providerLabel: row.provider_label,
    protocol: row.protocol,
    baseUrlHost: row.base_url_host,
    providerModelId: row.provider_model_id,
    ttftMs: row.ttft_ms,
    tokensPerSec: row.tokens_per_second,
    latencyMs: row.latency_ms,
    totalTokens: row.total_tokens,
    reps: row.reps,
    samples: JSON.parse(row.samples_json) as Sample[],
    client: row.client,
    region: row.region,
    visibility: row.visibility,
    source: row.source,
    createdAt: row.created_at,
  }
}

/**
 * Inserts a result and removes the publisher's earlier results for the *same endpoint identity*
 * (model × label × host × provider model id), so re-benchmarking replaces rather than piles up.
 * Returns the ids that were replaced. `countEvent: false` is for server-initiated runs (the scheduler),
 * which must not eat into the publisher's HTTP rate limit.
 */
export async function insertResult(db: D1Database, r: ResultRecord, opts: { countEvent?: boolean } = {}): Promise<string[]> {
  const insert = db
    .prepare(`INSERT INTO results (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      r.id,
      r.userId,
      r.userTag,
      r.modelId,
      r.providerLabel,
      r.protocol,
      r.baseUrlHost,
      r.providerModelId,
      r.ttftMs,
      r.tokensPerSec,
      r.latencyMs,
      r.totalTokens,
      r.reps,
      JSON.stringify(r.samples),
      r.client,
      r.region,
      r.visibility,
      r.source,
      r.createdAt,
    )

  // The run that was the series' newest until now: it leaves every listing (the response's `replaced`), but stays
  // in the table as history.
  const stale = await db
    .prepare(
      `SELECT id FROM results WHERE user_id = ? AND model_id = ? AND provider_label = ? AND base_url_host IS ? AND provider_model_id = ? AND id != ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .bind(r.userId, r.modelId, r.providerLabel, r.baseUrlHost, r.providerModelId, r.id)
    .all<{ id: string }>()

  // Rate limiting counts events (see countPublishesSince); prune this user's old events while we're here.
  const statements: D1PreparedStatement[] = [insert]
  if (opts.countEvent !== false) {
    statements.push(
      db.prepare(`INSERT INTO publish_events (user_id, created_at) VALUES (?, ?)`).bind(r.userId, r.createdAt),
      db.prepare(`DELETE FROM publish_events WHERE user_id = ? AND created_at < ?`).bind(r.userId, r.createdAt - PRUNE_EVENTS_AFTER_MS),
    )
  }
  await db.batch(statements)
  return stale.results.map((row) => row.id)
}

const PRUNE_EVENTS_AFTER_MS = 2 * 86_400_000

/** Public rows plus the viewer's own private ones (when `viewerId` is a signed-in user). */
export async function listResults(db: D1Database, modelId: string, viewerId?: string | null, limit = LIST_LIMIT): Promise<ResultRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${SERIES_KEY} ORDER BY created_at DESC, id DESC) AS rn FROM results WHERE model_id = ?) WHERE rn = 1 AND (visibility = 'public' OR user_id = ?) ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
    .bind(modelId, viewerId ?? '', limit)
    .all<Row>()
  return results.map(fromRow)
}

/**
 * The history of the series a result belongs to, oldest run first — every run that the viewer may see. Null when the
 * result does not exist or is not the viewer's to look at.
 */
export async function listHistory(db: D1Database, id: string, viewerId?: string | null): Promise<ResultRecord[] | null> {
  const anchor = await db
    .prepare(`SELECT user_id, model_id, provider_label, base_url_host, provider_model_id, visibility FROM results WHERE id = ?`)
    .bind(id)
    .first<Pick<Row, 'user_id' | 'model_id' | 'provider_label' | 'base_url_host' | 'provider_model_id' | 'visibility'>>()
  if (!anchor || (anchor.visibility !== 'public' && anchor.user_id !== viewerId)) return null
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM results WHERE user_id = ? AND model_id = ? AND provider_label = ? AND base_url_host IS ? AND provider_model_id = ? AND (visibility = 'public' OR user_id = ?) ORDER BY created_at ASC, id ASC`,
    )
    .bind(anchor.user_id, anchor.model_id, anchor.provider_label, anchor.base_url_host, anchor.provider_model_id, viewerId ?? '')
    .all<Row>()
  return results.map(fromRow)
}

/** Everything one user has stored — public and private rows alike — across all models, newest first (the dashboard). */
/** The newest public run of every series, newest first — the rankings on the index (GET /api/results). */
export async function listPublicResults(db: D1Database, limit = 500): Promise<ResultRecord[]> {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM (${RANKED}) WHERE rn = 1 AND visibility = 'public' ORDER BY created_at DESC, id DESC LIMIT ?`)
    .bind(limit)
    .all<Row>()
  return results.map(fromRow)
}

export async function listResultsOfUser(db: D1Database, userId: string, limit = LIST_LIMIT): Promise<ResultRecord[]> {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${SERIES_KEY} ORDER BY created_at DESC, id DESC) AS rn FROM results WHERE user_id = ?) WHERE rn = 1 ORDER BY created_at DESC, id DESC LIMIT ?`)
    .bind(userId, limit)
    .all<Row>()
  return results.map(fromRow)
}

/** Deletes a result if it belongs to `userId`. Returns whether a row was removed. */
/** Removes the whole series the result belongs to — its earlier runs included — when the result is the user's own. */
export async function deleteResult(db: D1Database, id: string, userId: string): Promise<boolean> {
  const anchor = await db
    .prepare(`SELECT model_id, provider_label, base_url_host, provider_model_id FROM results WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .first<Pick<Row, 'model_id' | 'provider_label' | 'base_url_host' | 'provider_model_id'>>()
  if (!anchor) return false
  const info = await db
    .prepare(`DELETE FROM results WHERE user_id = ? AND model_id = ? AND provider_label = ? AND base_url_host IS ? AND provider_model_id = ?`)
    .bind(userId, anchor.model_id, anchor.provider_label, anchor.base_url_host, anchor.provider_model_id)
    .run()
  return (info.meta.changes ?? 0) > 0
}

/** Accepted publish events by this user since `since` — the input to the rate limit. */
export async function countPublishesSince(db: D1Database, userId: string, since: number): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM publish_events WHERE user_id = ? AND created_at > ?`)
    .bind(userId, since)
    .first<{ n: number }>()
  return row?.n ?? 0
}

export async function summaryByModel(db: D1Database): Promise<Record<string, ModelSummary>> {
  const { results } = await db
    .prepare(
      `SELECT model_id, COUNT(*) AS n, MAX(tokens_per_second) AS best, MAX(created_at) AS latest FROM (${CURRENT}) WHERE visibility = 'public' GROUP BY model_id`,
    )
    .all<{ model_id: string; n: number; best: number | null; latest: number | null }>()
  const out: Record<string, ModelSummary> = {}
  for (const r of results) out[r.model_id] = { count: r.n, bestTokensPerSecond: r.best, latest: r.latest }
  return out
}

export async function countAll(db: D1Database): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM (${CURRENT}) WHERE visibility = 'public'`).first<{ n: number }>()
  return row?.n ?? 0
}
