export type Protocol = 'openai' | 'anthropic' | 'gemini'

/** A model on the site. `id` is the URL slug used in /models/:id/providers. */
export interface Model {
  id: string
  name: string
  creator: string
  description: string
  /** Default model id that providers expose for this model (prefilled in the endpoint form). */
  providerModelId: string
  /** Tokens; `null` when unknown (models added from Hugging Face whose config does not say). */
  contextWindow: number | null
  maxOutputTokens: number | null
  tags: string[]
  /** `catalog` = built into the site (src/data/catalog.ts); `huggingface` = a visitor added it from a Hub repository. */
  origin: 'catalog' | 'huggingface'
  /** Hugging Face repository id (`org/model`) for `origin: 'huggingface'`. */
  hfId?: string
}

/** What `POST /api/models/lookup` returns: a Hugging Face repository, mapped to the site's model shape, before it is added. */
export interface HfModelLookup {
  /** Repository id as the Hub canonicalises it (original case). */
  hfId: string
  name: string
  creator: string
  description: string
  providerModelId: string
  contextWindow: number | null
  tags: string[]
  /** Hub pipeline tag, e.g. `text-generation`. */
  pipelineTag: string | null
  downloads: number
  likes: number
  gated: boolean
  /** The slug the model gets on this site. */
  slug: string
  /** Set when that slug is already on the site. */
 existing?: Model
}

/**
 * A provider directory entry: the official endpoint serving a model. The site holds no provider keys, so an entry
 * carries no measurements of its own — on a model page it shows the latest *public scheduled run* against exactly
 * this host and model id (src/lib/directory.ts), executed by the Worker with a signed-in user's key.
 */
export interface ReferenceProvider {
  id: string
  modelId: string
  name: string
  url?: string
  /** Quick-fill preset (src/data/presets.ts) whose protocol + base URL define the official endpoint. */
  presetId: string
  /** Model id as this provider exposes it, when it differs from the model's default. */
  providerModelId?: string
  /** Listed prices per million tokens, when verified. `null` hides the price column. */
  priceInPerM: number | null
  priceOutPerM: number | null
  contextWindow: number
}

/**
 * A user-supplied provider endpoint — a connection (base URL + key) that may serve any number of models, entered
 * once and reused from any model page. Stored only in the browser's localStorage.
 */
export interface Endpoint {
  id: string
  label: string
  protocol: Protocol
  baseUrl: string
  apiKey: string
  /**
   * Model id sent to this provider when the endpoint was entered (or, for a run, the id that run sends — see
   * `endpointFor`). Prefer `modelIds[model.id]` through `providerModelIdFor` (src/lib/endpoints.ts).
   */
  modelId: string
  /**
   * Model id sent to this provider per site model, remembered from how it was entered or last run against that
   * model. Absent on records saved before endpoints were reusable; those use `modelId` for every model.
   */
  modelIds?: Record<string, string>
  createdAt: number
}

export type TaskId = 'ttft' | 'speed'

export interface Sample {
  task: TaskId
  rep: number
  ttftMs: number
  totalMs: number
  outputTokens: number
  promptTokens: number | null
  tokensPerSec: number
}

export interface BenchmarkResult {
  id: string
  endpointId: string
  /** Catalog model id this result was measured against. */
  modelId: string
  providerModelId: string
  createdAt: number
  /** Median time to first token over the short-prompt task (ms). */
  ttftMs: number
  /** Median output tokens/second over the long-generation task. */
  tokensPerSec: number
  /** Median total time to complete the long-generation task (ms). */
  latencyMs: number
  samples: Sample[]
  reps: number
  client: string
  /** Id of the copy published to bench.research.computer, once the user uploads it. */
  remoteId?: string
}

/** Payload accepted by `POST /api/models/:modelId/results`. Aggregates are recomputed server-side. */
export interface PublishPayload {
  modelId: string
  providerLabel: string
  protocol: Protocol
  /** Hostname (with optional port) of the endpoint — the full URL and API key never leave the browser. */
  baseUrlHost: string | null
  providerModelId: string
  reps: number
  samples: Sample[]
  client: string | null
}

/** A benchmark result published to bench.research.computer (stored in Cloudflare D1). */
export interface CommunityResult {
  id: string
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
  /** ISO country code of the publisher's Cloudflare colo at publish time. */
  region: string | null
  /** `private` rows come from one of the viewer's own schedules that does not share; nobody else receives them. */
  visibility: 'public' | 'private'
  /** `scheduled` = measured by the Worker from one of a user's schedules (server-set; a publish body cannot claim it). */
  source: 'publish' | 'scheduled'
  /** Stable, non-reversible public label of the publisher, e.g. "3fa9c1d2". */
  userTag: string
  createdAt: number
  /** True when the current visitor is the publisher. */
  mine: boolean
}

/** What the "Schedule recurring runs" dialog is opened for (src/components/AutomationsPage.tsx). */
export type ScheduleTarget =
  /** A saved endpoint — its stored key is reused. */
  | { kind: 'endpoint'; endpoint: Endpoint }
  /** A directory entry — protocol, URL and model id are the site's, the visitor supplies the key, public by default. */
  | { kind: 'directory'; ref: ReferenceProvider }
  /** Nothing preselected (Automations page) — the dialog collects the endpoint itself. */
  | { kind: 'custom' }

export type TableRow =
  | {
      kind: 'reference'
      ref: ReferenceProvider
      /** Public scheduled runs against the official endpoint, newest first (the first one is what the row shows). */
      measurements: CommunityResult[]
      /** The viewer's own schedules aimed at this entry, oldest first. */
      mine: Schedule[]
    }
  | { kind: 'measured'; endpoint: Endpoint; result: BenchmarkResult }
  | { kind: 'community'; result: CommunityResult }

/** Body for `POST /api/schedules` — what the "Schedule" dialog collects. */
export interface ScheduleDraft {
  label: string
  protocol: Protocol
  baseUrl: string
  /** Model id as the provider names it. */
  modelId: string
  /** Catalog slug. */
  catalogModelId: string
  apiKey: string
  reps: number
  /** 5-field cron expression (UTC). */
  cron: string
  /** IANA zone of this browser, for display on other devices. */
  timezone: string | null
  /** true → results are published to the leaderboard; false → stored privately for the owner. */
  share: boolean
  /** Must be literally true: the OK to store the key encrypted on the server. */
  consent: true
}

/** A recurring run configured on the site (never carries the key or the full URL). */
export interface Schedule {
  id: string
  label: string
  protocol: Protocol
  baseUrlHost: string | null
  /** Catalog model id. */
  modelId: string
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
  /** Newest-last history (aggregates only). */
  runs: ScheduleRun[]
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

export type SchedulePatch = { label?: string; enabled?: boolean; cron?: string; reps?: number; share?: boolean }

export interface EndpointDraft {
  label: string
  protocol: Protocol
  baseUrl: string
  apiKey: string
  modelId: string
}
