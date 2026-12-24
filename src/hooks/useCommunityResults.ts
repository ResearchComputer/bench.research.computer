import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { api, describeApiError } from '../lib/api'
import type { CommunityResult, PublishPayload } from '../types'

export type LoadStatus = 'loading' | 'ready' | 'error'

/**
 * Published (community) results for one model, loaded from the Worker's D1-backed API.
 * Re-fetches when the signed-in user changes, because the server marks rows as `mine` per visitor.
 */
export function useCommunityResults(modelId: string, userId: string | null) {
  const [results, setResults] = useState<CommunityResult[]>([])
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, refresh] = useReducer((n: number) => n + 1, 0)
  const requestSeq = useRef(0)

  useEffect(() => {
    const seq = ++requestSeq.current
    api
      .results(modelId)
      .then(({ results }) => {
        if (seq !== requestSeq.current) return
        setResults(results)
        setStatus('ready')
        setError(null)
      })
      .catch((err: unknown) => {
        if (seq !== requestSeq.current) return
        setStatus('error')
        setError(describeApiError(err))
      })
    // `userId` is a deliberate dependency: the listing is viewer-dependent (`mine` flags).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelId, userId, refreshKey])

  const publish = useCallback(
    async (payload: PublishPayload): Promise<{ result: CommunityResult; replaced: string[] }> => {
      const { result, replaced } = await api.publish(modelId, payload)
      setResults((prev) => [result, ...prev.filter((r) => r.id !== result.id && !replaced.includes(r.id))])
      return { result, replaced }
    },
    [modelId],
  )

  const remove = useCallback(async (id: string) => {
    await api.remove(id)
    setResults((prev) => prev.filter((r) => r.id !== id))
  }, [])

  return { results, status, error, reload: refresh, publish, remove }
}
