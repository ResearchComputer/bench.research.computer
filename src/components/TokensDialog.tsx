import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { api, describeApiError, type PublishToken } from '../lib/api'
import { cn, fmtDate, fmtRelative } from '../lib/format'
import { XIcon } from './icons'

/**
 * "Publish tokens" dialog — lets a signed-in user create/inspect/revoke `brc_pub_…` tokens for the
 * CLI. Loaded lazily by AuthMenu so it stays off the first-load bundle.
 */
export function TokensDialog({ onClose }: { onClose: () => void }) {
  const [tokens, setTokens] = useState<PublishToken[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<'create' | string | null>(null)
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    inputRef.current?.focus()
    api
      .tokens()
      .then(({ tokens: list }) => setTokens(list.filter((t) => t.revokedAt === null)))
      .catch((err) => setError(describeApiError(err)))
  }, [])

  async function create(e: FormEvent) {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy('create')
    setError(null)
    try {
      const { token, secret: value } = await api.createToken(trimmed)
      setTokens((list) => [...(list ?? []), token].sort((a, b) => b.createdAt - a.createdAt))
      setSecret({ name: token.name, secret: value })
      setName('')
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(null)
    }
  }

  async function revoke(id: string) {
    if (busy) return
    setBusy(id)
    setError(null)
    try {
      await api.revokeToken(id)
      const revoked = tokens?.find((t) => t.id === id)
      setTokens((list) => (list ?? []).filter((t) => t.id !== id))
      if (secret && revoked?.name === secret.name) setSecret(null)
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(null)
    }
  }

  async function copy() {
    if (!secret) return
    try {
      await navigator.clipboard.writeText(secret.secret)
      setCopied(true)
    } catch {
      /* clipboard unavailable — the user can still select the text */
    }
  }

  // Portal: the menu lives inside the sticky header, whose backdrop-filter would otherwise become the
  // containing block for this fixed-position overlay (confining it to the 56px-tall nav bar).
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tokens-title"
        className="card shadow-pop max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="tokens-title" className="text-lg font-semibold tracking-tight">
              Publish tokens
            </h2>
            <p className="mt-1 text-xs text-text-muted">
              For the bench CLI. A token can publish results as you — nothing else. Keep it in an environment variable, not in a file.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="btn-ghost btn-icon">
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        {secret ? (
          <div className="mt-5 rounded-lg border border-focus/40 bg-accent-soft p-3">
            <div className="text-xs font-medium text-text">Token for “{secret.name}” — copy it now, it is shown only once.</div>
            <code className="mt-2 block break-all rounded bg-bg/60 px-2 py-1.5 font-mono text-xs text-text select-all">{secret.secret}</code>
            <div className="mt-2 flex items-center gap-2 text-xs text-text-muted">
              <button type="button" className="btn-primary text-xs" onClick={copy}>
                {copied ? 'Copied' : 'Copy'}
              </button>
              <span>Then point the CLI at it: <code className="font-mono">--publish --token-env BENCH_PUBLISH_TOKEN</code>.</span>
            </div>
          </div>
        ) : null}

        <form onSubmit={create} className="mt-4 flex items-end gap-2">
          <label className="block flex-1">
            <span className="label">New token</span>
            <input
              ref={inputRef}
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              placeholder="e.g. my-laptop"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>
          <button type="submit" className="btn-primary text-xs" disabled={busy !== null || !name.trim()}>
            {busy === 'create' ? 'Creating…' : 'Create'}
          </button>
        </form>

        {error ? (
          <p role="alert" className="mt-3 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
            {error}
          </p>
        ) : null}

        <div className="mt-5">
          <div className="label">Active tokens</div>
          {tokens === null && !error ? (
            <div className="mt-1 h-8 animate-pulse rounded-md bg-surface-2" aria-label="Loading tokens" />
          ) : tokens && tokens.length > 0 ? (
            <ul className="mt-1 divide-y divide-border rounded-lg border border-border">
              {tokens.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-text">{t.name}</div>
                    <div className="text-text-faint">
                      created {fmtDate(t.createdAt)}
                      {t.lastUsedAt ? ` · last used ${fmtRelative(t.lastUsedAt)}` : ' · never used'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={cn('btn-ghost shrink-0 text-xs text-danger')}
                    disabled={busy !== null}
                    onClick={() => revoke(t.id)}
                  >
                    {busy === t.id ? 'Revoking…' : 'Revoke'}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-text-faint">No active tokens yet.</p>
          )}
        </div>

        <div className="mt-5">
          <div className="label">Usage</div>
          {/* One logical line (soft-wrapped), so the command copies exactly as it runs. */}
          <code className="block overflow-x-auto rounded-lg border border-border bg-surface-2 px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap text-text">
            npx tsx scripts/benchmark.ts --config bench.config.json --publish --token-env BENCH_PUBLISH_TOKEN
          </code>
        </div>
      </div>
    </div>,
    document.body,
  )
}
