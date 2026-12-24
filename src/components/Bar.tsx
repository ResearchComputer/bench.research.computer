import { cn } from '../lib/format'

export function Bar({ ratio, tone = 'accent', className }: { ratio: number; tone?: 'accent' | 'muted'; className?: string }) {
  const pct = Number.isFinite(ratio) ? Math.max(2, Math.min(100, ratio * 100)) : 0
  return (
    <div className={cn('h-1 w-full overflow-hidden rounded-full bg-surface-3', className)}>
      <div
        className={cn(
          'h-full rounded-full transition-[width] duration-500 ease-out',
          tone === 'accent' ? 'bg-accent' : 'bg-text-faint',
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}
