import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../hooks/useAuth'
import { adaLoginUrl } from '../lib/auth'
import { XIcon } from './icons'

/**
 * Sign-in dialog backed exclusively by Ada AI OAuth 2.0 + PKCE.
 * Rendered only while open — its state is therefore the state of one dialog session.
 */
export function AuthModal() {
  const { modal, closeModal } = useAuth()
  const [redirecting, setRedirecting] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal()
    }
    document.addEventListener('keydown', onKey)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const timer = window.setTimeout(() => buttonRef.current?.focus(), 20)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      window.clearTimeout(timer)
    }
  }, [closeModal])

  const startLogin = () => {
    if (redirecting) return
    setRedirecting(true)
    window.location.assign(adaLoginUrl())
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" onClick={closeModal} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        className="card shadow-pop w-full max-w-md p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="auth-title" className="text-lg font-semibold tracking-tight">
              {modal.intent}
            </h2>
            <p className="mt-1 text-xs text-text-muted">
              Sign in with your Ada AI account via OAuth. Sessions are stored as first-party cookies on this domain; your email is never shown publicly.
            </p>
          </div>
          <button type="button" onClick={closeModal} aria-label="Close" className="btn-ghost btn-icon">
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-3">
          {modal.error ? (
            <p role="alert" className="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
              {modal.error}
            </p>
          ) : null}

          <button ref={buttonRef} type="button" onClick={startLogin} disabled={redirecting} className="btn-primary w-full">
            {redirecting ? 'Redirecting…' : 'Continue with Ada AI'}
          </button>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-text-faint">
          Publishing a result stores only the measurements, the endpoint’s hostname, and an anonymous tag — never your API key or the full endpoint URL.
        </p>
      </div>
    </div>
  )
}
