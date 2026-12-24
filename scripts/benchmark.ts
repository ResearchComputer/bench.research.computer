#!/usr/bin/env -S npx tsx
/**
 * bench CLI — the *same* measurement code the site runs in the browser, executed from Node.
 * Runnable by hand or from any scheduler:
 *
 *   # one endpoint, print only
 *   npx tsx scripts/benchmark.ts --endpoint https://api.z.ai/api/paas/v4 --model glm-5.2 \
 *       --label "Z.ai" --api-key-env ZAI_API_KEY --reps 3
 *
 *   # many endpoints from a config, publish to the site with a publish token
 *   npx tsx scripts/benchmark.ts --config bench.config.json --publish --token-env BENCH_PUBLISH_TOKEN
 *
 * API keys are read from the environment (`--api-key-env` / `apiKeyEnv`), never from the command
 * line, so they stay out of process lists and shell history. Exit code 1 if any endpoint fails to
 * run or publish; endpoints whose key variable is unset are *skipped* in config mode (so a nightly
 * job does not fail because one provider's secret is missing).
 *
 * Which model a result belongs to (`catalogModelId`) must be on the site — a model somebody added from
 * Hugging Face (the Worker's registry, `GET /api/models`, fetched when publishing). A Hugging Face id given as `--model` — say
 * `Qwen/Qwen3-32B`, as OpenRouter or HF Inference spell it — maps to its page by itself.
 *
 * Needs Node 18+ (global fetch + streaming bodies).
 */
