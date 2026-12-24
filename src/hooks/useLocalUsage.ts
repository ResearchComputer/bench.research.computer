import { useEffect, useSyncExternalStore } from 'react'
import { USAGE_EVENT, USAGE_KEY, loadLocalUsage, syncUsage, type LocalUsageRow } from '../lib/usage'
import { useAuth } from './useAuth'

const EMPTY: LocalUsageRow[] = []
let cache: { raw: string | null; rows: LocalUsageRow[] } | null = null

/** Parsed ledger rows, cached by the raw string so snapshots stay referentially stable between changes. */
function read(): LocalUsageRow[] {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(USAGE_KEY)
  } catch {
    /* private mode — treat as empty */
  }
  if (cache && cache.raw === raw) return cache.rows
  cache = { raw, rows: raw ? loadLocalUsage() : EMPTY }
  return cache.rows
}

function subscribe(cb: () => void): () => void {
  window.addEventListener(USAGE_EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(USAGE_EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}

/** This browser's token ledger (brc.usage.v1), live: re-renders when a run is recorded or a report is acknowledged. */
export function useLocalUsage(): LocalUsageRow[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY)
}

/** Signed in → report whatever this browser has not sent yet (runs made offline or before signing in). Mount once. */
export function useUsageSync(): void {
  const { user } = useAuth()
  const id = user?.id ?? null
  useEffect(() => {
    if (id) void syncUsage()
  }, [id])
}
