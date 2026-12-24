import type { BenchmarkResult, Endpoint, Sample, TaskId } from '../types'
import { getAdapter } from './protocols'
import { HttpError, rateLimitDelayMs } from './http'
import { median } from './stats'

export interface Task {
  id: TaskId
  label: string
  prompt: string
  maxTokens: number
}

/**
 * Two fixed tasks, mirroring common provider-benchmark methodology:
 *  - ttft:  tiny prompt + tiny answer → isolates queueing + prefill + first decode step
 *  - speed: ~300-word answer         → measures sustained decode throughput
 */
export const TASKS: Record<TaskId, Task> = {
  ttft: {
    id: 'ttft',
    label: 'Time to first token',
    prompt: 'Reply with exactly these five words: The quick brown fox jumps.',
    maxTokens: 32,
  },
  speed: {
    id: 'speed',
    label: 'Output speed',
    prompt:
      'Write a clear, well-organized explanation of how a transformer neural network processes a ' +
      'sequence of tokens. Cover token embeddings, self-attention, feed-forward layers, stacking, ' +
      'and the final output projection. Use roughly 300 words.',
    maxTokens: 512,
  },
}

export interface Progress {
  task: TaskId
  rep: number
  reps: number
  /** Warmup requests are executed but not recorded. */
  warmup: boolean
  done: boolean
  startedAt: number
  samples: Sample[]
}

export interface BenchmarkOptions {
  catalogModelId: string
  reps?: number
  warmup?: boolean
  signal?: AbortSignal
  onProgress?: (p: Progress) => void
  onToken?: (text: string) => void
  /** Overrides the auto-detected browser/OS label (e.g. "CLI · Linux x64 · node 22" from the CLI). */
  client?: string
  /**
   * Space request starts at least this far apart — pace a run under a provider's per-minute limit (the CLI's --rpm).
   * Holds across consecutive runs in this process (the CLI's endpoints), since a limit holds across them too.
   */
  minIntervalMs?: number
  /** A 429 came back; the request is retried once the provider's delay has passed (see MAX_RATE_LIMIT_RETRIES). */
  onRateLimited?: (info: { attempt: number; waitMs: number }) => void
  /** The connection failed before anything was measured (refused, reset, cut mid-stream); the request is tried again. */
  onRetry?: (info: { attempt: number; waitMs: number; reason: string }) => void
}

/** A 429 is retried at most this many times per request, after the provider's Retry-After (or a default). */
export const MAX_RATE_LIMIT_RETRIES = 3
/** A connection that was refused, reset or cut mid-stream: retried this often, this many milliseconds apart. */
export const MAX_TRANSIENT_RETRIES = 2
export const TRANSIENT_RETRY_MS = 5_000

/** Why a failed request may simply be tried again, or null when the failure is the request's own (404, 401, a bad body…). */
export function transientFailure(err: unknown): { maxRetries: number; retryAfterMs?: number } | null {
  if (err instanceof HttpError && err.status === 429) return { maxRetries: MAX_RATE_LIMIT_RETRIES, retryAfterMs: rateLimitDelayMs(err) }
  if (err instanceof HttpError) return null
  const message = err instanceof Error ? `${err.name} ${err.message}` : String(err)
  if (/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|socket hang up|stream ended|SocketTimeout|other side closed/i.test(message))
    return { maxRetries: MAX_TRANSIENT_RETRIES }
  return null
}

const abortError = () => {
  const e = new Error('Cancelled.')
  e.name = 'AbortError'
  return e
}

/** A sleep that ends early (with an AbortError) when the run is cancelled. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Start time of the next request under pacing (Date.now() based; see BenchmarkOptions.minIntervalMs). */
let nextRequestAt = 0
async function pace(opts: BenchmarkOptions): Promise<void> {
  if (!opts.minIntervalMs) return
  const wait = nextRequestAt - Date.now()
  if (wait > 0) await abortableSleep(wait, opts.signal)
  nextRequestAt = Date.now() + opts.minIntervalMs
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(text.length / 4))
}

