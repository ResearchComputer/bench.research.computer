import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { MODELS } from '../data/catalog'
import { api } from '../lib/api'
import type { Model } from '../types'
import { CatalogContext, type CatalogContextValue, type CatalogStatus } from '../hooks/useCatalog'

/**
 * The catalog the pages read: the models built into the bundle (src/data/catalog.ts) plus the ones visitors
 * added from Hugging Face (`GET /api/models`, once per page load). Wrap the app once; consumers call
 * `useCatalog()`. A model page for an id that is still being fetched waits instead of showing a 404, and if
 * the registry cannot be reached the built-in half keeps working on its own.
 */
export function CatalogProvider({ children }: { children: ReactNode }) {
  const [added, setAdded] = useState<Model[]>([])
  const [status, setStatus] = useState<CatalogStatus>('loading')

  const refresh = useCallback(async () => {
    const { models } = await api.models()
    setAdded(models)
    setStatus('ready')
  }, [])

  useEffect(() => {
    let cancelled = false
    api
      .models()
      .then(({ models }) => {
        if (cancelled) return
        setAdded(models)
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const models = useMemo<Model[]>(() => [...MODELS, ...added.filter((m) => !MODELS.some((b) => b.id === m.id))], [added])
  const byId = useMemo(() => new Map(models.map((m) => [m.id, m] as const)), [models])

  const value = useMemo<CatalogContextValue>(
    () => ({
      models,
      status,
      get: (id) => byId.get(id),
      refresh: async () => {
        try {
          await refresh()
        } catch {
          setStatus('error')
        }
      },
      lookup: async (hfId) => (await api.lookupModel(hfId)).lookup,
      add: async (hfId) => {
        const result = await api.addModel(hfId)
        setAdded((list) => (list.some((m) => m.id === result.model.id) ? list : [result.model, ...list]))
        return result
      },
    }),
    [models, byId, status, refresh],
  )

  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
}
