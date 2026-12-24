/**
 * Sign-in helpers for bench.research.computer (Ada AI OAuth 2.0 + PKCE).
 *
 * The Worker owns the entire OAuth exchange and sets a first-party, HttpOnly session cookie.
 * No third-party auth SDK is shipped to the browser: checking the session is a single
 * `GET /api/me`, signing in redirects to `/api/auth/login`, and signing out posts to
 * `/api/auth/sign-out`.
 */

export const AUTH_BASE_PATH = '/api/auth'

/** What `/api/me` returns for a signed-in visitor. */
export interface AuthUser {
  id: string
  email: string
  name: string
  image: string | null
}

/** Strips any existing `auth_error` param from a relative path so login never loops on a stale error. */
function cleanReturnTo(raw: string): string {
  if (!/^\/(?!\/)/.test(raw)) return '/'
  try {
    const u = new URL(raw, 'https://bench.local')
    if (u.origin !== 'https://bench.local') return '/'
    u.searchParams.delete('auth_error')
    return `${u.pathname}${u.search}${u.hash}`
  } catch {
    return '/'
  }
}

/** Builds the same-origin URL that initiates Ada AI OAuth sign-in and returns to the given path. */
export function adaLoginUrl(returnTo?: string): string {
  const target =
    returnTo !== undefined
      ? cleanReturnTo(returnTo)
      : typeof window !== 'undefined'
        ? cleanReturnTo(`${window.location.pathname}${window.location.search}${window.location.hash}`)
        : '/'
  return `${AUTH_BASE_PATH}/login?returnTo=${encodeURIComponent(target)}`
}

/** Turns an OAuth callback error code into one human-readable sentence. */
export function describeAuthError(code: string | null | undefined): string {
  switch (code) {
    case 'access_denied':
      return 'Ada AI sign-in was canceled. Try again when you are ready.'
    case 'invalid_state':
      return 'Your sign-in session expired or could not be verified. Please try again.'
    case 'token_exchange_failed':
      return 'Could not finish signing in with Ada AI. Please try again.'
    case 'userinfo_failed':
      return 'Could not read your Ada AI profile. Please try again.'
    case 'not_configured':
      return 'Sign-in isn’t set up on this deployment yet — the site owner still needs to configure Ada AI OAuth.'
    case 'oauth_error':
      return 'Ada AI returned an error during sign-in. Please try again.'
    default:
      return 'Could not complete sign-in with Ada AI. Please try again.'
  }
}

// ---------------------------------------------------------------------------
// Pending action persistence across the OAuth full-page redirect
// ---------------------------------------------------------------------------

const PENDING_ACTION_KEY = 'brc.pendingAuthAction.v1'
const PENDING_ACTION_TTL_MS = 15 * 60_000

export type PendingAuthAction =
  | {
      kind: 'bench'
      target: { modelId?: string; hfId?: string }
      createdAt: number
    }
  | {
      kind: 'publish'
      modelId: string
      resultId: string
      endpointId: string
      createdAt: number
    }
  | {
      kind: 'schedule'
      modelId: string
      target: { kind: 'endpoint'; endpointId: string } | { kind: 'directory'; refId: string } | { kind: 'custom' }
      createdAt: number
    }

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type PendingAuthActionInput = DistributiveOmit<PendingAuthAction, 'createdAt'>

function storage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

export function savePendingAuthAction(action: PendingAuthActionInput): void {
  const s = storage()
  if (!s) return
  try {
    const entry: PendingAuthAction = { ...action, createdAt: Date.now() }
    s.setItem(PENDING_ACTION_KEY, JSON.stringify(entry))
  } catch {
    /* ignore storage quota / private mode failures */
  }
}

export function peekPendingAuthAction(): PendingAuthAction | null {
  const s = storage()
  if (!s) return null
  try {
    const raw = s.getItem(PENDING_ACTION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingAuthAction> | null
    if (!parsed || typeof parsed.kind !== 'string' || typeof parsed.createdAt !== 'number') {
      s.removeItem(PENDING_ACTION_KEY)
      return null
    }
    if (Date.now() - parsed.createdAt > PENDING_ACTION_TTL_MS) {
      s.removeItem(PENDING_ACTION_KEY)
      return null
    }
    return parsed as PendingAuthAction
  } catch {
    try {
      s.removeItem(PENDING_ACTION_KEY)
    } catch {
      /* ignore */
    }
    return null
  }
}

export function consumePendingAuthAction<K extends PendingAuthAction['kind']>(
  kind: K,
  modelId?: string,
): Extract<PendingAuthAction, { kind: K }> | null {
  const current = peekPendingAuthAction()
  if (!current || current.kind !== kind) return null
  if (modelId !== undefined && 'modelId' in current && current.modelId !== modelId) return null
  clearPendingAuthAction()
  return current as Extract<PendingAuthAction, { kind: K }>
}

export function clearPendingAuthAction(): void {
  const s = storage()
  if (!s) return
  try {
    s.removeItem(PENDING_ACTION_KEY)
  } catch {
    /* ignore */
  }
}
