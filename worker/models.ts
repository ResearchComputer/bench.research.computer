/**
 * The model registry. Everything that is not built into src/data/catalog.ts lives in D1: models visitors added
 * from the Hugging Face Hub ("Add a model" on the index page, signed in). The Worker — never the browser —
 * talks to the Hub: it verifies the repository is public and answers text prompts, maps it (src/lib/hf.ts)
 * and reads the context window from its config.json when that is public. Adding is idempotent on the Hub's
 * canonical id; rows are never edited, and only results and schedules point at them, so they are never deleted.
 * The built-in half (`MODELS`, src/data/catalog.ts) is empty in production — the suites compile fixtures into it.
 *
 * Model pages, publishes and schedules all go through `isKnownModel` / `knownModelIds`, which know both halves
 * of the catalog; the static one is still what the bundle ships.
 */
import { MODELS } from '../src/data/catalog'
import { HfMapError, contextWindowOf, hfIdToSlug, isHfId, mapHfModel, type HfModelFields } from '../src/lib/hf'
import type { Model } from '../src/types'

export interface ModelRecord {
  /** Catalog slug, e.g. `qwen--qwen3-32b`. */
  id: string
  /** Hub repository id with its original case, e.g. `Qwen/Qwen3-32B`. */
  hfId: string
  name: string
  creator: string
  description: string
  tags: string[]
  contextWindow: number | null
  pipelineTag: string | null
  hfSha: string | null
  addedBy: string
  createdAt: number
}

/** Per user, per 24 h — enough for anybody adding models by hand, too few to script the Hub into the site. */
export const MAX_ADDS_PER_DAY = 30

export class ModelError extends Error {
  readonly status: 400 | 404 | 422 | 429 | 502
  readonly code: string
  readonly field?: string

  constructor(status: 400 | 404 | 422 | 429 | 502, code: string, message: string, field?: string) {
    super(message)
    this.name = 'ModelError'
    this.status = status
    this.code = code
    this.field = field
  }
}

/** The site-facing shape. The provider model id defaults to the Hub id — providers that name it differently are handled in the endpoint form. */
export function toModel(rec: ModelRecord): Model {
  return {
    id: rec.id,
    name: rec.name,
    creator: rec.creator,
    description: rec.description,
    providerModelId: rec.hfId,
    contextWindow: rec.contextWindow,
    maxOutputTokens: null,
    tags: rec.tags,
    origin: 'huggingface',
    hfId: rec.hfId,
  }
}

type Row = {
  id: string
  hf_id: string
  name: string
  creator: string
  description: string
  tags_json: string
  context_window: number | null
  pipeline_tag: string | null
  hf_sha: string | null
  added_by: string
  created_at: number
}

function fromRow(row: Row): ModelRecord {
  let tags: string[] = []
  try {
    const parsed: unknown = JSON.parse(row.tags_json)
    if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string')
  } catch {
    /* a damaged tags list must not take the model page down */
  }
  return {
    id: row.id,
    hfId: row.hf_id,
    name: row.name,
    creator: row.creator,
    description: row.description,
    tags,
    contextWindow: row.context_window,
    pipelineTag: row.pipeline_tag,
    hfSha: row.hf_sha,
    addedBy: row.added_by,
    createdAt: row.created_at,
  }
}

const SELECT = 'SELECT id, hf_id, name, creator, description, tags_json, context_window, pipeline_tag, hf_sha, added_by, created_at FROM models'

/** Newest first. */
export async function listModels(db: D1Database): Promise<ModelRecord[]> {
  const { results } = await db.prepare(`${SELECT} ORDER BY created_at DESC, id`).all<Row>()
  return results.map(fromRow)
}

export async function getModelRecord(db: D1Database, id: string): Promise<ModelRecord | null> {
  const row = await db.prepare(`${SELECT} WHERE id = ?`).bind(id).first<Row>()
  return row ? fromRow(row) : null
}

async function findByHfId(db: D1Database, hfId: string): Promise<ModelRecord | null> {
  const row = await db.prepare(`${SELECT} WHERE hf_id = ?`).bind(hfId).first<Row>()
  return row ? fromRow(row) : null
}

export const isBuiltInModel = (id: string): boolean => MODELS.some((m) => m.id === id)

export async function isKnownModel(db: D1Database, id: string): Promise<boolean> {
  return isBuiltInModel(id) || (await getModelRecord(db, id)) !== null
}

/** Both halves of the catalog, for validators that check several ids or run in one go. */
export async function knownModelIds(db: D1Database): Promise<Set<string>> {
  const ids = new Set(MODELS.map((m) => m.id))
  for (const rec of await listModels(db)) ids.add(rec.id)
  return ids
}

// ---- Hub lookup ---------------------------------------------------------------------

export interface HubLookup {
  fields: HfModelFields
  /** From the repository's config.json; `null` when private, gated or absent. */
  contextWindow: number | null
}

export interface HubEnv {
  HF_API_BASE_URL?: string
}

const DEFAULT_HUB = 'https://huggingface.co'
const API_TIMEOUT_MS = 8_000
const CONFIG_TIMEOUT_MS = 6_000
const LOOKUP_TTL_MS = 3_600_000
const LOOKUP_CACHE_MAX = 500
const lookupCache = new Map<string, { at: number; value: HubLookup }>()

