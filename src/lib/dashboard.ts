/**
 * Pure glue behind "Your dashboard" (src/components/DashboardPage.tsx): the results of two ledgers — this
 * browser's localStorage (every run made here) and the account's rows on the server (published results plus the
 * private rows of schedules) — folded into one list of endpoint × model rows, grouped per endpoint.
 */
import { hostOf } from './payload'
import { usageKeyOf } from './usage'
import type { BenchmarkResult, CommunityResult, Endpoint } from '../types'

export type ResultOrigin = 'browser' | 'published' | 'scheduled'

/** The latest result one endpoint produced for one model, wherever it was measured. */
export interface DashResult {
  /** Same key as the token ledger's rows (src/lib/usage.ts) — the two tables line up. */
  key: string
  modelId: string
  providerLabel: string
  baseUrlHost: string | null
  providerModelId: string
  ttftMs: number
  tokensPerSec: number
  latencyMs: number
  reps: number
  createdAt: number
  origin: ResultOrigin
}

/**
 * Server rows first (they are the account's truth), then this browser's rows: a local run whose published copy
 * is on the server is skipped; one whose endpoint × model is on the server but newer replaces it (a re-run not
 * published yet); the rest are added.
 */
export function mergeResults(local: BenchmarkResult[], endpoints: Endpoint[], remote: CommunityResult[] | null): DashResult[] {
  const out: DashResult[] = []
  const remoteIds = new Set<string>()
  const byKey = new Map<string, DashResult>()
  for (const r of remote ?? []) {
    const d: DashResult = {
      key: usageKeyOf(r),
      modelId: r.modelId,
      providerLabel: r.providerLabel,
      baseUrlHost: r.baseUrlHost,
      providerModelId: r.providerModelId,
      ttftMs: r.ttftMs,
      tokensPerSec: r.tokensPerSec,
      latencyMs: r.latencyMs,
      reps: r.reps,
      createdAt: r.createdAt,
      origin: r.source === 'scheduled' ? 'scheduled' : 'published',
    }
    out.push(d)
    remoteIds.add(r.id)
    byKey.set(d.key, d)
  }
  for (const r of local) {
    if (r.remoteId && remoteIds.has(r.remoteId)) continue
    const ep = endpoints.find((e) => e.id === r.endpointId)
    const d: DashResult = {
      key: usageKeyOf({
        providerLabel: ep?.label ?? 'Removed endpoint',
        baseUrlHost: ep ? hostOf(ep.baseUrl) : null,
        providerModelId: r.providerModelId,
        modelId: r.modelId,
      }),
      modelId: r.modelId,
      providerLabel: ep?.label ?? 'Removed endpoint',
      baseUrlHost: ep ? hostOf(ep.baseUrl) : null,
      providerModelId: r.providerModelId,
      ttftMs: r.ttftMs,
      tokensPerSec: r.tokensPerSec,
      latencyMs: r.latencyMs,
      reps: r.reps,
      createdAt: r.createdAt,
      origin: 'browser',
    }
    const existing = byKey.get(d.key)
    if (existing) {
      if (existing.createdAt >= r.createdAt) continue
      out.splice(out.indexOf(existing), 1, d)
    } else {
      out.push(d)
    }
    byKey.set(d.key, d)
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

export interface EndpointGroup {
  id: string
  label: string
  baseUrlHost: string | null
  /** The saved endpoint in this browser, when one matches by label and host (for its key hint and protocol). */
  endpoint: Endpoint | undefined
  rows: DashResult[]
  lastAt: number
}

export function groupByEndpoint(rows: DashResult[], endpoints: Endpoint[]): EndpointGroup[] {
  const groups = new Map<string, EndpointGroup>()
  for (const r of rows) {
    const id = usageKeyOf({ providerLabel: r.providerLabel, baseUrlHost: r.baseUrlHost, providerModelId: '', modelId: '' })
    let g = groups.get(id)
    if (!g) {
      g = {
        id,
        label: r.providerLabel,
        baseUrlHost: r.baseUrlHost,
        endpoint:
          r.baseUrlHost === null ? undefined : endpoints.find((e) => e.label === r.providerLabel && hostOf(e.baseUrl) === r.baseUrlHost),
        rows: [],
        lastAt: 0,
      }
      groups.set(id, g)
    }
    g.rows.push(r)
    g.lastAt = Math.max(g.lastAt, r.createdAt)
  }
  return [...groups.values()].sort((a, b) => b.lastAt - a.lastAt || a.label.localeCompare(b.label))
}

export const ORIGIN_LABEL: Record<ResultOrigin, string> = {
  browser: 'This browser',
  published: 'Published',
  scheduled: 'Scheduled',
}
