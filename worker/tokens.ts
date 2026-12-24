/**
 * Publish tokens — bearer credentials for `POST /api/models/:id/results` from CI or the CLI.
 *
 * Format: `brc_pub_` + 32 random bytes, base64url (43 chars). Only the SHA-256 hex digest is stored,
 * so a leaked database copy yields nothing usable; the plaintext is returned exactly once on creation.
 * A token resolves to its owner's `Actor`, which lets the publish handler attribute results to the
 * user exactly as a cookie session would. Tokens are publish-only by construction: only the publish
 * route looks at the Authorization header.
 */
import type { Actor } from './auth'

export const TOKEN_PREFIX = 'brc_pub_'
const TOKEN_BYTES = 32
export const MAX_TOKEN_NAME = 64

export interface TokenRecord {
  id: string
  userId: string
  name: string
  tokenHash: string
  userEmail: string
  userName: string
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

/** What the API shows for a token — never the hash, never the plaintext. */
export interface TokenView {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number | null
  revokedAt: number | null
}

export class TokenError extends Error {
  readonly code: 'INVALID_TOKEN_NAME'

  constructor(code: 'INVALID_TOKEN_NAME', message: string) {
    super(message)
    this.code = code
  }
}

export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES))
  // base64url without padding: 32 bytes → 43 chars, so the regex in isValidTokenFormat is exact.
  const b64 = btoa(String.fromCharCode(...bytes))
  return TOKEN_PREFIX + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function isValidTokenFormat(token: string): boolean {
  return token.startsWith(TOKEN_PREFIX) && /^[A-Za-z0-9_-]{43}$/.test(token.slice(TOKEN_PREFIX.length))
}

/** `Authorization: Bearer brc_pub_…` → the token, or null when the header is absent or not ours. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization')
  if (!header) return null
  const m = /^Bearer\s+(.+)$/i.exec(header.trim())
  const token = m?.[1]?.trim() ?? ''
  return isValidTokenFormat(token) ? token : null
}

function validateName(name: unknown): string {
  if (typeof name !== 'string') throw new TokenError('INVALID_TOKEN_NAME', 'Token name is required.')
  const trimmed = name.trim()
  if (!trimmed) throw new TokenError('INVALID_TOKEN_NAME', 'Token name is required.')
  if (trimmed.length > MAX_TOKEN_NAME) throw new TokenError('INVALID_TOKEN_NAME', `Token name must be at most ${MAX_TOKEN_NAME} characters.`)
  return trimmed
}

const rowToRecord = (r: Record<string, unknown>): TokenRecord =>
  ({
    id: r.id,
    userId: r.user_id,
    name: r.name,
    tokenHash: r.token_hash,
    userEmail: r.user_email,
    userName: r.user_name,
    createdAt: Number(r.created_at),
    lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at),
    revokedAt: r.revoked_at === null ? null : Number(r.revoked_at),
  }) as TokenRecord

export const toTokenView = (t: TokenRecord): TokenView => ({
  id: t.id,
  name: t.name,
  createdAt: t.createdAt,
  lastUsedAt: t.lastUsedAt,
  revokedAt: t.revokedAt,
})

/** Creates a token for `actor`; returns the plaintext `secret` exactly once. */
export async function createToken(db: D1Database, actor: Actor, rawName: unknown): Promise<{ view: TokenView; secret: string }> {
  const name = validateName(rawName)
  const secret = generateToken()
  const id = crypto.randomUUID()
  const createdAt = Date.now()
  await db
    .prepare('INSERT INTO publish_tokens (id, user_id, name, token_hash, user_email, user_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, actor.id, name, await sha256Hex(secret), actor.email, actor.name, createdAt)
    .run()
  return { view: { id, name, createdAt, lastUsedAt: null, revokedAt: null }, secret }
}

/** Active and revoked tokens of one user, newest first. Revoked ones are kept so the UI can say "revoked" until dismissed. */
export async function listTokens(db: D1Database, userId: string): Promise<TokenView[]> {
  const { results } = await db
    .prepare('SELECT id, name, created_at, last_used_at, revoked_at FROM publish_tokens WHERE user_id = ? ORDER BY created_at DESC')
    .bind(userId)
    .all()
  return results.map((r) => toTokenView(rowToRecord(r)))
}

export async function revokeToken(db: D1Database, userId: string, id: string): Promise<boolean> {
  const res = await db
    .prepare('UPDATE publish_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .bind(Date.now(), id, userId)
    .run()
  return res.meta.changes > 0
}

/** Resolves a plaintext token to its owner (and stamps last_used_at). Null for unknown, malformed or revoked tokens. */
export async function resolveToken(db: D1Database, token: string): Promise<Actor | null> {
  if (!isValidTokenFormat(token)) return null
  const row = await db
    .prepare('SELECT id, user_id, user_email, user_name FROM publish_tokens WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(await sha256Hex(token))
    .first()
  if (!row) return null
  await db.prepare('UPDATE publish_tokens SET last_used_at = ? WHERE id = ?').bind(Date.now(), row.id).run()
  return { id: String(row.user_id), email: String(row.user_email), name: String(row.user_name), image: null }
}
