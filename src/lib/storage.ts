import type { BenchmarkResult, Endpoint } from '../types'

const KEYS = {
  endpoints: 'brc.endpoints.v1',
  results: 'brc.results.v1',
} as const

function load<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* quota or private mode — ignore */
  }
}

export const storage = {
  loadEndpoints: (): Endpoint[] => load<Endpoint[]>(KEYS.endpoints) ?? [],
  saveEndpoints: (v: Endpoint[]) => save(KEYS.endpoints, v),
  loadResults: (): BenchmarkResult[] => load<BenchmarkResult[]>(KEYS.results) ?? [],
  saveResults: (v: BenchmarkResult[]) => save(KEYS.results, v),
  clearAll: () => {
    localStorage.removeItem(KEYS.endpoints)
    localStorage.removeItem(KEYS.results)
  },
}