const hubBase = (env: HubEnv): string => (env.HF_API_BASE_URL?.trim() || DEFAULT_HUB).replace(/\/+$/, '')
const segment = (s: string): string => encodeURIComponent(s)
const repoPath = (hfId: string): string => {
  const i = hfId.indexOf('/')
  return i < 0 ? segment(hfId) : `${segment(hfId.slice(0, i))}/${segment(hfId.slice(i + 1))}`
}

async function fetchJson(url: string, timeoutMs: number): Promise<{ status: number; json: unknown }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'bench.research.computer' }, signal: controller.signal })
    let json: unknown = null
    try {
      json = await res.json()
    } catch {
      /* a non-JSON body is "no answer" — the status decides */
    }
    return { status: res.status, json }
  } finally {
    clearTimeout(timer)
  }
}

async function contextWindowFromConfig(base: string, hfId: string): Promise<number | null> {
  try {
    const res = await fetchJson(`${base}/${repoPath(hfId)}/raw/main/config.json`, CONFIG_TIMEOUT_MS)
    return res.status === 200 ? contextWindowOf(res.json) : null
  } catch {
    return null // best effort: the header shows "—" rather than the add failing
  }
}

/**
 * Verifies `hfId` against the Hub and maps it. The Hub answers 401 for private *and* non-existent repositories
 * (it does not reveal which), so both are reported as not found. Results are cached per isolate for an hour —
 * the lookup preview and the add that follows are two requests for the same repository.
 */
export async function lookupOnHub(env: HubEnv, hfId: string): Promise<HubLookup> {
  const trimmed = hfId.trim()
  if (!isHfId(trimmed)) {
    throw new ModelError(400, 'VALIDATION', '"hfId" must be a Hugging Face repository id, e.g. "Qwen/Qwen3-32B".', 'hfId')
  }
  const base = hubBase(env)
  const cached = lookupCache.get(trimmed)
  if (cached && Date.now() - cached.at < LOOKUP_TTL_MS) return cached.value

  let api: { status: number; json: unknown }
  try {
    api = await fetchJson(`${base}/api/models/${repoPath(trimmed)}`, API_TIMEOUT_MS)
  } catch (err) {
    const why = err instanceof Error && err.name === 'AbortError' ? 'timed out' : 'is unreachable'
    throw new ModelError(502, 'HF_UNAVAILABLE', `huggingface.co ${why}. Please try again in a moment.`)
  }
  // The Hub redirects other casings to the canonical id and fetch follows; `modelId` in the body is canonical.
  if (api.status === 401 || api.status === 404) {
    throw new ModelError(404, 'MODEL_NOT_FOUND', `No public model named "${trimmed}" on huggingface.co. Check the id — private repositories cannot be added.`)
  }
  if (api.status === 429) throw new ModelError(502, 'HF_UNAVAILABLE', 'huggingface.co is rate-limiting this site. Please try again in a minute.')
  if (api.status < 200 || api.status >= 300) throw new ModelError(502, 'HF_UNAVAILABLE', `huggingface.co answered ${api.status}. Please try again in a moment.`)

  let fields: HfModelFields
  try {
    fields = mapHfModel(api.json)
  } catch (err) {
    if (err instanceof HfMapError) throw new ModelError(err.code === 'UNSUPPORTED_PIPELINE' ? 422 : 404, err.code, err.message)
    throw err
  }
  const contextWindow = fields.gated ? null : await contextWindowFromConfig(base, fields.hfId)
  const value: HubLookup = { fields, contextWindow }
  if (lookupCache.size >= LOOKUP_CACHE_MAX) lookupCache.clear()
  lookupCache.set(trimmed, { at: Date.now(), value })
  return value
}

/**
 * Adds a Hub repository to the registry. Returns the existing row when the repository is already on the site
 * (`created: false`), so the UI can simply navigate to it.
 */
export async function addModel(db: D1Database, env: HubEnv, hfId: string, userId: string): Promise<{ record: ModelRecord; created: boolean }> {
  const { fields, contextWindow } = await lookupOnHub(env, hfId)
  const id = hfIdToSlug(fields.hfId)
  const existing = (await getModelRecord(db, id)) ?? (await findByHfId(db, fields.hfId))
  if (existing) return { record: existing, created: false }

  const now = Date.now()
  const day = await db.prepare('SELECT COUNT(*) AS count FROM models WHERE added_by = ? AND created_at > ?').bind(userId, now - 86_400_000).first<{ count: number }>()
  const addedToday = day?.count ?? 0
  if (addedToday >= MAX_ADDS_PER_DAY) {
    throw new ModelError(429, 'RATE_LIMITED', `You have added ${addedToday} models in the last 24 hours. Please come back tomorrow.`)
  }

  const record: ModelRecord = {
    id,
    hfId: fields.hfId,
    name: fields.name,
    creator: fields.creator,
    description: fields.description,
    tags: fields.tags,
    contextWindow,
    pipelineTag: fields.pipelineTag,
    hfSha: fields.hfSha,
    addedBy: userId,
    createdAt: now,
  }
  try {
    await db
      .prepare('INSERT INTO models (id, hf_id, name, creator, description, tags_json, context_window, pipeline_tag, hf_sha, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(record.id, record.hfId, record.name, record.creator, record.description, JSON.stringify(record.tags), record.contextWindow, record.pipelineTag, record.hfSha, record.addedBy, record.createdAt)
      .run()
  } catch (err) {
    // Two visitors adding the same repository at once: the unique index settles it, and both get the row.
    const raced = await getModelRecord(db, id)
    if (!raced) throw err
    return { record: raced, created: false }
  }
  return { record, created: true }
}
