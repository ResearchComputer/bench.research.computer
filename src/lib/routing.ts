import { hfIdToSlug } from './hf'

export type Route =
  { kind: 'index' } | { kind: 'methodology' } | { kind: 'model'; modelId: string } | { kind: 'automations' } | { kind: 'dashboard' }

const MODEL_ROUTE = /^\/models\/([^/]+)\/providers\/?$/
/** `/models/Qwen/Qwen3-32B/providers` — a Hub id typed straight into the address bar — resolves to the model's slug. */
const HF_MODEL_ROUTE = /^\/models\/([^/]+)\/([^/]+)\/providers\/?$/
export const AUTOMATIONS_PATH = '/automations'
export const DASHBOARD_PATH = '/dashboard'
export const METHODOLOGY_PATH = '/methodology'

/** The route depends on the pathname only: `?query` and `#hash` are ignored (a model page may carry a `#community-…` anchor). */
export function parseRoute(path: string): Route {
  const pathname = path.replace(/[?#].*$/, '')
  const m = MODEL_ROUTE.exec(pathname)
  if (m) return { kind: 'model', modelId: decodeURIComponent(m[1]) }
  const hf = HF_MODEL_ROUTE.exec(pathname)
  if (hf) return { kind: 'model', modelId: hfIdToSlug(`${decodeURIComponent(hf[1])}/${decodeURIComponent(hf[2])}`) }
  if (pathname === AUTOMATIONS_PATH || pathname === `${AUTOMATIONS_PATH}/`) return { kind: 'automations' }
  if (pathname === DASHBOARD_PATH || pathname === `${DASHBOARD_PATH}/`) return { kind: 'dashboard' }
  if (pathname === METHODOLOGY_PATH || pathname === `${METHODOLOGY_PATH}/`) return { kind: 'methodology' }
  return { kind: 'index' }
}

export function modelPath(modelId: string): string {
  return `/models/${encodeURIComponent(modelId)}/providers`
}

/**
 * Client-side navigation. pushState does not scroll, so we do it ourselves: a target with a #hash is
 * scrolled into view once the new route has rendered; anything else starts at the top of the page.
 */
export function navigate(to: string): void {
  window.history.pushState(null, '', to)
  window.dispatchEvent(new Event('route-change'))

  const hash = to.split('#')[1]
  if (!hash) {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    return
  }
  const target = () => document.getElementById(decodeURIComponent(hash))
  const scroll = () => target()?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  if (target()) scroll()
  else requestAnimationFrame(() => requestAnimationFrame(scroll))
}
