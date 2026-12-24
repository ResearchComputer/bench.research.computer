import type { ReactNode } from 'react'
import { cn } from '../lib/format'

type Tone = 'neutral' | 'accent' | 'measured' | 'success' | 'danger' | 'outline' | 'community'

/**
 * One look per kind of row: `accent` = measured by the Worker on a schedule, `community` / `success` = published,
 * `measured` = the visitor's own run, `neutral` = everything else. A label chip: 11px is deliberate, so a row of
 * badges stays quieter than the numbers beside it.
 */
const TONES: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-text-muted',
  accent: 'bg-accent-soft text-accent-text',
  measured: 'bg-surface-3 text-text ring-1 ring-inset ring-border-strong',
  community: 'bg-success/10 text-success',
  success: 'bg-success/10 text-success',
  danger: 'bg-danger/10 text-danger',
  outline: 'border border-border text-text-muted',
}

export function Badge({ tone = 'neutral', className, title, children }: { tone?: Tone; className?: string; title?: string; children: ReactNode }) {
  return (
    <span
      title={title}
      className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4', TONES[tone], className)}
    >
      {children}
    </span>
  )
}
