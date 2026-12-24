/** Typed client for the Worker's `/api/*` surface. Same-origin, cookie-authenticated. */
import type { AuthUser } from './auth'
import type { CommunityResult, HfModelLookup, Model, PublishPayload, Schedule, ScheduleDraft, SchedulePatch } from '../types'
import type { ServerUsageRow, UsageDelta, UsageKey } from './usage'

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly field?: string

  constructor(status: number, code: string, message: string, field?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.field = field
  }
}

export interface ModelSummary {
  count: number
  bestTokensPerSecond: number | null
  latest: number | null
}

/** A publish token for the CLI (`brc_pub_…`) — the secret itself is only returned once, on creation. */
export interface PublishToken {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

async function request<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach bench.research.computer. Check your connection.')
  }
  const isJson = (res.headers.get('content-type') ?? '').includes('json')
  const data: unknown = isJson ? await res.json().catch(() => null) : null
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; field?: string } } | null)?.error
    throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? `Request failed (${res.status}).`, err?.field)
  }
  return data as T
}

function modelResultsPath(modelId: string): string {
  return `/api/models/${encodeURIComponent(modelId)}/results`
}

export interface Health {
  ok: boolean
  results: number | null
  authConfigured: boolean
  /** False when the Worker lacks BENCH_ENCRYPTION_KEY — scheduled runs are disabled then. */
  schedulesConfigured: boolean
  region: string | null
}

export const api = {
  me: () => request<{ user: AuthUser | null }>('GET', '/api/me'),
  signOut: () => request<{ ok: true }>('POST', '/api/auth/sign-out'),
  health: () => request<Health>('GET', '/api/health'),
  schedules: () => request<{ schedules: Schedule[]; configured: boolean }>('GET', '/api/schedules'),
  createSchedule: (draft: ScheduleDraft) => request<{ schedule: Schedule }>('POST', '/api/schedules', draft),
  updateSchedule: (id: string, patch: SchedulePatch) =>
    request<{ schedule: Schedule }>('PATCH', `/api/schedules/${encodeURIComponent(id)}`, patch),
  deleteSchedule: (id: string) => request<{ ok: true }>('DELETE', `/api/schedules/${encodeURIComponent(id)}`),
  /** 202: the run happens in the background; poll `schedules()` for `lastRunAt`. */
  runSchedule: (id: string) => request<{ ok: true; started: true }>('POST', `/api/schedules/${encodeURIComponent(id)}/run`),
  results: (modelId: string) => request<{ results: CommunityResult[] }>('GET', modelResultsPath(modelId)),
  /** Every published run across all models — the rankings on the index. */
  allResults: () => request<{ results: CommunityResult[] }>('GET', '/api/results'),
  /** Every run of the endpoint series a result belongs to, oldest first — the "Over time" chart. */
  history: (id: string) => request<{ results: CommunityResult[] }>('GET', `/api/results/${encodeURIComponent(id)}/history`),
  /** Everything the signed-in user has stored — published and private rows — across all models (the dashboard). */
  myResults: () => request<{ results: CommunityResult[] }>('GET', '/api/me/results'),
  /** The signed-in user's token ledger (every run the server counted: this browser's reports, other devices, schedules, the CLI). */
  usage: () => request<{ usage: ServerUsageRow[] }>('GET', '/api/me/usage'),
  /** Report runs made in this browser. `runs` may be > 1 when re-sending what failed earlier. */
  reportUsage: (report: UsageKey & UsageDelta) => request<{ usage: ServerUsageRow }>('POST', '/api/me/usage', report),
  clearUsage: () => request<{ ok: true; cleared: number }>('DELETE', '/api/me/usage'),
  publish: (modelId: string, payload: PublishPayload) =>
    request<{ result: CommunityResult; replaced: string[] }>('POST', modelResultsPath(modelId), payload),
  remove: (id: string) => request<{ ok: true }>('DELETE', `/api/results/${encodeURIComponent(id)}`),
  summary: () => request<{ models: Record<string, ModelSummary> }>('GET', '/api/results/summary'),
  /** The models visitors added from Hugging Face — the rest of the catalog next to src/data/catalog.ts. */
  models: () => request<{ models: Model[] }>('GET', '/api/models'),
  /** Verify a Hub repository and preview it (signed in): 404 `MODEL_NOT_FOUND`, 422 `UNSUPPORTED_PIPELINE`, 502 `HF_UNAVAILABLE`. */
  lookupModel: (hfId: string) => request<{ lookup: HfModelLookup }>('POST', '/api/models/lookup', { hfId }),
  /** Add a Hub repository to the site (signed in). Idempotent — `created` says whether this call did it. */
  addModel: (hfId: string) => request<{ model: Model; created: boolean }>('POST', '/api/models', { hfId }),
  tokens: () => request<{ tokens: PublishToken[] }>('GET', '/api/tokens'),
  createToken: (name: string) => request<{ token: PublishToken; secret: string }>('POST', '/api/tokens', { name }),
  revokeToken: (id: string) => request<{ ok: true }>('DELETE', `/api/tokens/${encodeURIComponent(id)}`),
}

export { hostOf, toPublishPayload } from './payload'

/** Human-readable version of an ApiError. */
export function describeApiError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'Your session has expired — sign in again.'
    // Rate limits and the Hub's answers come with their own wording from the server.
    return err.message
  }
  if (err instanceof Error && err.message) return err.message
  return 'Something went wrong.'
}
