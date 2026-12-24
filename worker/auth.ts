/**
 * Ada AI OAuth 2.0 Authorization Code + PKCE sign-in on Cloudflare Workers.
 *
 * Docs: https://docs.ada.ai/docs/oauth-apps
 *
 *   GET  /api/auth/login   → mints state + PKCE verifier in an HttpOnly JWT cookie, redirects to Ada AI
 *   GET  /oauth/callback   → verifies state, exchanges code with PKCE, reads /oauth/userinfo, revokes the
 *                            one-time SSO bearer token (best-effort), mints the session JWT cookie, redirects back
 *   POST /api/auth/sign-out → clears the session cookie
 *
 * All cookies are first-party, HttpOnly, Secure, SameSite=Lax with no Domain or Partitioned attributes.
 */
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { SignJWT, jwtVerify } from 'jose'
import type { Env } from './env'
import { bearerToken, resolveToken } from './tokens'

/** Mount point of the auth API. */
export const AUTH_BASE_PATH = '/api/auth'
/** Registered OAuth callback route on this origin. */
export const OAUTH_CALLBACK_PATH = '/oauth/callback'

export const SESSION_COOKIE_NAME = '__Secure-brc.session'
export const OAUTH_TX_COOKIE_NAME = '__Secure-brc.oauth_tx'

const SESSION_ISSUER = 'bench.research.computer'
const TX_ISSUER = 'bench-oauth-tx'
const SESSION_MAX_AGE_SECONDS = 7 * 86_400
const TX_MAX_AGE_SECONDS = 600
const DEFAULT_AUTHORIZE_URL = 'https://ada.ai/oauth/authorize'
const DEFAULT_API_BASE_URL = 'https://api.ada.ai'
const OAUTH_SCOPE = 'identity:read'

export interface AuthUser {
  id: string
  email: string
  name: string
  image: string | null
}

export interface AuthSession {
  user: AuthUser
}

/** Who is acting: the session user, or the owner of a publish token (CI). Handlers only rely on `id`. */
export type Actor = AuthUser
export type AuthVia = 'session' | 'token'

/** Hono environment: wrangler bindings plus the `user`/`via` variables set by requireUser()/requirePublisher(). */
export type AppEnv = { Bindings: Env; Variables: { user: Actor; via: AuthVia } }

/** Thrown when the upstream auth service cannot be reached (distinct from "not signed in"). */
export class AuthUnavailableError extends Error {}

const encoder = new TextEncoder()

/** Whether Ada AI OAuth and session signing are configured. */
export function authConfigured(
  env: Pick<Env, 'ADA_AI_CLIENT_ID' | 'ADA_AI_CLIENT_SECRET' | 'AUTH_SESSION_SECRET'>,
): boolean {
  return (
    Boolean(env.ADA_AI_CLIENT_ID?.trim()) &&
    Boolean(env.ADA_AI_CLIENT_SECRET?.trim()) &&
    (env.AUTH_SESSION_SECRET?.length ?? 0) >= 32
  )
}

function secretKey(secret: string): Uint8Array {
  return encoder.encode(secret)
}

function resolveCallbackUrl(c: Context<AppEnv>): string {
  const configured = c.env.ADA_AI_CALLBACK?.trim()
  if (configured) return configured
  return `${new URL(c.req.url).origin}${OAUTH_CALLBACK_PATH}`
}

function resolveAuthorizeUrl(env: Env): string {
  return env.ADA_AI_AUTHORIZE_URL?.trim() || DEFAULT_AUTHORIZE_URL
}

function resolveApiBaseUrl(env: Env): string {
  return (env.ADA_AI_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL).replace(/\/+$/, '')
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function randomBase64Url(bytes = 32): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(bytes)))
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input))
  return base64UrlEncode(new Uint8Array(digest))
}

function timingSafeEqual(a: string, b: string): boolean {
  const ab = encoder.encode(a)
  const bb = encoder.encode(b)
  if (ab.length !== bb.length) return false
  let diff = 0
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i]
  return diff === 0
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>()
  if (!header) return cookies
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const name = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (name) cookies.set(name, value)
  }
  return cookies
}

function serializeCookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  return `Basic ${btoa(`${clientId}:${clientSecret}`)}`
}

