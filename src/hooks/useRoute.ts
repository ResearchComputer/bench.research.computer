import { useMemo, useSyncExternalStore } from 'react'
import { parseRoute, type Route } from '../lib/routing'

function subscribe(cb: () => void): () => void {
  window.addEventListener('popstate', cb)
  window.addEventListener('route-change', cb)
  return () => {
    window.removeEventListener('popstate', cb)
    window.removeEventListener('route-change', cb)
  }
}

function getSnapshot(): string {
  return window.location.pathname + window.location.search + window.location.hash
}

function getServerSnapshot(): string {
  return '/'
}

/** Path-based client-side routing: /, /methodology, /automations, /dashboard and /models/:id/providers. */
export function useRoute(): Route {
  const path = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  return useMemo(() => parseRoute(path), [path])
}
