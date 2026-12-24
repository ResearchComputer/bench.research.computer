import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useAuth } from '../hooks/useAuth'
import { useBenchDialog } from '../hooks/useBenchDialog'
import { cn } from '../lib/format'
import { AUTOMATIONS_PATH, DASHBOARD_PATH } from '../lib/routing'
import { ChevronDownIcon, KeyIcon, PlayIcon, RepeatIcon, SignOutIcon, ZapIcon } from './icons'
import { Link } from './Link'

/** Publish-token management is only needed once in a while — keep it out of the first-load bundle. */
const TokensDialog = lazy(() => import('./TokensDialog').then((m) => ({ default: m.TokensDialog })))

/** Nav widget: "Sign in" when signed out, otherwise the user's name with an account menu. */
export function AuthMenu() {
  const { user, pending, openSignIn, signOut } = useAuth()
  const { open: openBench } = useBenchDialog()
  const [open, setOpen] = useState(false)
  const [tokensOpen, setTokensOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (pending) {
    return <span aria-label="Checking session" className="h-8 w-20 animate-pulse rounded-md bg-surface-2" />
  }

  if (!user) {
    return (
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => openSignIn()}
      >
        Sign in
      </button>
    )
  }

  const displayName = user.name?.trim() || user.email
  const initial = (displayName[0] ?? '?').toUpperCase()
  const item = 'flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[13px] text-text-muted transition-colors hover:bg-surface-3 hover:text-text'

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex items-center gap-2 rounded-md border border-border bg-surface-2 py-1 pl-1 pr-2 text-xs text-text transition-colors hover:border-border-strong"
      >
        <span className="flex h-6 w-6 items-center justify-center rounded bg-accent-soft text-xs font-semibold text-accent-text">
          {initial}
        </span>
        <span className="max-w-[10rem] truncate">{displayName}</span>
        <ChevronDownIcon className="h-3 w-3 text-text-faint" />
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 top-full z-40 mt-1 w-64 rounded-xl border border-border-strong bg-surface p-1 shadow-pop">
          <div className="px-3 py-2">
            <div className="truncate text-sm text-text">{user.name || user.email}</div>
            {user.name ? <div className="truncate text-xs text-text-faint">{user.email}</div> : null}
          </div>
          <div className="my-1 h-px bg-border" aria-hidden="true" />
          <Link
            to={DASHBOARD_PATH}
            role="menuitem"
            className={item}
            onClick={() => setOpen(false)}
          >
            <ZapIcon className="h-3.5 w-3.5" /> Your dashboard
          </Link>
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              setOpen(false)
              openBench()
            }}
          >
            <PlayIcon className="h-3.5 w-3.5" /> Bench a model
          </button>
          <Link
            to={AUTOMATIONS_PATH}
            role="menuitem"
            className={item}
            onClick={() => setOpen(false)}
          >
            <RepeatIcon className="h-3.5 w-3.5" /> Your automations
          </Link>
          <button
            type="button"
            role="menuitem"
            className={item}
            onClick={() => {
              setOpen(false)
              setTokensOpen(true)
            }}
          >
            <KeyIcon className="h-3.5 w-3.5" /> Publish tokens
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            className={cn(item, 'disabled:opacity-50')}
            onClick={async () => {
              setBusy(true)
              try {
                await signOut()
              } finally {
                setBusy(false)
                setOpen(false)
              }
            }}
          >
            <SignOutIcon className="h-3.5 w-3.5" />
            {busy ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      ) : null}
      {tokensOpen ? (
        <Suspense fallback={null}>
          <TokensDialog onClose={() => setTokensOpen(false)} />
        </Suspense>
      ) : null}
    </div>
  )
}