/** Allows only single-leading-slash relative paths without backslashes or control characters. */
function sanitizeReturnTo(raw: string | undefined): string {
  if (!raw || raw.length > 2048) return '/'
  // eslint-disable-next-line no-control-regex -- rejecting control characters prevents header/URL injection
  if (!/^\/(?!\/)/.test(raw) || raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return '/'
  try {
    const u = new URL(raw, 'https://bench.local')
    if (u.origin !== 'https://bench.local') return '/'
    u.searchParams.delete('auth_error')
    return `${u.pathname}${u.search}${u.hash}`
  } catch {
    return '/'
  }
}

function withAuthError(returnTo: string, code: string): string {
  const safe = sanitizeReturnTo(returnTo)
  const u = new URL(safe, 'https://bench.local')
  u.searchParams.set('auth_error', code)
  return `${u.pathname}${u.search}${u.hash}`
}

/** Resolves the signed-in user from the HttpOnly session JWT cookie. Returns null when signed out or invalid. */
export async function getSession(c: Context<AppEnv>): Promise<AuthSession | null> {
  if ((c.env.AUTH_SESSION_SECRET?.length ?? 0) < 32) return null
  const token = parseCookies(c.req.header('cookie') ?? null).get(SESSION_COOKIE_NAME)
  if (!token) return null

  try {
    const { payload } = await jwtVerify(token, secretKey(c.env.AUTH_SESSION_SECRET), {
      issuer: SESSION_ISSUER,
      algorithms: ['HS256'],
    })
    const id = typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : null
    const email = typeof payload.email === 'string' && payload.email.trim() ? payload.email.trim() : null
    if (!id || !email) return null
    const name = typeof payload.name === 'string' ? payload.name : email.split('@')[0]
    const image = typeof payload.image === 'string' && payload.image.trim() ? payload.image.trim() : null
    return { user: { id, email, name, image } }
  } catch {
    return null
  }
}

/** Hono middleware: rejects the request with 401 unless a user is signed in. */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const session = await getSession(c)
  if (!session?.user) {
    return c.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in to publish benchmark results.' } }, 401)
  }
  c.set('user', session.user)
  c.set('via', 'session')
  await next()
})

/**
 * Like requireUser, but a publish token in `Authorization: Bearer brc_pub_…` also counts — that is how
 * GitHub Actions and the CLI publish — and add a model page on the way (POST /api/models). Everything else stays
 * session-only.
 */
export const requirePublisher = createMiddleware<AppEnv>(async (c, next) => {
  const token = bearerToken(c.req.raw)
  if (token !== null) {
    const actor = await resolveToken(c.env.DB, token)
    if (!actor) return c.json({ error: { code: 'INVALID_TOKEN', message: 'This publish token is invalid or has been revoked.' } }, 401)
    c.set('user', actor)
    c.set('via', 'token')
    return next()
  }
  return requireUser(c, next)
})

/** Starts the Ada AI OAuth 2.0 + PKCE login flow. */
export async function handleAdaLogin(c: Context<AppEnv>): Promise<Response> {
  if (!authConfigured(c.env)) {
    return c.json({ error: { code: 'AUTH_NOT_CONFIGURED', message: 'Sign-in is not configured on this deployment yet.' } }, 503)
  }

  const returnTo = sanitizeReturnTo(c.req.query('returnTo'))
  const state = randomBase64Url(32)
  const codeVerifier = randomBase64Url(32)
  const codeChallenge = await sha256Base64Url(codeVerifier)

  const txJwt = await new SignJWT({ state, codeVerifier, returnTo })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(TX_ISSUER)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(secretKey(c.env.AUTH_SESSION_SECRET))

  c.header('Set-Cookie', serializeCookie(OAUTH_TX_COOKIE_NAME, txJwt, TX_MAX_AGE_SECONDS))

  const authorizeUrl = new URL(resolveAuthorizeUrl(c.env))
  authorizeUrl.searchParams.set('response_type', 'code')
  authorizeUrl.searchParams.set('client_id', c.env.ADA_AI_CLIENT_ID.trim())
  authorizeUrl.searchParams.set('redirect_uri', resolveCallbackUrl(c))
  authorizeUrl.searchParams.set('scope', OAUTH_SCOPE)
  authorizeUrl.searchParams.set('state', state)
  authorizeUrl.searchParams.set('code_challenge', codeChallenge)
  authorizeUrl.searchParams.set('code_challenge_method', 'S256')

  return c.redirect(authorizeUrl.toString(), 302)
}

