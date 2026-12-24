import { METHODOLOGY_PATH } from '../lib/routing'
import { cn } from '../lib/format'
import { AuthMenu } from './AuthMenu'
import { Logo } from './icons'
import { Link } from './Link'
import { ThemeMenu } from './ThemeMenu'

// Below sm the nav would not fit next to the theme control and "Sign in", so the secondary link gives way there:
// the methodology page is still one tap away from the index, from every model page and from the footer.
const NAV_ITEMS: Array<{ label: string; to: string; className?: string }> = [
  { label: 'Models', to: '/' },
  { label: 'Methodology', to: METHODOLOGY_PATH, className: 'hidden sm:inline-block' },
]

export function Nav() {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-bg/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between px-4">
        <Link to="/" className="flex items-center gap-2.5 text-sm font-semibold tracking-tight">
          <Logo />
          {/* The full domain does not fit next to the links on a phone: the wordmark shortens to "bench" below sm. */}
          <span>
            bench<span className="hidden text-text-muted sm:inline">.research</span>
            <span className="hidden text-text-faint sm:inline">.computer</span>
          </span>
        </Link>
        <nav className="flex items-center gap-0.5 text-sm sm:gap-1">
          {NAV_ITEMS.map((item) => (
            <Link key={item.label} to={item.to} className={cn(navCls(item.to), item.className)}>
              {item.label}
            </Link>
          ))}
          <span className="mx-1 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
          <ThemeMenu />
          <AuthMenu />
        </nav>
      </div>
    </header>
  )
}

function navCls(to: string): string {
  // Pathname only, so the item stays active while an in-page #hash anchor is being used.
  const path = window.location.pathname
  const active = to === '/' ? path === '/' : path === to
  return cn('rounded-md px-2.5 py-1.5 transition-colors hover:bg-surface-3 hover:text-text sm:px-3', active ? 'text-text' : 'text-text-muted')
}
