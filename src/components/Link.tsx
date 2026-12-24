import type { AnchorHTMLAttributes, MouseEvent } from 'react'
import { cn } from '../lib/format'
import { navigate } from '../lib/routing'

interface Props extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  to: string
  active?: boolean
}

/** Anchor that performs client-side navigation for normal left clicks, real navigation otherwise. */
export function Link({ to, active, className, onClick, children, ...rest }: Props) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(to)
  }
  return (
    <a href={to} className={cn(className, active && 'text-text')} onClick={handle} {...rest}>
      {children}
    </a>
  )
}
