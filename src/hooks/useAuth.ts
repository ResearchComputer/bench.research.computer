import { createContext, useContext } from 'react'
import type { AuthUser } from '../lib/auth'

export interface AuthModalState {
  open: boolean
  /** Headline shown in the modal, e.g. "Sign in to publish your result". */
  intent: string
  /** Optional OAuth error message shown inline in the modal. */
  error: string | null
}

export interface AuthContextValue {
  user: AuthUser | null
  /** True until the first session lookup (`GET /api/me`) has settled. */
  pending: boolean
  modal: AuthModalState
  /** Opens the Ada AI sign-in modal. */
  openSignIn: (opts?: { intent?: string; error?: string | null }) => void
  closeModal: () => void
  signOut: () => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth() must be used inside <AuthProvider>')
  return value
}
