import type { Model } from '../types'
import { isHfId } from './hf'

/**
 * The one site model a visitor's typed text names — by slug, by Hub id (any case; Hub ids are case-insensitive in
 * practice and the site's own lookups canonicalise them), or by exact name. Anything else is "not a model yet":
 * either a search (`suggestModels`) or a Hub repository to look up (`isHfId`).
 */
export function findModel(models: Model[], text: string): Model | undefined {
  const q = text.trim()
  if (!q) return undefined
  const lower = q.toLowerCase()
  return models.find((m) => m.id === q || m.name.toLowerCase() === lower || (m.hfId !== undefined && m.hfId.toLowerCase() === lower))
}

/**
 * Models matching a search, best first: the name starts with the text, then the name contains it, then creator /
 * slug / Hub id contain it. Case-insensitive; ties keep the catalog's order (built-ins before Hub additions).
 */
export function suggestModels(models: Model[], text: string, limit = 6): Model[] {
  const q = text.trim().toLowerCase()
  if (!q) return []
  const rank = (m: Model): number => {
    const name = m.name.toLowerCase()
    if (name.startsWith(q)) return 0
    if (name.includes(q)) return 1
    if (m.creator.toLowerCase().includes(q) || m.id.includes(q) || (m.hfId?.toLowerCase().includes(q) ?? false)) return 2
    return -1
  }
  return models
    .map((m) => ({ m, r: rank(m) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r)
    .slice(0, limit)
    .map((x) => x.m)
}

/** True when the text is shaped like a Hub repository id (`org/name`) — what the "Bench a model" dialog looks up. */
export function looksLikeHfId(text: string): boolean {
  const q = text.trim()
  return q.includes('/') && isHfId(q)
}
