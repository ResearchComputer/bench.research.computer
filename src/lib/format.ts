/** `null` (no measurement) renders as an em dash, like a non-finite value. */
export function fmtMs(ms: number | null, digits = 0): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${ms.toFixed(digits)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

export function fmtSecs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  return `${(ms / 1000).toFixed(2)} s`
}

export function fmtTps(tps: number | null): string {
  if (tps == null || !Number.isFinite(tps)) return '—'
  return `${tps >= 100 ? tps.toFixed(0) : tps.toFixed(1)} tok/s`
}

export function fmtPrice(p: number | null): string {
  if (p == null) return '—'
  if (p === 0) return 'Free'
  return `$${p < 1 ? p.toFixed(3) : p.toFixed(2)}`
}

/** Token counts: thousands separators up to 10K, then "12.3K" / "1.23M" like fmtCtx. */
export function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '—'
  const compact = (v: number, unit: string, digits: number) => `${v.toFixed(digits).replace(/\.?0+$/, '')}${unit}`
  if (n >= 1_000_000) return compact(n / 1_000_000, 'M', 2)
  if (n >= 10_000) return compact(n / 1000, 'K', 1)
  return n.toLocaleString('en-US')
}

export function fmtCtx(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return `${n}`
}

export function fmtDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return new Date(ts).toUTCString()
  }
}

/** Compact "3 min ago" / "2 h ago" / "5 d ago", falling back to fmtDate beyond a week. */
export function fmtRelative(ts: number, now: number = Date.now()): string {
  const minutes = Math.round((now - ts) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days} d ago`
  return fmtDate(ts)
}

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function maskKey(key: string): string {
  if (!key) return '—'
  if (key.length <= 8) return '•'.repeat(key.length)
  return `${key.slice(0, 3)}…${key.slice(-4)}`
}
