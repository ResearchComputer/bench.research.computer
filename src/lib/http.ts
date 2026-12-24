export class HttpError extends Error {
  status: number
  body: string
  /** For a 429: how long the provider asked to wait (its Retry-After header, or the delay its message names). */
  retryAfterMs?: number
  /**
   * @param request The request that failed. Its URL is shown in the message (query string stripped, in case a key was
   *   passed there) so a 404 can be told apart from a wrong base URL path vs. an unknown model id.
   */
  constructor(status: number, body: string, request?: { method?: string; url?: string }, retryAfterMs?: number) {
    super(
      `HTTP ${status}${body ? ` — ${summarizeBody(body)}` : ''}${request?.url ? ` · ${request.method ?? 'POST'} ${withoutQuery(request.url)}` : ''}`,
    )
    this.name = 'HttpError'
    this.status = status
    this.body = body
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs
  }
}

/** How long a 429 asks to wait: the Retry-After header (seconds or an HTTP date), else a delay named in the body ("Retry after 27 seconds"). */
function retryAfterOf(res: Response, body: string): number | undefined {
  const header = res.headers.get('retry-after')?.trim()
  if (header) {
    if (/^\d+(\.\d+)?$/.test(header)) return Math.round(Number(header) * 1000)
    const at = Date.parse(header)
    if (!Number.isNaN(at)) return Math.max(0, at - Date.now())
  }
  const m = /retry after (\d+(?:\.\d+)?)\s*(s\b|sec|second|minute|min)/i.exec(body)
  if (m) return Math.round(Number(m[1]) * 1000 * (/m|min/i.test(m[2]) ? 60 : 1))
  return undefined
}

/** A 429 is retried after this long: what the provider asked for, else a default; never more than two minutes. */
export function rateLimitDelayMs(err: HttpError, fallbackMs = 15_000): number {
  const ms = err.retryAfterMs ?? fallbackMs
  return Math.min(Math.max(ms, 250), 120_000)
}

/** Strips the query string (and any credentials) from a URL for display. */
function withoutQuery(url: string): string {
  try {
    const u = new URL(url)
    u.search = ''
    u.hash = ''
    u.username = ''
    u.password = ''
    return u.toString()
  } catch {
    return url.split('?')[0]
  }
}

/** Joins a base URL and a path, tolerating missing/extra slashes. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}

export function isJson(res: Response): boolean {
  return (res.headers.get('content-type') ?? '').includes('application/json')
}

/** Throws an HttpError for non-2xx responses, with the response body and request URL attached. */
export async function throwIfNotOk(res: Response): Promise<void> {
  if (res.ok) return
  const body = await res.text().catch(() => '')
  throw new HttpError(res.status, body.slice(0, 2000), { method: 'POST', url: res.url }, res.status === 429 ? retryAfterOf(res, body) : undefined)
}

/** Pulls the most human-useful message out of a provider error body. */
function summarizeBody(body: string): string {
  const trimmed = body.trim()
  if (!trimmed) return ''
  try {
    const json = JSON.parse(trimmed) as Record<string, unknown>
    const err = json.error
    if (typeof err === 'string') return err
    if (err && typeof err === 'object') {
      const e = err as Record<string, unknown>
      if (typeof e.message === 'string') return e.message as string
    }
    if (typeof json.message === 'string') return json.message
    if (typeof json.detail === 'string') return json.detail
  } catch {
    /* not JSON */
  }
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed
}

/** Where the request was made from — decides which network advice an error gets. */
export type RequestOrigin = 'browser' | 'cloudflare'

/** Advice for the statuses a provider itself returns. */
function statusHint(status: number): string {
  if (status === 401 || status === 403) return 'Check your API key and that it has access to this model.'
  if (status === 404) return 'Check the base URL and the provider model id.'
  if (status === 429) return 'Rate limited — wait a moment and try again.'
  if (status >= 500) return 'The provider returned a server error.'
  return ''
}

/** Why a scheduled run needs a publicly reachable endpoint (the browser can use VPN-only hosts; the edge cannot). */
export const EDGE_REACHABILITY =
  'Scheduled runs fetch from Cloudflare, not from your browser, so the endpoint must accept connections from the public internet — ' +
  'VPN-only and IP-allow-listed hosts cannot be scheduled. Browser runs from your network are unaffected.'

/**
 * One sentence diagnosing a Cloudflare-edge → origin failure. Cloudflare answers with 52x/530 itself (and an
 * "error code: NNNN" in the body) when *it* cannot reach the host; the browser never sees these from us.
 */
const CLOUDFLARE_CONNECT_FAILURE = "Cloudflare's edge could not connect to this endpoint (the connection failed or timed out)"

export function cloudflareEdgeDiagnosis(status: number, body: string, host?: string): string {
  const h = host ?? 'this endpoint'
  const code = /error code:\s*(\d{3,4})/i.exec(body)?.[1]
  if (status === 530 && code === '1016')
    return `Cloudflare's edge could not resolve ${h} (error 1016): the hostname has no DNS record on the public internet.`
  if (status === 530 && code === '1000')
    return `Cloudflare's edge will not connect to ${h} (error 1000): the name resolves to a private or prohibited address.`
  if (code === '525' || code === '526' || status === 525 || status === 526) {
    return `The TLS handshake with ${h} failed from Cloudflare's edge${code ? ` (error ${code})` : ''}. Check the endpoint's certificate.`
  }
  return `Cloudflare's edge could not reach ${h}${code ? ` (error ${code})` : ''}: the connection was refused, reset or timed out.`
}

export function describeError(e: unknown, origin: RequestOrigin = 'browser'): string {
  if (e instanceof HttpError) {
    // Stored `last_error` text is capped at 300 characters by worker/schedules.ts scrub(): keep the diagnosis to
    // one sentence here; the "what to do" part is the UI's (src/lib/scheduleError.ts) and the create preflight's.
    const hint = origin === 'cloudflare' && e.status >= 520 ? cloudflareEdgeDiagnosis(e.status, e.body) : statusHint(e.status)
    return `${e.message}${hint ? ` · ${hint}` : ''}`
  }
  if (e instanceof Error) {
    if (e.name === 'AbortError') return 'Cancelled.'
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(e.message)) {
      if (origin === 'cloudflare') return CLOUDFLARE_CONNECT_FAILURE
      return (
        'The browser could not reach this endpoint (network or CORS). The provider must allow cross-origin requests. ' +
        'For self-hosted servers enable CORS (vLLM: --allowed-origins, Ollama: OLLAMA_ORIGINS) or put a proxy in front — ' +
        'or schedule the benchmark as an automation: scheduled runs execute on the server and need no CORS.'
      )
    }
    return e.message
  }
  return String(e)
}

export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError'
}
