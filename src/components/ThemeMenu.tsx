import { useEffect, useRef, useState, type ComponentType, type SVGProps } from 'react'
import { setThemeMode, useTheme, type ThemeMode } from '../hooks/useTheme'
import { CheckIcon, MonitorIcon, MoonIcon, SunIcon } from './icons'

const OPTIONS: Array<{ id: ThemeMode; label: string; hint: string; icon: ComponentType<SVGProps<SVGSVGElement>> }> = [
  { id: 'system', label: 'System', hint: 'follows the device', icon: MonitorIcon },
  { id: 'light', label: 'Light', hint: 'always light', icon: SunIcon },
  { id: 'dark', label: 'Dark', hint: 'always dark', icon: MoonIcon },
]

const labelOf = (mode: ThemeMode) => OPTIONS.find((o) => o.id === mode)?.label ?? 'System'

/**
 * The nav's theme control: one button showing a sun or a moon for the theme in use, opening the three-way choice.
 * "System" (the default) follows the device; Light and Dark override it. The choice is kept in this browser.
 */
export function ThemeMenu() {
  const { mode, theme } = useTheme()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Color theme: ${labelOf(mode)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Color theme"
        className="flex h-8 w-8 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-3 hover:text-text"
      >
        {theme === 'dark' ? <MoonIcon className="h-4 w-4" /> : <SunIcon className="h-4 w-4" />}
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Color theme"
          className="absolute right-0 top-full z-40 mt-1 w-64 rounded-xl border border-border-strong bg-surface p-1 shadow-pop"
        >
          {OPTIONS.map((o) => {
            const active = mode === o.id
            return (
              <button
                key={o.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  setThemeMode(o.id)
                  setOpen(false)
                }}
                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-text-muted transition-colors hover:bg-surface-3 hover:text-text"
              >
                <o.icon className="h-3.5 w-3.5 shrink-0" />
                <span className="flex-1">
                  <span className={active ? 'font-medium text-text' : ''}>{o.label}</span>
                  <span className="ml-2 text-xs text-text-faint">{o.hint}</span>
                </span>
                {active ? <CheckIcon className="h-3.5 w-3.5 shrink-0 text-accent-text" /> : null}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