import { existsSync, readFileSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { runBenchmark, type Progress, MAX_RATE_LIMIT_RETRIES, MAX_TRANSIENT_RETRIES } from '../src/lib/benchmark'
import { toPublishPayload } from '../src/lib/payload'

import { MODEL_SLUG_RE, hfIdToSlug, isHfId, slugToHfId } from '../src/lib/hf'
import type { BenchmarkResult, Endpoint, Model, Protocol } from '../src/types'

const DEFAULT_SITE = 'https://bench.research.computer'

interface EndpointSpec {
  label: string
  protocol: Protocol
  baseUrl: string
  /** Model id as the provider names it. */
  modelId: string
  /** Catalog slug on the site (defaults to modelId when that is a known slug; required to publish). */
  catalogModelId?: string
  /** Name of the environment variable holding the API key (or "none" for key-less local servers). */
  apiKeyEnv: string
  reps?: number
  warmup?: boolean
}

interface Config {
  reps?: number
  warmup?: boolean
  /** Pace every endpoint to at most this many requests a minute (see --rpm). */
  rpm?: number
  /** Seconds between endpoints (see --pause). */
  pause?: number
  endpoints: EndpointSpec[]
}

interface Flags {
  endpoint?: string
  model?: string
  protocol?: string
  label?: string
  catalogModel?: string
  apiKeyEnv?: string
  reps?: number
  warmup: boolean
  config?: string
  publish?: string
  tokenEnv?: string
  /** Cap the request rate: at most this many requests a minute, across all endpoints (providers with a per-minute limit). */
  rpm?: number
  /** Seconds to wait between endpoints (one finishes, the next starts after the pause). */
  pause?: number
  json: boolean
  verbose: boolean
  help: boolean
}

const PROTOCOLS = new Set<Protocol>(['openai', 'anthropic', 'gemini'])
const USAGE = `Usage:
  npx tsx scripts/benchmark.ts --endpoint <baseUrl> --model <providerModelId> --protocol openai|anthropic|gemini
      [--label <name>] [--catalog-model <slug>] [--api-key-env <VAR>] [--reps 1-10] [--no-warmup] [--rpm N] [--pause <sec>]
      [--publish[=<siteUrl>]] [--token-env <VAR>] [--json] [--verbose]
  npx tsx scripts/benchmark.ts --config <bench.config.json> [--publish[=<siteUrl>]] [--token-env <VAR>] [--json] [--verbose] [--reps N] [--rpm N] [--pause <sec>]

${DEFAULT_SITE} is the default --publish target. Without --publish nothing leaves the machine.
--catalog-model is the model page on the site (its id, e.g. qwen--qwen3-32b — shown on the model's page). It can
be left out when --model is itself a model on the site or a Hub repository id
(Qwen/Qwen3-32B). Publishing needs the model's page on the site: one that does not exist yet is created on the way
when the model is a public Hugging Face repository (the site verifies it, as "Bench a model" does).
--rpm N keeps the run under N requests a minute (a provider with a per-minute limit, such as a gateway answering the
16th request with 429); a 429 is retried on its own as well, after the provider's Retry-After, up to 3 times.
--pause <sec> waits that long between endpoints (one finishes, the next starts after the pause); Ctrl-C ends the wait.`

function parseFlags(argv: string[]): Flags {
  const f: Flags = { warmup: true, json: false, verbose: false, help: false }
  const takes = new Set(['endpoint', 'model', 'protocol', 'label', 'catalog-model', 'api-key-env', 'reps', 'config', 'token-env', 'rpm', 'pause'])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const eq = a.indexOf('=')
    const key = (eq === -1 ? a : a.slice(0, eq)).replace(/^--/, '')
    const inline = eq === -1 ? undefined : a.slice(eq + 1)
    if (key === 'help' || key === 'h') f.help = true
    else if (key === 'json') f.json = true
    else if (key === 'verbose' || key === 'v') f.verbose = true
    else if (key === 'no-warmup') f.warmup = false
    else if (key === 'publish') {
      // `--publish`, `--publish=<url>` or `--publish <url>` (a bare value that is not another flag).
      if (inline !== undefined) f.publish = inline
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('-')) f.publish = argv[++i]!
      else f.publish = DEFAULT_SITE
    }
    else if (takes.has(key)) {
      const v = inline ?? argv[++i]
      if (v === undefined) fail(`--${key} needs a value`)
      if (key === 'endpoint') f.endpoint = v
      else if (key === 'model') f.model = v
      else if (key === 'protocol') f.protocol = v
      else if (key === 'label') f.label = v
      else if (key === 'catalog-model') f.catalogModel = v
      else if (key === 'api-key-env') f.apiKeyEnv = v
      else if (key === 'reps') f.reps = Number(v)
      else if (key === 'config') f.config = v
      else if (key === 'token-env') f.tokenEnv = v
      else if (key === 'rpm') f.rpm = Number(v)
      else if (key === 'pause') f.pause = Number(v)
    } else fail(`Unknown flag: ${a}`)
  }
  return f
}

function fail(message: string): never {
  console.error(`error: ${message}\n\n${USAGE}`)
  process.exit(2)
}

const out = (line = '') => process.stdout.write(line + '\n')
const warn = (line: string) => process.stderr.write(`warning: ${line}\n`)

