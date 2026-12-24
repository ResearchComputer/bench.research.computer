/**
 * Provider directory ↔ stored rows. The site takes no measurements of its own; a directory row shows the latest
 * *public scheduled run* against exactly the provider's official endpoint. The match is strict on purpose — host and
 * provider model id must equal the site's preset — and only rows the server marked `source: 'scheduled'` qualify
 * (a browser publish cannot claim that), so the number under "Z.ai" was measured by the Worker against the URL the
 * site lists, with some user's key. Dependency-free, like payload.ts: used by the model page and the tests.
 */
import { PRESETS } from '../data/presets'
import type { CommunityResult, Model, Protocol, ReferenceProvider, Schedule, TableRow } from '../types'
import { hostOf } from './payload'

/** The official endpoint behind a directory entry — protocol, base URL and model id are the site's, never a visitor's. */
export interface DirectoryEndpoint {
  protocol: Protocol
  baseUrl: string
  /** Model id as the provider names it. */
  modelId: string
  /** `host:port` of baseUrl — what stored results and schedules carry instead of the URL. */
  host: string | null
}

export function directoryEndpoint(ref: ReferenceProvider, model: Model): DirectoryEndpoint | null {
  const preset = PRESETS.find((p) => p.id === ref.presetId)
  if (!preset) return null
  return { protocol: preset.protocol, baseUrl: preset.baseUrl, modelId: ref.providerModelId ?? model.providerModelId, host: hostOf(preset.baseUrl) }
}

/** Whether a stored result or schedule measured exactly this endpoint (same host, same provider model id). */
function targets(target: DirectoryEndpoint, item: { baseUrlHost: string | null; providerModelId: string }): boolean {
  return target.host !== null && item.baseUrlHost === target.host && item.providerModelId === target.modelId
}

/**
 * Public scheduled runs against this entry's official endpoint, newest first. Browser / CLI publishes never match
 * (whatever their label or host), nor do private schedules — those stay their owner's own rows.
 */
export function directoryMeasurements(ref: ReferenceProvider, model: Model, results: CommunityResult[]): CommunityResult[] {
  const target = directoryEndpoint(ref, model)
  if (!target) return []
  return results
    .filter((r) => r.source === 'scheduled' && r.visibility === 'public' && targets(target, r))
    .sort((a, b) => b.createdAt - a.createdAt)
}

/** The viewer's own schedules aimed at this entry (any visibility), oldest first. */
export function directorySchedules(ref: ReferenceProvider, model: Model, schedules: Schedule[]): Schedule[] {
  const target = directoryEndpoint(ref, model)
  if (!target) return []
  return schedules.filter((s) => s.modelId === model.id && targets(target, s)).sort((a, b) => a.createdAt - b.createdAt)
}

export interface DirectoryFold {
  /** One row per directory entry for this model. */
  rows: TableRow[]
  /** Result ids that are shown through their directory row and must not be rendered as separate community rows. */
  claimed: Set<string>
}

/** Builds the directory's table rows and tells the caller which community rows they absorb. */
export function directoryRows(model: Model, refs: ReferenceProvider[], results: CommunityResult[], mySchedules: Schedule[]): DirectoryFold {
  const rows: TableRow[] = []
  const claimed = new Set<string>()
  for (const ref of refs) {
    const measurements = directoryMeasurements(ref, model, results)
    for (const m of measurements) claimed.add(m.id)
    rows.push({ kind: 'reference', ref, measurements, mine: directorySchedules(ref, model, mySchedules) })
  }
  return { rows, claimed }
}
