/**
 * Color theme. The visitor's *choice* is "system" (the default: follow the device), "light" or "dark", kept in
 * localStorage; what the page gets is always a concrete `data-theme` on <html>.
 *
 * Dependency-free, like payload.ts, because three parties must agree on it: the no-flash snippet in index.html
 * (which mirrors `resolveTheme` before the first paint), the hook that applies changes (src/hooks/useTheme.ts), and
 * the tests.
 */
export type ThemeMode = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark']
export const THEME_STORAGE_KEY = 'brc.theme.v1'
/** The media query "system" follows. */
export const DARK_QUERY = '(prefers-color-scheme: dark)'

/** Browser-chrome color per theme (the `theme-color` meta), = the page background. */
export const THEME_COLOR: Record<Theme, string> = { light: '#f6f6f8', dark: '#0a0a0b' }

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark'
}

/** The theme a mode resolves to, given whether the device currently asks for dark. */
export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): Theme {
  if (mode === 'system') return systemPrefersDark ? 'dark' : 'light'
  return mode
}

/** The stored mode; "system" when nothing — or something unknown — is stored, or when there is no storage to read. */
export function readThemeMode(storage: Pick<Storage, 'getItem'> | null): ThemeMode {
  const raw = storage?.getItem(THEME_STORAGE_KEY)
  return isThemeMode(raw) ? raw : 'system'
}