/** The pause between endpoints (see --pause): Ctrl-C ends it together with the run. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('interrupted during the pause'))
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('interrupted during the pause'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

/** Where the numbers came from — shown in the UI next to browser results ("Chrome · macOS"). */
export function clientLabel(): string {
  const osName = platform()
  const osLabel = osName === 'win32' ? 'Windows' : osName === 'darwin' ? 'macOS' : 'Linux'
  return `CLI · ${osLabel} ${arch()} · node ${process.versions.node}`
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

/**
 * The models a result may be published under, as the site lists them (GET /api/models — models visitors added from
 * Hugging Face; the site ships none built in). `null` = measure only: nothing is published and no site is asked.
 */
async function knownModels(site: string | null): Promise<Set<string> | null> {
  if (!site) return null
  const ids = new Set<string>()
  let listed: { models?: Model[] }
  try {
    const res = await fetch(`${site.replace(/\/$/, '')}/api/models`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    listed = (await res.json()) as { models?: Model[] }
  } catch (err) {
    fail(`could not read the site's model list (${site}/api/models): ${err instanceof Error ? err.message : String(err)}`)
  }
  for (const m of listed?.models ?? []) ids.add(m.id)
  return ids
}

function validateSpec(spec: EndpointSpec, i: number, known: Set<string> | null): void {
  const where = `endpoints[${i}]${spec.label ? ` (${spec.label})` : ''}`
  if (!spec.label || typeof spec.label !== 'string') fail(`${where}: "label" is required`)
  if (!PROTOCOLS.has(spec.protocol)) fail(`${where}: "protocol" must be one of openai, anthropic, gemini`)
  try {
    new URL(spec.baseUrl)
  } catch {
    fail(`${where}: "baseUrl" must be an absolute URL (got "${spec.baseUrl}")`)
  }
  if (!spec.modelId) fail(`${where}: "modelId" is required`)
  if (!spec.apiKeyEnv) fail(`${where}: "apiKeyEnv" is required (use "none" for a local server without auth)`)
  // Without "catalogModelId": the provider's model id works when it is itself a model on the site, or when it is a
  // Hugging Face repository id (as OpenRouter, HF Inference, Together… spell it) — that maps to the page by itself.
  const asSlug = isHfId(spec.modelId) && spec.modelId.includes('/') ? hfIdToSlug(spec.modelId) : spec.modelId
  // Without --publish no site is asked, so only the second rule can apply.
  const derived = known ? known.has(asSlug) || asSlug !== spec.modelId : asSlug !== spec.modelId
  const slug = spec.catalogModelId ?? (derived ? asSlug : undefined)
  if (!slug || !MODEL_SLUG_RE.test(slug)) {
    fail(`${where}: "catalogModelId" is needed because modelId "${spec.modelId}" is neither a model on the site nor a Hugging Face repository id.`)
  }
  if (known && !known.has(slug)) {
    const hfId = slugToHfId(slug)
    if (!hfId) {
      fail(
        `${where}: catalogModelId "${slug}" is not on the site, and from here only a Hugging Face repository id (org--name) ` +
          `can be given a page — "Bench a model" on the site does it for anything else, or benchmark without --publish.`,
      )
    }
    pagesToCreate.set(slug, hfId)
  }
  spec.catalogModelId = slug
}

/** Pages that do not exist on the site yet but are public Hub repositories: created before the run, see ensurePage. */
const pagesToCreate = new Map<string, string>()

/**
 * Gives a Hub repository its page on the site through the publish token — the Worker verifies it on the Hub exactly as
 * "Bench a model" does. Returns the page (its id is the canonical repository's: the Hub may have renamed it), or the
 * refusal's reason.
 */
async function ensurePage(site: string, token: string, hfId: string): Promise<{ id: string; hfId: string } | { reason: string }> {
  let res: Response
  try {
    res = await fetch(`${site.replace(/\/$/, '')}/api/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ hfId }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    return { reason: `could not reach ${site}/api/models (${err instanceof Error ? err.message : String(err)})` }
  }
  const data = (await res.json().catch(() => ({}))) as { model?: { id?: string; hfId?: string }; error?: { code?: string; message?: string } } | null
  if (res.ok) return data?.model?.id ? { id: data.model.id, hfId: data.model.hfId ?? hfId } : { reason: 'the site answered without the model' }
  if (data?.error?.code === 'INVALID_TOKEN') return { reason: 'publish token invalid or revoked' }
  return { reason: data?.error?.message ?? `HTTP ${res.status}` }
}

async function loadConfig(flags: Flags, known: Set<string> | null): Promise<{ specs: EndpointSpec[]; defaultReps: number; warmup: boolean; rpm: number | undefined; pause: number | undefined }> {
  if (flags.config) {
    if (!existsSync(flags.config)) fail(`config file not found: ${flags.config}`)
    let cfg: Config
    try {
      cfg = JSON.parse(readFileSync(flags.config, 'utf8')) as Config
    } catch (err) {
      return fail(`config file is not valid JSON: ${(err as Error).message}`)
    }
    if (!Array.isArray(cfg.endpoints) || cfg.endpoints.length === 0) fail('config: "endpoints" must be a non-empty array')
    cfg.endpoints.forEach((e, i) => validateSpec(e, i, known))
    return { specs: cfg.endpoints, defaultReps: cfg.reps ?? 3, warmup: cfg.warmup ?? flags.warmup, rpm: flags.rpm ?? cfg.rpm, pause: flags.pause ?? cfg.pause }
  }
  if (!flags.endpoint || !flags.model || !flags.protocol) fail('--endpoint, --model and --protocol are required (or pass --config)')
  const spec: EndpointSpec = {
    label: flags.label || flags.model,
    protocol: flags.protocol as Protocol,
    baseUrl: flags.endpoint,
    modelId: flags.model,
    catalogModelId: flags.catalogModel,
    apiKeyEnv: flags.apiKeyEnv ?? 'none',
  }
  validateSpec(spec, 0, known)
  return { specs: [spec], defaultReps: flags.reps ?? 3, warmup: flags.warmup, rpm: flags.rpm, pause: flags.pause }
}

interface EndpointOutcome {
  label: string
  protocol: Protocol
  modelId: string
  catalogModelId: string
  baseUrlHost: string
  reps: number
  status: 'ok' | 'skipped' | 'error'
  /** True when the model's page did not exist and was created on the way (publishing only). */
  pageCreated?: boolean
  result?: BenchmarkResult
  published?: { id: string; replaced: string[] }
  detail?: string
}

/** Node's fetch rejects with a bare "fetch failed"; the useful part (ECONNREFUSED, certificate…) is on `cause`. */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = 'cause' in err && err.cause instanceof Error ? ` (${err.cause.message})` : ''
  return err.message === 'fetch failed' ? `fetch failed${cause}` : `${err.message}${cause}`
}

function fmt(n: number, digits = 0): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '—'
}

async function publish(site: string, token: string, spec: EndpointSpec, result: BenchmarkResult): Promise<{ id: string; replaced: string[] }> {
  // toPublishPayload reads label/protocol/baseUrl/modelId only — the key is never part of a payload.
  const endpoint: Endpoint = { id: '', label: spec.label, protocol: spec.protocol, baseUrl: spec.baseUrl, apiKey: '', modelId: spec.modelId, createdAt: 0 }
  const url = `${site.replace(/\/$/, '')}/api/models/${encodeURIComponent(spec.catalogModelId!)}/results`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(toPublishPayload(result, endpoint)),
    })
  } catch (err) {
    throw new Error(`could not reach ${site}: ${(err as Error).message}`)
  }
  const data = (await res.json().catch(() => null)) as { result?: { id: string }; replaced?: string[]; error?: { code?: string; message?: string } } | null
  if (!res.ok) {
    const what = data?.error?.code === 'INVALID_TOKEN' ? 'publish token invalid or revoked' : data?.error?.message ?? res.statusText
    throw new Error(`${what}${res.status === 429 ? ' (Retry-After ' + (res.headers.get('retry-after') ?? '?') + 's)' : ''}`)
  }
  return { id: data?.result?.id ?? '', replaced: data?.replaced ?? [] }
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2))
  if (flags.help) {
    out(USAGE)
    return 0
  }
  if (Number(process.versions.node.split('.')[0]) < 18) fail(`Node 18+ is required (you are on ${process.versions.node})`)

  const site = flags.publish
  let token: string | undefined
  if (site) {
    token = flags.tokenEnv ? process.env[flags.tokenEnv] : undefined
    if (!token) fail('--publish needs --token-env <VAR> pointing at a publish token (create one on the site under your account menu)')
  }
  const { specs, defaultReps, warmup, rpm, pause: pauseSec } = await loadConfig(flags, await knownModels(site ?? null))
  if (rpm !== undefined && !(rpm >= 1 && rpm <= 600)) fail(`--rpm must be between 1 and 600 (got ${rpm})`)
  if (pauseSec !== undefined && !(pauseSec >= 0 && pauseSec <= 3600)) fail(`--pause must be between 0 and 3600 seconds (got ${pauseSec})`)
  const pacing = rpm ? ` · paced to ≤ ${rpm} requests/min` : ''
  const pausing = pauseSec ? ` · ${pauseSec} s between endpoints` : ''
  // Pages that do not exist yet are created first, with the publish token. A refused one (not a public repository, not
  // a text model, the daily limit…) keeps its endpoint from running; every other endpoint goes ahead.
  const refusedPages = new Map<string, string>()
  /** The page a wanted slug ended up on: the Hub may know a repository under a canonical id it was renamed to. */
  const pageOf = new Map<string, string>()
  if (site && token) {
    for (const [slug, hfId] of pagesToCreate) {
      const made = await ensurePage(site, token, hfId)
      if ('reason' in made) {
        refusedPages.set(slug, made.reason)
        warn(`model page ${slug} was not created: ${made.reason}`)
        continue
      }
      pageOf.set(slug, made.id)
      // Logs go to stderr in --json mode too, so the note is there either way.
      process.stderr.write(
        made.id === slug
          ? `+ model page ${slug} created — ${hfId} is a public Hugging Face repository\n`
          : `+ model page ${made.id} created — the Hub knows ${hfId} as ${made.hfId}; the result is published there\n`,
      )
    }
  }
  const client = clientLabel()
  const outcomes: EndpointOutcome[] = []

  const controller = new AbortController()
  process.on('SIGINT', () => {
    warn('interrupted — cancelling the current request')
    controller.abort()
  })

  if (!flags.json) {
    out(`bench · ${client}`)
    out(`${specs.length} endpoint${specs.length === 1 ? '' : 's'} · ${defaultReps} reps${warmup ? ' + 1 warm-up' : ''} · ${site ? `publish → ${site}` : 'measure only'}${pacing}${pausing}`)
  }

  // The pause (see --pause) follows an endpoint that actually ran — skipped ones do not earn one.
  let previousRan = false
  for (const [index, spec] of specs.entries()) {
    if (index > 0 && previousRan && pauseSec) {
      const note = `pausing ${pauseSec} s before the next endpoint…`
      if (flags.json) process.stderr.write(`${note}\n`)
      else out(`· ${note}`)
      await pause(pauseSec * 1000, controller.signal)
    }
    previousRan = false
    const reps = Math.max(1, Math.min(10, spec.reps ?? flags.reps ?? defaultReps))
    const wanted = spec.catalogModelId!
    // A page created on the way may sit under the repository's canonical id — publish there.
    if (pageOf.has(wanted)) spec.catalogModelId = pageOf.get(wanted)!
    const outcome: EndpointOutcome = {
      label: spec.label,
      protocol: spec.protocol,
      modelId: spec.modelId,
      catalogModelId: spec.catalogModelId!,
      baseUrlHost: hostOf(spec.baseUrl),
      reps,
      status: 'ok',
    }
    outcomes.push(outcome)
    const refusal = refusedPages.get(wanted)
    if (refusal) {
      outcome.status = 'error'
      outcome.detail = `model page not created: ${refusal}`
      if (!flags.json) out(`▶ ${spec.label} · ${spec.modelId}  ✗ ${outcome.detail}`)
      continue
    }
    if (pagesToCreate.has(wanted)) outcome.pageCreated = true

    const apiKey = spec.apiKeyEnv === 'none' ? '' : (process.env[spec.apiKeyEnv] ?? '')
    if (spec.apiKeyEnv !== 'none' && !apiKey) {
      if (flags.config) {
        outcome.status = 'skipped'
        outcome.detail = `$${spec.apiKeyEnv} is not set`
        if (!flags.json) out(`▶ ${spec.label} · ${spec.modelId}  skipped (${outcome.detail})`)
        continue
      }
      outcome.status = 'error'
      outcome.detail = `$${spec.apiKeyEnv} is not set`
      if (!flags.json) out(`▶ ${spec.label} · ${spec.modelId}  ✗ ${outcome.detail}`)
      continue
    }

    previousRan = true
    const endpoint: Endpoint = { id: '', label: spec.label, protocol: spec.protocol, baseUrl: spec.baseUrl, apiKey, modelId: spec.modelId, createdAt: 0 }
    if (!flags.json) out(`▶ ${spec.label} · ${spec.modelId} (${spec.protocol}, ${outcome.baseUrlHost}) → ${spec.catalogModelId}`)

    const onProgress = (p: Progress): void => {
      if (p.done) {
        if (flags.verbose) {
          const s = p.samples[p.samples.length - 1]
          out(`   ${p.warmup ? 'warm-up' : `${p.task} ${p.rep}/${p.reps}`}  ${s ? `${fmt(s.ttftMs)} ms · ${fmt(s.tokensPerSec, 1)} tok/s · ${fmt(s.totalMs / 1000, 2)} s` : 'ok'}`)
        } else if (!flags.json) {
          process.stdout.write(p.warmup ? '·' : '.')
        }
      }
    }
    try {
      const result = await runBenchmark(endpoint, {
        catalogModelId: spec.catalogModelId!,
        reps,
        warmup: spec.warmup ?? warmup,
        signal: controller.signal,
        onProgress,
        client,
        minIntervalMs: rpm ? 60_000 / rpm : undefined,
        onRetry: ({ attempt, waitMs, reason }) => {
          const line = `connection trouble (${reason}) — retrying in ${Math.round(waitMs / 1000)} s (attempt ${attempt}/${MAX_TRANSIENT_RETRIES})`
          if (flags.json) warn(`${spec.modelId}: ${line}`)
          else out(`   · ${line}`)
        },
        onRateLimited: ({ attempt, waitMs }) => {
          const line = `rate limited (429) — retrying in ${Math.round(waitMs / 1000)} s (attempt ${attempt}/${MAX_RATE_LIMIT_RETRIES})`
          if (flags.json) warn(`${spec.modelId}: ${line}`)
          else out(`   · ${line}`)
        },
      })
      outcome.result = result
      if (!flags.json) {
        if (!flags.verbose) out()
        out(`   TTFT ${fmt(result.ttftMs)} ms · ${fmt(result.tokensPerSec, 1)} tok/s · latency ${fmt(result.latencyMs / 1000, 2)} s  (medians over ${reps} reps)`)
      }
      if (site && token) {
        const pub = await publish(site, token, spec, result)
        outcome.published = pub
        if (!flags.json) out(`   published → ${site}/models/${spec.catalogModelId}/providers${pub.replaced.length ? `  (replaced ${pub.replaced.length} older result${pub.replaced.length === 1 ? '' : 's'} for this endpoint)` : ''}`)
      }
    } catch (err) {
      outcome.status = 'error'
      outcome.detail = describeError(err)
      if (!flags.json) out(`   ✗ ${outcome.detail}`)
    }
  }

  if (flags.json) out(JSON.stringify({ client, site: site ?? null, endpoints: outcomes }, null, 2))

  const errors = outcomes.filter((o) => o.status === 'error').length
  const skipped = outcomes.filter((o) => o.status === 'skipped').length
  if (!flags.json) {
    const parts = [`done: ${outcomes.length - errors - skipped} ok`]
    if (skipped) parts.push(`${skipped} skipped`)
    if (errors) parts.push(`${errors} failed`)
    out(parts.join(', '))
  }
  return errors ? 1 : 0
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  },
)
