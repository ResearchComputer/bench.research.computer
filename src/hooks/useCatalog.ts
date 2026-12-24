import { createContext, useContext } from 'react'
import type { HfModelLookup, Model } from '../types'

export type CatalogStatus = 'loading' | 'ready' | 'error'

export interface CatalogContextValue {
  /** Built-in models first (src/data/catalog.ts), then the ones visitors added from Hugging Face, newest first. */
  models: Model[]
  /** `loading` until `GET /api/models` settled; `error` when it failed — the built-in half still works. */
  status: CatalogStatus
  get: (id: string) => Model | undefined
  /** Re-fetches the Hugging Face half (after a failed first load, or an add from another tab). */
  refresh: () => Promise<void>
  /** Verifies a Hub repository and previews it (signed in): 404 `MODEL_NOT_FOUND`, 422 `UNSUPPORTED_PIPELINE`, 502 `HF_UNAVAILABLE`. */
  lookup: (hfId: string) => Promise<HfModelLookup>
  /** Adds a Hub repository to the site (signed in) and makes it available to every page immediately. */
  add: (hfId: string) => Promise<{ model: Model; created: boolean }>
}

export const CatalogContext = createContext<CatalogContextValue | null>(null)

export function useCatalog(): CatalogContextValue {
  const value = useContext(CatalogContext)
  if (!value) throw new Error('useCatalog() must be used inside <CatalogProvider>')
  return value
}
