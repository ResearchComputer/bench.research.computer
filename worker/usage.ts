/**
 * Token usage ledger behind "Your dashboard": what every benchmark run consumed, summed per user, endpoint
 * (the label the user gave it + its hostname), provider model id and site model.
 *
 * Who writes to it: the site after each browser run (POST /api/me/usage, under a session), the publish route
 * for CLI publishes (bearer token), and the scheduler for scheduled runs. Browser publishes do not count —
 * the run itself was already reported. Measurements only: no key, no full URL.
 */
import { estimateTokens, TASKS } from '../src/lib/benchmark'
import type { Sample } from '../src/types'
import { integer, isObj, text, ValidationError } from './results'

/** Distinct endpoint × model rows one user may accumulate (every browser tab, device and schedule counts). */
export const MAX_USAGE_ROWS_PER_USER = 200

const BOUNDS = {
  providerLabel: 64,
  providerModelId: 200,
  baseUrlHost: 253,
  modelId: 120,
  /** One report may carry several runs — what a browser re-sends after being offline. */
  runs: 20,
  tokens: 50_000_000,
} as const

export interface UsageDelta {
  runs: number
  outputTokens: number
  promptTokens: number
  /** Runs in which at least one prompt token count was estimated rather than reported by the provider. */
  estimatedRuns: number
}

export interface UsageKey {
  providerLabel: string
  baseUrlHost: string | null
  providerModelId: string
  modelId: string
}

export type UsageRow = UsageKey & UsageDelta & { lastAt: number }

/** Tokens one run consumed: output as counted from the stream; prompt as the provider reported it, else estimated from the task's prompt. */
export function tokensOf(samples: Sample[]): { outputTokens: number; promptTokens: number; estimated: boolean } {
  let outputTokens = 0
  let promptTokens = 0
  let estimated = false
  for (const s of samples) {
    outputTokens += s.outputTokens
    if (s.promptTokens != null) promptTokens += s.promptTokens
    else {
      promptTokens += estimateTokens(TASKS[s.task].prompt)
      estimated = true
    }
  }
  return { outputTokens, promptTokens, estimated }
}

/** A report body: what ran and how much it used. `lastAt` is the server's call. */
export function parseUsageBody(input: unknown): UsageKey & UsageDelta {
  if (!isObj(input)) throw new ValidationError('Body must be a JSON object')
  const providerLabel = text(input.providerLabel, 'providerLabel', BOUNDS.providerLabel)
  let baseUrlHost: string | null = null
  if (input.baseUrlHost !== null && input.baseUrlHost !== undefined) {
    baseUrlHost = text(input.baseUrlHost, 'baseUrlHost', BOUNDS.baseUrlHost)
    if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(baseUrlHost)) {
      throw new ValidationError('baseUrlHost must be a bare hostname (optionally with a port)', 'baseUrlHost')
    }
  }
  const providerModelId = text(input.providerModelId, 'providerModelId', BOUNDS.providerModelId)
  const modelId = text(input.modelId, 'modelId', BOUNDS.modelId)
  const runs = integer(input.runs, 'runs', [1, BOUNDS.runs])
  const outputTokens = integer(input.outputTokens, 'outputTokens', [0, BOUNDS.tokens])
  const promptTokens = integer(input.promptTokens, 'promptTokens', [0, BOUNDS.tokens])
  const estimatedRuns = integer(input.estimatedRuns, 'estimatedRuns', [0, runs])
  return { providerLabel, baseUrlHost, providerModelId, modelId, runs, outputTokens, promptTokens, estimatedRuns }
}

// ---------------------------------------------------------------------------
// D1
// ---------------------------------------------------------------------------

const COLUMNS = `user_id, provider_label, base_url_host, provider_model_id, model_id, runs, output_tokens, prompt_tokens, estimated_runs, last_at`

interface UsageDbRow {
  provider_label: string
  base_url_host: string
  provider_model_id: string
  model_id: string
  runs: number
  output_tokens: number
  prompt_tokens: number
  estimated_runs: number
  last_at: number
}

function toRow(r: UsageDbRow): UsageRow {
  return {
    providerLabel: r.provider_label,
    baseUrlHost: r.base_url_host || null,
    providerModelId: r.provider_model_id,
    modelId: r.model_id,
    runs: r.runs,
    outputTokens: r.output_tokens,
    promptTokens: r.prompt_tokens,
    estimatedRuns: r.estimated_runs,
    lastAt: r.last_at,
  }
}

/** Adds a run (or several) to the user's ledger, creating the row when it is new. Resolves the row as stored. */
export async function addUsage(db: D1Database, userId: string, input: UsageKey & UsageDelta, at: number = Date.now()): Promise<UsageRow> {
  const host = input.baseUrlHost ?? ''
  const before = await db
    .prepare(
      `SELECT ${COLUMNS} FROM usage WHERE user_id = ? AND provider_label = ? AND base_url_host = ? AND provider_model_id = ? AND model_id = ?`,
    )
    .bind(userId, input.providerLabel, host, input.providerModelId, input.modelId)
    .first<UsageDbRow>()
  if (!before) {
    const n = (await db.prepare(`SELECT COUNT(*) AS n FROM usage WHERE user_id = ?`).bind(userId).first<{ n: number }>())?.n ?? 0
    if (n >= MAX_USAGE_ROWS_PER_USER)
      throw new ValidationError(`You already track ${n} endpoint × model pairs; clear the ledger to add more.`, 'providerLabel')
  }
  await db
    .prepare(
      `INSERT INTO usage (user_id, provider_label, base_url_host, provider_model_id, model_id, runs, output_tokens, prompt_tokens, estimated_runs, last_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, provider_label, base_url_host, provider_model_id, model_id) DO UPDATE SET
         runs = runs + excluded.runs,
         output_tokens = output_tokens + excluded.output_tokens,
         prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         estimated_runs = estimated_runs + excluded.estimated_runs,
         last_at = MAX(last_at, excluded.last_at)`,
    )
    .bind(
      userId,
      input.providerLabel,
      host,
      input.providerModelId,
      input.modelId,
      input.runs,
      input.outputTokens,
      input.promptTokens,
      input.estimatedRuns,
      at,
    )
    .run()
  const row = await db
    .prepare(
      `SELECT ${COLUMNS} FROM usage WHERE user_id = ? AND provider_label = ? AND base_url_host = ? AND provider_model_id = ? AND model_id = ?`,
    )
    .bind(userId, input.providerLabel, host, input.providerModelId, input.modelId)
    .first<UsageDbRow>()
  return toRow(row!)
}

export async function listUsage(db: D1Database, userId: string): Promise<UsageRow[]> {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM usage WHERE user_id = ? ORDER BY last_at DESC, provider_label, model_id`)
    .bind(userId)
    .all<UsageDbRow>()
  return results.map(toRow)
}

/** Empties the user's ledger; returns how many rows were removed. */
export async function clearUsage(db: D1Database, userId: string): Promise<number> {
  const info = await db.prepare(`DELETE FROM usage WHERE user_id = ?`).bind(userId).run()
  return info.meta.changes ?? 0
}
