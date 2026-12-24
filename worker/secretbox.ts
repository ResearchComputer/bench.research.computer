/**
 * Encryption at rest for the one thing the Worker must keep secret on behalf of a user: the API key
 * (and full base URL) of a scheduled endpoint. AES-256-GCM through WebCrypto; the key comes from the
 * `BENCH_ENCRYPTION_KEY` Worker secret and is never derived from anything user-controlled.
 *
 * Rotating that secret makes every stored schedule undecryptable — `scripts/deploy.mjs` therefore only
 * sets it when the Worker does not have one yet.
 */
import type { Env } from './env'

export const ENCRYPTION_KEY_VAR = 'BENCH_ENCRYPTION_KEY'

export class SecretNotConfiguredError extends Error {
  constructor() {
    super(`${ENCRYPTION_KEY_VAR} is not set on this Worker; scheduled runs are disabled until it is (openssl rand -base64 32).`)
    this.name = 'SecretNotConfiguredError'
  }
}

export interface SecretBox {
  /** `base64(iv ‖ ciphertext)`, unusable for any other `aad` (we bind it to the row id + user id). */
  encrypt(plain: string, aad: string): Promise<string>
  decrypt(sealed: string, aad: string): Promise<string>
}

/** Accepts base64 (std or url-safe), hex, or any raw text of ≥ 32 characters — all normalised to key material. */
export function keyMaterial(secret: string | undefined | null): Uint8Array | null {
  const s = (secret ?? '').trim()
  if (!s) return null
  if (/^[0-9a-f]{32,}$/i.test(s) && s.length % 2 === 0) {
    const bytes = new Uint8Array(s.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
    return bytes
  }
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(b64) && b64.length % 4 === 0) {
    try {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      if (bytes.length >= 16) return bytes
    } catch {
      /* not base64 after all */
    }
  }
  const raw = new TextEncoder().encode(s)
  return raw.length >= 32 ? raw : null
}

export function encryptionConfigured(env: Record<string, unknown>): boolean {
  return keyMaterial(env[ENCRYPTION_KEY_VAR] as string | undefined) !== null
}

async function deriveKey(material: Uint8Array): Promise<CryptoKey> {
  const key = await crypto.subtle.digest('SHA-256', material)
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/** The box for this Worker, or null when the secret is missing/too short. */
export async function openBox(env: Env | Record<string, unknown>): Promise<SecretBox | null> {
  const material = keyMaterial((env as Record<string, unknown>)[ENCRYPTION_KEY_VAR] as string | undefined)
  if (!material) return null
  const key = await deriveKey(material)
  const enc = new TextEncoder()
  const dec = new TextDecoder()
  const toB64 = (bytes: Uint8Array) => {
    let s = ''
    for (const b of bytes) s += String.fromCharCode(b)
    return btoa(s)
  }
  const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  return {
    async encrypt(plain, aad) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(plain)))
      const out = new Uint8Array(iv.length + ct.length)
      out.set(iv, 0)
      out.set(ct, iv.length)
      return toB64(out)
    },
    async decrypt(sealed, aad) {
      const bytes = fromB64(sealed)
      if (bytes.length <= 12) throw new Error('sealed secret is truncated')
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(aad) }, key, bytes.slice(12))
      return dec.decode(plain)
    },
  }
}

/** Throws SecretNotConfiguredError when the Worker cannot store keys. */
export async function requireBox(env: Env | Record<string, unknown>): Promise<SecretBox> {
  const box = await openBox(env)
  if (!box) throw new SecretNotConfiguredError()
  return box
}
