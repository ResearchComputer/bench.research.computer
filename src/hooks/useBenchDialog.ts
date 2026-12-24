import { createContext, useContext } from 'react'

/** What "Bench a model" is opened with. */
export interface BenchTarget {
  /** A model on this site: its name starts in the model field, already resolved. */
  modelId?: string
  /** A Hub-shaped id (a not-found page's "Bench …" button): it starts in the model field and is looked up. */
  hfId?: string
}

/**
 * "Bench a model" — the one form that pairs a model with an endpoint and runs it. Owned by App's shell (which holds
 * the endpoint list and the catalog) and consumed wherever the dialog is opened from, so it is rendered once, lazily.
 * Signed-in only: asked for signed out, it resumes once the sign-in modal has done its job.
 */
export interface BenchDialogApi {
  open: (target?: BenchTarget) => void
}

export const BenchDialogContext = createContext<BenchDialogApi | null>(null)

export function useBenchDialog(): BenchDialogApi {
  const value = useContext(BenchDialogContext)
  if (!value) throw new Error('useBenchDialog() must be used inside <BenchDialogContext.Provider>')
  return value
}
