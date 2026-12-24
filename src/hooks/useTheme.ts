import { useSyncExternalStore } from 'react'
import { DARK_QUERY, THEME_COLOR, THEME_STORAGE_KEY, type Theme, type ThemeMode, isThemeMode, readThemeMode, resolveTheme } from '../lib/theme'

export type { Theme, ThemeMode } from '../lib/theme'

interface ThemeSnapshot {
  /** The visitor's choice. */
  mode: ThemeMode
  /** What the page currently shows. */
  theme: Theme
}

const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null
const systemDark = () => media?.matches ?? false

function current(): ThemeSnapshot {
  let mode: ThemeMode = 'system'
  try {
    mode = readThemeMode(localStorage)
  } catch {
    /* storage blocked — follow the device */
  }
  // <html> already carries what the no-flash snippet in index.html resolved; trust it, so the first render can never
  // disagree with what was painted.
  const applied = document.documentElement.dataset.theme
  const theme: Theme = isThemeMode(applied) && applied !== 'system' ? applied : resolveTheme(mode, systemDark())
  return { mode, theme }
}

let snapshot: ThemeSnapshot = current()
const listeners = new Set<() => void>()

function commit(next: ThemeSnapshot) {
  snapshot = next
  document.documentElement.dataset.theme = next.theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[next.theme])
  for (const listener of listeners) listener()
}

function onSystemChange() {
  if (snapshot.mode === 'system') commit({ mode: 'system', theme: resolveTheme('system', systemDark()) })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) media?.addEventListener('change', onSystemChange)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) media?.removeEventListener('change', onSystemChange)
  }
}

/** Set and keep the visitor's choice; "system" follows the device again. */
export function setThemeMode(mode: ThemeMode) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode)
  } catch {
    /* storage blocked: applies to this page only */
  }
  commit({ mode, theme: resolveTheme(mode, systemDark()) })
}

/** The theme state, live: re-renders when the choice or (under "system") the device preference changes. */
export function useTheme(): ThemeSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot)
}
