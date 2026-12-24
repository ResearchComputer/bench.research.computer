import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { clearPendingAuthAction, describeAuthError, type AuthUser } from '../lib/auth'
import { AuthContext, type AuthContextValue, type AuthModalState } from '../hooks/useAuth'
import { AuthModal } from './AuthModal'

const CLOSED: AuthModalState = { open: false, intent: 'Sign in', error: null }

function readInitialAuthError(): string | null {
  if (typeof window === 'undefined') return null
  const url = new URL(window.location.href)
  const code = url.searchParams.get('auth_error')
  if (!code) return null
  url.searchParams.delete('auth_error')
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  return describeAuthError(code)
}

/**
 * Session state (from this origin's `/api/me`) plus the Ada AI sign-in modal.
 * Wrap the app once; consumers call `useAuth()`.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [pending, setPending] = useState(true)
  const [modal, setModal] = useState<AuthModalState>(() => {
    const error = readInitialAuthError()
    return error ? { open: true, intent: 'Sign in', error } : CLOSED
  })

  // Initial session: one cheap same-origin request; any failure just means "signed out for now".
  useEffect(() => {
    let cancelled = false
    api
      .me()
      .then(({ user }) => {
        if (!cancelled) setUser(user)
      })
      .catch(() => {
        if (!cancelled) setUser(null)
      })
      .finally(() => {
        if (!cancelled) setPending(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const openSignIn = useCallback<AuthContextValue['openSignIn']>((opts) => {
    setModal({ open: true, intent: opts?.intent ?? 'Sign in', error: opts?.error ?? null })
  }, [])

  const closeModal = useCallback(() => {
    clearPendingAuthAction()
    setModal(CLOSED)
  }, [])

  const signOut = useCallback<AuthContextValue['signOut']>(async () => {
    try {
      await api.signOut()
    } finally {
      setUser(null)
    }
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({ user, pending, modal, openSignIn, closeModal, signOut }),
    [user, pending, modal, openSignIn, closeModal, signOut],
  )

  return (
    <AuthContext.Provider value={value}>
      {children}
      {modal.open ? <AuthModal /> : null}
    </AuthContext.Provider>
  )
}
