import { EDGE_REACHABILITY } from './http'

/**
 * What a failed scheduled run means for the user. Kinds map to the texts `describeError(…, 'cloudflare')` and
 * `worker/schedules.ts` write into `last_error` / `schedule_runs.error` — including the bare "HTTP 530 — error
 * code: 1016 · POST …" form stored before those diagnoses existed.
 */
export type ScheduleErrorKind =
  'unreachable-dns' | 'unreachable-private' | 'unreachable' | 'tls' | 'auth' | 'not-found' | 'rate' | 'server' | 'timeout' | 'other'

export interface ExplainedScheduleError {
  kind: ScheduleErrorKind
  /** One line for the "Last run" cell. For 'other' this is the stored text itself — we have nothing better. */
  headline: string
  /** What to do about it; '' when we do not know. */
  advice: string
}

const ENDPOINT_ADVICE =
  `${EDGE_REACHABILITY} Pause or delete this schedule; browser runs on your network keep working. ` +
  'To schedule it, expose the endpoint on a hostname that resolves and accepts connections on the public internet.'

/** Explains a stored run error. `host` is the schedule's `baseUrlHost`, named in the headline when known. */
export function explainScheduleError(text: string, host?: string | null): ExplainedScheduleError {
  const name = host?.trim() || 'this endpoint'
  if (/error code:\s*1016|could not resolve/i.test(text)) {
    return {
      kind: 'unreachable-dns',
      headline: `Cloudflare can’t resolve ${name} — the hostname has no DNS record on the public internet`,
      advice: ENDPOINT_ADVICE,
    }
  }
  if (/error code:\s*1000|private or prohibited/i.test(text)) {
    return {
      kind: 'unreachable-private',
      headline: `${name} resolves to a private address — Cloudflare won’t connect to it`,
      advice: ENDPOINT_ADVICE,
    }
  }
  if (/error code:\s*52[56]|^HTTP 52[56]\b|TLS handshake/i.test(text)) {
    return {
      kind: 'tls',
      headline: `The TLS handshake with ${name} failed from Cloudflare’s edge`,
      advice:
        'Check the endpoint’s certificate — it must be valid for that hostname. Browser runs that ignore certificate errors keep working.',
    }
  }
  if (/^HTTP 52\d\b|^HTTP 530\b|could not (?:reach|connect)|refused, reset or timed out/i.test(text)) {
    return {
      kind: 'unreachable',
      headline: `Cloudflare’s edge can’t reach ${name} — the connection was refused or timed out`,
      advice: ENDPOINT_ADVICE,
    }
  }
  const timedOut = /^timed out after (\d+)s/.exec(text)
  if (timedOut) {
    return {
      kind: 'timeout',
      headline: `The run hit the ${Math.round(Number(timedOut[1]) / 60)}-minute per-run limit`,
      advice: 'Reduce the repetitions or pick a faster model — every run has the same time budget.',
    }
  }
  if (/^HTTP 40[13]\b|Check your API key/i.test(text)) {
    return {
      kind: 'auth',
      headline: 'The endpoint rejected the API key',
      advice: 'Delete this schedule and create it again with a key that has access to this model.',
    }
  }
  if (/^HTTP 404\b|Check the base URL/i.test(text)) {
    return {
      kind: 'not-found',
      headline: 'The endpoint answered 404 — wrong base URL path or provider model id',
      advice: 'Delete this schedule and create it again with the right base URL (usually ends in /v1) and provider model id.',
    }
  }
  if (/^HTTP 429\b|Rate limited/i.test(text)) {
    return {
      kind: 'rate',
      headline: 'The provider rate-limited the run',
      advice: 'Nothing to do — the next slot retries. Lower the frequency if it keeps happening.',
    }
  }
  if (/^HTTP 5\d\d\b|server error/i.test(text)) {
    return {
      kind: 'server',
      headline: 'The provider returned a server error',
      advice: 'Provider-side — the next slot retries automatically.',
    }
  }
  return { kind: 'other', headline: text || 'The run failed', advice: '' }
}

/** Consecutive failed runs counting back from the most recent one (0 when the latest run succeeded). */
export function failureStreak(runs: ReadonlyArray<{ status: string; at: number }>): number {
  let n = 0
  for (const r of [...runs].sort((a, b) => b.at - a.at)) {
    if (r.status !== 'error') break
    n++
  }
  return n
}
