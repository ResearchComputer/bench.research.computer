/**
 * Hugging Face ↔ site models. Dependency-free, like payload.ts: shared by the Worker (which verifies a
 * repository against the Hub before it is added), the browser and the tests.
 *
 * Any public repository on the Hub can become a model page here. Its catalog slug is the repository id
 * lowercased with the `/` replaced by `--` (`Qwen/Qwen3-32B` → `qwen--qwen3-32b`), so the two never collide
 * with the built-in slugs and the URL stays one path segment. The model id a *provider* expects is whatever
 * that provider calls the model — prefilled with the Hub id, editable in the endpoint form.
 */
import type { HfModelLookup, Model } from '../types'

/** A repository id as typed on the Hub: `org/model`, or a root-level `model`. */
export const HF_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/
export const MAX_HF_ID_LENGTH = 160
/** Catalog slugs on this site, built-in (`glm-5-2`) and Hub-derived (`qwen--qwen3-32b`) alike. */
export const MODEL_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,119}$/

export function isHfId(v: unknown): v is string {
  return typeof v === 'string' && v.length <= MAX_HF_ID_LENGTH && HF_ID_RE.test(v)
}

/** `Qwen/Qwen3-32B` → `qwen--qwen3-32b`. Only the first `/` is replaced (the Hub allows none in the name). */
export function hfIdToSlug(hfId: string): string {
  return hfId.toLowerCase().replace('/', '--')
}

/** `qwen--qwen3-32b` → `qwen/qwen3-32b` (lowercase — the Hub resolves ids case-insensitively); `null` for other slugs. */
export function slugToHfId(slug: string): string | null {
  const i = slug.indexOf('--')
  if (i < 0 || i === slug.length - 2) return null
  return `${slug.slice(0, i)}/${slug.slice(i + 2)}`
}

/** `Qwen/Qwen3-32B` → `Qwen`; a root-level `gpt2` → `huggingface`. */
export function hfCreatorOf(hfId: string): string {
  const org = hfId.split('/')[0]
  return org && org !== hfId ? org : 'huggingface'
}

// ---- Hub API → the site's model shape ---------------------------------------------

/** Pipelines that answer a text prompt with generated text, i.e. that this benchmark can measure. */
export const TEXT_PIPELINES: ReadonlySet<string> = new Set(['text-generation', 'image-text-to-text', 'any-to-any', 'text2text-generation', 'text-to-text'])

const PIPELINE_LABELS: Record<string, string> = {
  'text-generation': 'Text Generation',
  'image-text-to-text': 'Image · Text → Text',
  'any-to-any': 'Any-to-Any',
  'text2text-generation': 'Text-to-Text',
  'text-to-text': 'Text-to-Text',
}

/** The licence tags worth showing as a model tag; anything else is left out rather than shown as a slug. */
const LICENSE_LABELS: Record<string, string> = {
  'apache-2.0': 'Apache-2.0',
  mit: 'MIT',
  bsd: 'BSD',
  'bsd-3-clause': 'BSD-3-Clause',
  'cc-by-4.0': 'CC-BY-4.0',
  'cc-by-nc-4.0': 'CC-BY-NC-4.0',
  'cc-by-nc-nd-4.0': 'CC-BY-NC-ND-4.0',
  'openrail++': 'OpenRAIL++',
  'llama3.1': 'Llama 3.1 Community',
  'llama3.2': 'Llama 3.2 Community',
  llama4: 'Llama 4 Community',
  gemma: 'Gemma Terms',
  'qwen-research': 'Qwen Research',
  'qwen-license': 'Qwen License',
  other: 'Custom licence',
}

export type HfMapErrorCode = 'INVALID_HF_ID' | 'MODEL_NOT_FOUND' | 'UNSUPPORTED_PIPELINE'

export class HfMapError extends Error {
  readonly code: HfMapErrorCode

  constructor(code: HfMapErrorCode, message: string) {
    super(message)
    this.name = 'HfMapError'
    this.code = code
  }
}