/** Handles the Ada AI OAuth callback, verifies PKCE/state, mints the session cookie, and revokes the SSO token. */
export async function handleAdaCallback(c: Context<AppEnv>): Promise<Response> {
  const fail = (returnTo: string, code: string) => {
    c.header('Set-Cookie', serializeCookie(OAUTH_TX_COOKIE_NAME, '', 0), { append: true })
    return c.redirect(withAuthError(returnTo, code), 302)
  }

  if (!authConfigured(c.env)) {
    return fail('/', 'not_configured')
  }

  const txToken = parseCookies(c.req.header('cookie') ?? null).get(OAUTH_TX_COOKIE_NAME)
  if (!txToken) {
    return fail('/', 'invalid_state')
  }

  let expectedState: string
  let codeVerifier: string
  let returnTo: string
  try {
    const { payload } = await jwtVerify(txToken, secretKey(c.env.AUTH_SESSION_SECRET), {
      issuer: TX_ISSUER,
      algorithms: ['HS256'],
    })
    if (typeof payload.state !== 'string' || typeof payload.codeVerifier !== 'string' || !payload.state || !payload.codeVerifier) {
      return fail('/', 'invalid_state')
    }
    expectedState = payload.state
    codeVerifier = payload.codeVerifier
    returnTo = sanitizeReturnTo(typeof payload.returnTo === 'string' ? payload.returnTo : '/')
  } catch {
    return fail('/', 'invalid_state')
  }

  const oauthError = c.req.query('error')
  if (oauthError) {
    return fail(returnTo, oauthError === 'access_denied' ? 'access_denied' : 'oauth_error')
  }

  const code = c.req.query('code') ?? ''
  const state = c.req.query('state') ?? ''
  if (!code || !state || !timingSafeEqual(state, expectedState)) {
    return fail(returnTo, 'invalid_state')
  }

  const apiBase = resolveApiBaseUrl(c.env)
  const clientId = c.env.ADA_AI_CLIENT_ID.trim()
  const clientSecret = c.env.ADA_AI_CLIENT_SECRET.trim()
  const basicAuth = basicAuthHeader(clientId, clientSecret)

  let accessToken: string
  try {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: resolveCallbackUrl(c),
      code_verifier: codeVerifier,
    })
    const res = await fetch(`${apiBase}/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: basicAuth,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    })
    if (!res.ok) return fail(returnTo, 'token_exchange_failed')
    const data = (await res.json()) as { access_token?: unknown }
    if (typeof data?.access_token !== 'string' || !data.access_token) {
      return fail(returnTo, 'token_exchange_failed')
    }
    accessToken = data.access_token
  } catch {
    return fail(returnTo, 'token_exchange_failed')
  }

  let user: AuthUser
  try {
    const res = await fetch(`${apiBase}/oauth/userinfo`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    })
    if (!res.ok) return fail(returnTo, 'userinfo_failed')
    const info = (await res.json()) as {
      sub?: unknown
      user_id?: unknown
      email?: unknown
      name?: unknown
      picture?: unknown
      avatar_url?: unknown
    }
    const rawSub =
      typeof info.sub === 'string' && info.sub.trim()
        ? info.sub.trim()
        : info.user_id != null && String(info.user_id).trim()
          ? String(info.user_id).trim()
          : ''
    const email = typeof info.email === 'string' ? info.email.trim() : ''
    if (!rawSub || !email) return fail(returnTo, 'userinfo_failed')

    const id = rawSub.startsWith('ada:') ? rawSub : `ada:${rawSub}`
    const name = typeof info.name === 'string' && info.name.trim() ? info.name.trim() : email.split('@')[0]
    const image =
      typeof info.picture === 'string' && info.picture.trim()
        ? info.picture.trim()
        : typeof info.avatar_url === 'string' && info.avatar_url.trim()
          ? info.avatar_url.trim()
          : null
    user = { id, email, name, image }
  } catch {
    return fail(returnTo, 'userinfo_failed')
  }

  // Best-effort revocation of the one-time SSO bearer token so we don't leave active keys behind in Ada AI.
  const revokePromise = fetch(`${apiBase}/oauth/revoke`, {
    method: 'POST',
    headers: {
      Authorization: basicAuth,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ token: accessToken }).toString(),
  }).catch(() => undefined)
  try {
    c.executionCtx.waitUntil(revokePromise)
  } catch {
    await revokePromise
  }

  const sessionJwt = await new SignJWT({ email: user.email, name: user.name, image: user.image })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(SESSION_ISSUER)
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(secretKey(c.env.AUTH_SESSION_SECRET))

  c.header('Set-Cookie', serializeCookie(OAUTH_TX_COOKIE_NAME, '', 0), { append: true })
  c.header('Set-Cookie', serializeCookie(SESSION_COOKIE_NAME, sessionJwt, SESSION_MAX_AGE_SECONDS), { append: true })

  return c.redirect(returnTo, 302)
}

/** Clears the first-party session cookie. */
export function handleSignOut(c: Context<AppEnv>): Response {
  c.header('Set-Cookie', serializeCookie(SESSION_COOKIE_NAME, '', 0))
  return c.json({ ok: true })
}