export function clientSummary(): string {
  if (typeof navigator === 'undefined') return 'CLI'
  const ua = navigator.userAgent
  const browser =
    /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) && !/Chrom/.test(ua) ? 'Safari'
    : /Firefox\//.test(ua) ? 'Firefox'
    : 'Browser'
  const os =
    /Windows/.test(ua) ? 'Windows'
    : /Mac OS X/.test(ua) ? 'macOS'
    : /Android/.test(ua) ? 'Android'
    : /iPhone|iPad/.test(ua) ? 'iOS'
    : /Linux/.test(ua) ? 'Linux'
    : ''
  return [browser, os].filter(Boolean).join(' · ')
}

/**
 * Runs the benchmark against a user-supplied endpoint from the browser.
 * Sequence: optional warmup → reps × TTFT task → reps × speed task.
 */
export async function runBenchmark(endpoint: Endpoint, opts: BenchmarkOptions): Promise<BenchmarkResult> {
  const adapter = getAdapter(endpoint.protocol)
  const reps = Math.max(1, Math.min(10, opts.reps ?? 3))
  const samples: Sample[] = []

  const execOnce = async (task: TaskId, rep: number, record: boolean): Promise<void> => {
    const t = TASKS[task]
    opts.onProgress?.({ task, rep, reps, warmup: !record, done: false, startedAt: performance.now(), samples })

    let res: Awaited<ReturnType<typeof adapter.run>>
    let started = 0
    let firstTokenAt: number | null = null
    let text = ''
    for (let attempt = 1; ; attempt++) {
      await pace(opts)
      firstTokenAt = null
      text = ''
      started = performance.now()
      try {
        res = await adapter.run(
          { baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey },
          {
            model: endpoint.modelId,
            prompt: t.prompt,
            maxTokens: t.maxTokens,
            signal: opts.signal,
            onToken: (chunk) => {
              if (firstTokenAt === null) firstTokenAt = performance.now()
              text += chunk
              opts.onToken?.(chunk)
            },
          },
        )
        break
      } catch (err) {
        // A 429 — or a connection that never got going — answers before anything was generated, so the clock simply
        // starts again with the retried request.
        const transient = transientFailure(err)
        if (!transient || attempt > transient.maxRetries) throw err
        const waitMs = transient.retryAfterMs ?? TRANSIENT_RETRY_MS
        if (transient.retryAfterMs !== undefined) opts.onRateLimited?.({ attempt, waitMs })
        else opts.onRetry?.({ attempt, waitMs, reason: err instanceof Error ? err.message : String(err) })
        await abortableSleep(waitMs, opts.signal)
      }
    }

    const ended = performance.now()
    if (firstTokenAt === null) firstTokenAt = ended
    const ttftMs = firstTokenAt - started
    const totalMs = ended - started
    const outputTokens = res.outputTokens ?? estimateTokens(text)
    const genSec = Math.max(0.001, (totalMs - ttftMs) / 1000)

    if (record) {
      samples.push({
        task,
        rep,
        ttftMs,
        totalMs,
        outputTokens,
        promptTokens: res.promptTokens,
        tokensPerSec: outputTokens / genSec,
      })
    }
    opts.onProgress?.({ task, rep, reps, warmup: !record, done: true, startedAt: started, samples })
  }

  if (opts.warmup !== false) await execOnce('ttft', 0, false)
  for (let r = 1; r <= reps; r++) await execOnce('ttft', r, true)
  for (let r = 1; r <= reps; r++) await execOnce('speed', r, true)

  const ttft = samples.filter((s) => s.task === 'ttft')
  const speed = samples.filter((s) => s.task === 'speed')

  return {
    id: uid(),
    endpointId: endpoint.id,
    modelId: opts.catalogModelId,
    providerModelId: endpoint.modelId,
    createdAt: Date.now(),
    ttftMs: median(ttft.map((s) => s.ttftMs)),
    tokensPerSec: median(speed.map((s) => s.tokensPerSec)),
    latencyMs: median(speed.map((s) => s.totalMs)),
    samples,
    reps,
    client: opts.client ?? clientSummary(),
  }
}

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