/** The fields of a Hub repository this site keeps — the pure part of a lookup, before it is stored. */
export interface HfModelFields {
  hfId: string
  hfSha: string | null
  name: string
  creator: string
  description: string
  providerModelId: string
  tags: string[]
  pipelineTag: string | null
  downloads: number
  likes: number
  gated: boolean
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null)
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)

/**
 * Maps `GET https://huggingface.co/api/models/<id>` JSON to the site's model fields. `id` is the canonical
 * repository id (the Hub redirects other casings to it), so the stored `hfId` keeps the original case.
 * Throws HfMapError for a non-text pipeline; `pipeline_tag: null` (unknown architecture) is accepted.
 */
export function mapHfModel(api: unknown): HfModelFields {
  if (!api || typeof api !== 'object') throw new HfMapError('MODEL_NOT_FOUND', 'The Hub returned no such repository.')
  const a = api as Record<string, unknown>
  const hfId = str(a.modelId ?? a.id, MAX_HF_ID_LENGTH)
  if (!hfId || !isHfId(hfId)) throw new HfMapError('MODEL_NOT_FOUND', 'The Hub returned no such repository.')
  const pipelineTag = str(a.pipeline_tag, 64)
  if (pipelineTag && !TEXT_PIPELINES.has(pipelineTag)) {
    throw new HfMapError('UNSUPPORTED_PIPELINE', `"${hfId}" is a ${pipelineTag.replace(/-/g, ' ')} model on the Hub; only models that answer a text prompt can be benchmarked.`)
  }
  const cardName = str((a.cardData as Record<string, unknown> | undefined)?.name, 60)
  const name = cardName ?? hfId.slice(hfId.indexOf('/') + 1)
  const creator = str(a.author, 60) ?? hfCreatorOf(hfId)
  const tags = Array.isArray(a.tags) ? a.tags.filter((t): t is string => typeof t === 'string') : []
  const gated = a.gated === true || a.gated === 'auto' || a.gated === 'manual'
  const license = tags.find((t) => t.startsWith('license:'))?.slice('license:'.length)
  const modelTags = [
    ...(pipelineTag ? [PIPELINE_LABELS[pipelineTag] ?? pipelineTag] : []),
    ...(tags.includes('conversational') ? ['Conversational'] : []),
    ...(license && LICENSE_LABELS[license] ? [LICENSE_LABELS[license]] : []),
  ]
  const description = `${name} by ${creator}, from the Hugging Face Hub (${hfId}). Benchmark it on any provider that serves it — Hugging Face Inference, Together, DeepInfra, Fireworks, OpenRouter or your own vLLM — with the model id that provider uses.${gated ? ' Gated on the Hub: run it where you have access.' : ''}`
  return {
    hfId,
    hfSha: str(a.sha, 64),
    name,
    creator,
    description,
    providerModelId: hfId,
    tags: modelTags,
    pipelineTag,
    downloads: count(a.downloads),
    likes: count(a.likes),
    gated,
  }
}

/** Context window from a `config.json`: the usual keys, top level or under `text_config` (multimodal models). */
export function contextWindowOf(config: unknown): number | null {
  if (!config || typeof config !== 'object') return null
  const c = config as Record<string, unknown>
  const text = (c.text_config && typeof c.text_config === 'object' ? c.text_config : {}) as Record<string, unknown>
  const keys = ['max_position_embeddings', 'n_positions', 'max_seq_len', 'max_sequence_length']
  for (const source of [c, text]) {
    for (const key of keys) {
      const v = source[key]
      if (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100_000_000) return v
    }
  }
  return null
}

/** Lookup view for the browser: the mapped fields plus the slug they would get on this site. */
export function toHfLookup(fields: HfModelFields, contextWindow: number | null, existing?: Model): HfModelLookup {
  const { hfSha: _sha, ...rest } = fields
  const lookup: HfModelLookup = { ...rest, contextWindow, slug: hfIdToSlug(fields.hfId) }
  if (existing) lookup.existing = existing
  return lookup
}
