/**
 * Token usage ledger, browser side. Every benchmark run made in this browser is recorded locally (so the dashboard
 * works signed out too) and, once signed in, reported to the server (POST /api/me/usage), which keeps the user's
 * total across devices, scheduled runs and CLI publishes. A report that fails is retried on the next run, sign-in
 * or dashboard visit — the local row remembers the part the server has not acknowledged yet.
 *
 * A run's tokens: output as counted from the stream; prompt as the provider reported it, else estimated from the
 * task's prompt (the server does the same for scheduled runs and CLI publishes, worker/usage.ts).
 */
import { api } from './api'
import { estimateTokens, TASKS } from './benchmark'
import { hostOf } from './payload'
import type { BenchmarkResult, Endpoint, Sample } from '../types'

export const USAGE_KEY = 'brc.usage.v1'
/** Fired on `window` whenever the local ledger changed (src/hooks/useLocalUsage.ts listens). */
export const USAGE_EVENT = 'usage-change'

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

/** One row of this browser's ledger: every run made here for one endpoint × model, plus what the server has not acknowledged. */
export type LocalUsageRow = UsageKey & UsageDelta & { lastAt: number; pending: UsageDelta | null }

/** One row of the server's ledger: every run it counted for the user — this browser's reports, other devices, schedules, the CLI. */
export type ServerUsageRow = UsageKey & UsageDelta & { lastAt: number }

/** What the dashboard renders: server rows, with anything still pending from this browser folded in. */
export type UsageRow = UsageKey & UsageDelta & { lastAt: number; pending: boolean }

export function usageKeyOf(k: UsageKey): string {
  return `${k.providerLabel}\u0000${k.baseUrlHost ?? ''}\u0000${k.providerModelId}\u0000${k.modelId}`
}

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

export function addDelta(a: UsageDelta, b: UsageDelta | null | undefined): UsageDelta {
  if (!b) return a
  return {
    runs: a.runs + b.runs,
    outputTokens: a.outputTokens + b.outputTokens,
    promptTokens: a.promptTokens + b.promptTokens,
    estimatedRuns: a.estimatedRuns + b.estimatedRuns,
  }
}

export function subDelta(a: UsageDelta, b: UsageDelta): UsageDelta | null {
  const runs = a.runs - b.runs
  const outputTokens = a.outputTokens - b.outputTokens
  const promptTokens = a.promptTokens - b.promptTokens
  const estimatedRuns = a.estimatedRuns - b.estimatedRuns
  return runs <= 0 && outputTokens <= 0 && promptTokens <= 0
    ? null
    : {
        runs: Math.max(0, runs),
        outputTokens: Math.max(0, outputTokens),
        promptTokens: Math.max(0, promptTokens),
        estimatedRuns: Math.max(0, estimatedRuns),
      }
}

// ---------------------------------------------------------------------------
// Local ledger
// ---------------------------------------------------------------------------

export function loadLocalUsage(): LocalUsageRow[] {
  try {
    const raw = localStorage.getItem(USAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isRow)
  } catch {
    return []
  }
}

function isRow(v: unknown): v is LocalUsageRow {
  if (typeof v !== 'object' || v === null) return false
  const r = v as Record<string, unknown>
  return (
    typeof r.providerLabel === 'string' &&
    typeof r.providerModelId === 'string' &&
    typeof r.modelId === 'string' &&
    typeof r.runs === 'number'
  )
}

function saveLocalUsage(rows: LocalUsageRow[]): void {
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(rows))
  } catch {
    /* quota or private mode — ignore */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(USAGE_EVENT))
}

function updateLocal(key: UsageKey, change: (row: LocalUsageRow) => LocalUsageRow, create: () => LocalUsageRow): void {
  const rows = loadLocalUsage()
  const id = usageKeyOf(key)
  const idx = rows.findIndex((r) => usageKeyOf(r) === id)
  const next = idx === -1 ? [...rows, create()] : rows.map((r, i) => (i === idx ? change(r) : r))
  saveLocalUsage(next)
}

