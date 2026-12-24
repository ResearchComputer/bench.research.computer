import { useCallback, useRef, useState } from 'react'
import { describeError, isAbortError } from '../lib/http'
import { runBenchmark, type Progress } from '../lib/benchmark'
import type { BenchmarkResult, Endpoint } from '../types'

export type RunStatus = 'idle' | 'running' | 'success' | 'error'

export interface BenchmarkRunState {
  status: RunStatus
  /** Endpoint currently being benchmarked (or the last one run). */
  endpointId: string | null
  progress: Progress | null
  error: string | null
  /** Tail of the text currently being streamed, for a live ticker. */
  liveText: string
  run: (endpoint: Endpoint, catalogModelId: string, reps: number) => Promise<BenchmarkResult | null>
  cancel: () => void
  reset: () => void
}

export function useBenchmark(): BenchmarkRunState {
  const [status, setStatus] = useState<RunStatus>('idle')
  const [endpointId, setEndpointId] = useState<string | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [liveText, setLiveText] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const tokenRef = useRef('')

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setStatus('idle')
    setProgress(null)
    setLiveText('')
  }, [])

  const reset = useCallback(() => {
    setStatus('idle')
    setProgress(null)
    setError(null)
    setLiveText('')
  }, [])

  const run = useCallback(async (endpoint: Endpoint, catalogModelId: string, reps: number) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setStatus('running')
    setEndpointId(endpoint.id)
    setError(null)
    setProgress(null)
    tokenRef.current = ''
    setLiveText('')

    try {
      const result = await runBenchmark(endpoint, {
        catalogModelId,
        reps,
        signal: controller.signal,
        onProgress: (p) => {
          if (!p.done) {
            tokenRef.current = ''
            setLiveText('')
          }
          setProgress(p)
        },
        onToken: (t) => {
          tokenRef.current = (tokenRef.current + t).slice(-240)
          setLiveText(tokenRef.current)
        },
      })
      if (abortRef.current === controller) {
        setStatus('success')
        abortRef.current = null
      }
      return result
    } catch (e) {
      if (isAbortError(e)) return null
      setStatus('error')
      setError(describeError(e))
      return null
    }
  }, [])

  return { status, endpointId, progress, error, liveText, run, cancel, reset }
}