/**
 * Records a finished run in this browser's ledger. Nothing leaves the browser here — call `syncUsage()` when the
 * user is signed in to report it (and whatever earlier reports failed).
 */
export function recordUsage(
  result: Pick<BenchmarkResult, 'modelId' | 'providerModelId' | 'samples'>,
  endpoint: Pick<Endpoint, 'label' | 'baseUrl'>,
): void {
  const t = tokensOf(result.samples)
  const delta: UsageDelta = { runs: 1, outputTokens: t.outputTokens, promptTokens: t.promptTokens, estimatedRuns: t.estimated ? 1 : 0 }
  const key: UsageKey = {
    providerLabel: endpoint.label,
    baseUrlHost: hostOf(endpoint.baseUrl),
    providerModelId: result.providerModelId,
    modelId: result.modelId,
  }
  const now = Date.now()
  updateLocal(
    key,
    (row) => ({
      ...row,
      ...addDelta(row, delta),
      lastAt: now,
      pending: addDelta(row.pending ?? { runs: 0, outputTokens: 0, promptTokens: 0, estimatedRuns: 0 }, delta),
    }),
    () => ({ ...key, ...delta, lastAt: now, pending: delta }),
  )
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

let syncing: Promise<void> | null = null
/**
 * Reports every not-yet-acknowledged run to the server. Concurrent calls share one pass; a failed report simply
 * stays pending for the next attempt. Resolves when the pass is over (never rejects — callers fire and forget).
 */
export function syncUsage(): Promise<void> {
  if (!syncing)
    syncing = runSync().finally(() => {
      syncing = null
    })
  return syncing
}

async function runSync(): Promise<void> {
  for (const row of loadLocalUsage()) {
    if (!row.pending || row.pending.runs <= 0) continue
    const sent = row.pending
    try {
      await api.reportUsage({
        providerLabel: row.providerLabel,
        baseUrlHost: row.baseUrlHost,
        providerModelId: row.providerModelId,
        modelId: row.modelId,
        ...sent,
      })
    } catch {
      return // offline, signed out server-side, or over a limit — keep the rest pending too
    }
    updateLocal(
      row,
      (r) => ({ ...r, pending: subDelta(r.pending ?? sent, sent) }),
      () => row,
    )
  }
}

/** Empties this browser's ledger (the dashboard's "Reset usage", together with the server side). */
export function clearLocalUsage(): void {
  saveLocalUsage([])
}

// ---------------------------------------------------------------------------
// Merging for display
// ---------------------------------------------------------------------------

/**
 * The rows to show. Signed in: the server's ledger, with this browser's unsent reports added on top (flagged
 * `pending`). Signed out: this browser's ledger as it stands.
 */
export function mergeUsage(local: LocalUsageRow[], server: ServerUsageRow[] | null): UsageRow[] {
  if (!server) return local.map((r) => ({ ...r, pending: false }))
  const out = new Map<string, UsageRow>()
  for (const r of server) out.set(usageKeyOf(r), { ...r, pending: false })
  for (const r of local) {
    if (!r.pending || r.pending.runs <= 0) continue
    const id = usageKeyOf(r)
    const base = out.get(id)
    out.set(
      id,
      base ? { ...base, ...addDelta(base, r.pending), lastAt: Math.max(base.lastAt, r.lastAt), pending: true } : { ...r, pending: true },
    )
  }
  return [...out.values()].sort((a, b) => b.lastAt - a.lastAt || a.providerLabel.localeCompare(b.providerLabel))
}

export function totalsOf(rows: UsageRow[]): UsageDelta {
  return rows.reduce((acc, r) => addDelta(acc, r), { runs: 0, outputTokens: 0, promptTokens: 0, estimatedRuns: 0 })
}
