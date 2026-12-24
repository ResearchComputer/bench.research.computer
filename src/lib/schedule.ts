/**
 * Recurring benchmark runs ("automations"): a 5-field cron expression evaluated in UTC, plus the
 * rules the site layers on top (at most every 30 minutes, human-readable descriptions, local-time hints).
 * Dependency-free (no DOM, no Node) so the Worker, the browser and the tests share one implementation.
 */

/** Finest granularity the site allows — protects users from surprise API bills and the tick from overload. */
export const MAX_RUNS_PER_DAY = 48
export const MAX_CRON_LENGTH = 120

/** A cron field as a lookup table: `set[value]` is true when the value is selected. */
export type CronField = boolean[]

export interface CronExpr {
  /** Normalised expression (`a  b` → `a b`). */
  raw: string
  minute: CronField
  hour: CronField
  /** Index 0 unused. */
  dom: CronField
  /** Index 0 unused. */
  month: CronField
  /** 0 = Sunday … 6 = Saturday (a `7` in the expression is folded into 0). */
  dow: CronField
  /** `*` in the day-of-month / day-of-week field: decides how the two combine (POSIX: OR when both are restricted). */
  domStar: boolean
  dowStar: boolean
}

export type CronParseResult = { ok: true; expr: CronExpr } | { ok: false; error: string }

interface FieldSpec {
  name: string
  min: number
  max: number
}

const FIELDS: readonly FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 7 },
]

const CRON_HELP = 'Use the 5-field form "minute hour day-of-month month day-of-week" in UTC, e.g. "0 6 * * 1".'

/**
 * Parses `min hour dom mon dow`: `*`, lists, ranges and steps (star-slash-n, `a-b/n`, `a/n` = a–max every n).
 * Month/day names, `L`, `W`, `#` and seconds/year fields are not supported on purpose.
 */
export function parseCron(raw: string): CronParseResult {
  const text = raw.trim().replace(/\s+/g, ' ')
  if (!text) return { ok: false, error: 'Cron expression is empty.' }
  if (text.length > MAX_CRON_LENGTH) return { ok: false, error: `Cron expression is too long (max ${MAX_CRON_LENGTH} characters).` }
  const parts = text.split(' ')
  if (parts.length !== 5) return { ok: false, error: CRON_HELP }

  const sets: CronField[] = []
  for (let i = 0; i < FIELDS.length; i++) {
    const spec = FIELDS[i]
    const set: CronField = new Array<boolean>(spec.max + 1).fill(false)
    for (const piece of parts[i].split(',')) {
      const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(piece)
      if (!m) return { ok: false, error: `Cannot parse the ${spec.name} field "${parts[i]}". ${CRON_HELP}` }
      let lo: number
      let hi: number
      if (m[1] === '*') {
        lo = spec.min
        hi = spec.max
      } else if (m[1].includes('-')) {
        const [a, b] = m[1].split('-').map(Number)
        lo = a
        hi = b
      } else {
        lo = Number(m[1])
        hi = m[2] === undefined ? lo : spec.max // "a/n" runs from a to the end of the field
      }
      const step = m[2] === undefined ? 1 : Number(m[2])
      if (lo > hi || lo < spec.min || hi > spec.max || !Number.isInteger(lo) || !Number.isInteger(hi)) {
        return { ok: false, error: `${spec.name} "${parts[i]}" is out of range ${spec.min}–${spec.max}.` }
      }
      if (step < 1 || !Number.isInteger(step)) return { ok: false, error: `${spec.name} "${parts[i]}": the step must be a positive number.` }
      for (let v = lo; v <= hi; v += step) set[v] = true
    }
    sets.push(set)
  }
  if (sets[4][7]) sets[4][0] = true // 7 == Sunday
  return {
    ok: true,
    expr: { raw: text, minute: sets[0], hour: sets[1], dom: sets[2], month: sets[3], dow: sets[4], domStar: parts[2] === '*', dowStar: parts[4] === '*' },
  }
}

function dayMatches(e: CronExpr, date: number, month: number, dow: number): boolean {
  if (!e.month[month]) return false
  const domOk = e.dom[date]
  const dowOk = e.dow[dow]
  if (e.domStar && e.dowStar) return true
  if (e.domStar) return dowOk
  if (e.dowStar) return domOk
  return domOk || dowOk
}

/** Whether the minute containing `t` (ms) matches. */
export function cronMatches(e: CronExpr, t: number): boolean {
  const d = new Date(t)
  if (!e.minute[d.getUTCMinutes()] || !e.hour[d.getUTCHours()]) return false
  return dayMatches(e, d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCDay())
}

/** First matching minute strictly after `fromMs`, or null when the expression never fires (e.g. February 30th). */
export function nextCronRun(e: CronExpr, fromMs: number): number | null {
  const from = new Date(fromMs)
  const day = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()))
  // ~4 years covers every valid date incl. Feb 29; beyond that the expression matches nothing real.
  for (let i = 0; i < 1500; i++) {
    if (dayMatches(e, day.getUTCDate(), day.getUTCMonth() + 1, day.getUTCDay())) {
      const base = day.getTime()
      for (let h = 0; h < 24; h++) {
        if (!e.hour[h]) continue
        for (let m = 0; m < 60; m++) {
          if (!e.minute[m]) continue
          const t = base + (h * 60 + m) * 60_000
          if (t > fromMs) return t
        }
      }
    }
    day.setUTCDate(day.getUTCDate() + 1)
  }
  return null
}

function count(f: CronField, upto = f.length): number {
  let n = 0
  for (let i = 0; i < upto; i++) if (f[i]) n++
  return n
}

/** Upper bound on matches in one calendar day — the basis of the "at most every 30 minutes" rule. */
export function maxRunsPerDay(e: CronExpr): number {
  const dom = count(e.dom)
  const dow = count(e.dow, 7)
  const days = e.domStar && e.dowStar ? 1 : e.domStar ? dow : e.dowStar ? dom : Math.max(dom, dow)
  return count(e.minute) * count(e.hour) * Math.max(1, days)
}

export type CronValidation = { ok: true; expr: CronExpr; runsPerDay: number } | { ok: false; error: string }

/** Site rules: parseable, never fires more than MAX_RUNS_PER_DAY times a day, and matches at least once. */
export function validateCron(raw: string, now: number = Date.now()): CronValidation {
  const parsed = parseCron(raw)
  if (!parsed.ok) return parsed
  const runsPerDay = maxRunsPerDay(parsed.expr)
  if (runsPerDay > MAX_RUNS_PER_DAY) {
    return { ok: false, error: `At most ${MAX_RUNS_PER_DAY} runs per day are allowed (every 30 minutes); this expression fires up to ${runsPerDay} times a day.` }
  }
  if (nextCronRun(parsed.expr, now) === null) return { ok: false, error: 'This expression never matches a real date (e.g. February 30th).' }
  return { ok: true, expr: parsed.expr, runsPerDay }
}

export type SchedulePreset = 'hourly' | 'every6h' | 'daily' | 'weekly' | 'custom'

export const SCHEDULE_PRESETS: ReadonlyArray<{ id: SchedulePreset; label: string }> = [
  { id: 'hourly', label: 'Hourly' },
  { id: 'every6h', label: 'Every 6 hours' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'custom', label: 'Custom' },
]

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/** Cron for a preset. `hour` is UTC (0–23), `weekday` 0 = Sunday. */
export function presetCron(preset: SchedulePreset, opts: { hour?: number; weekday?: number } = {}): string {
  const hour = Math.min(23, Math.max(0, Math.floor(opts.hour ?? 6)))
  switch (preset) {
    case 'hourly':
      return '0 * * * *'
    case 'every6h':
      return '0 */6 * * *'
    case 'daily':
      return `0 ${hour} * * *`
    case 'weekly':
      return `0 ${hour} * * ${Math.min(6, Math.max(0, Math.floor(opts.weekday ?? 1)))}`
    case 'custom':
      throw new Error('custom schedules carry their own expression')
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

function single(f: CronField, upto = f.length): number {
  let found = -1
  for (let i = 0; i < upto; i++) {
    if (!f[i]) continue
    if (found >= 0) return -1
    found = i
  }
  return found
}

/** True when the selected values are `{first, first+step, …}` covering the field evenly. */
function isStep(f: CronField, min: number, max: number): number {
  const first = f.findIndex(Boolean)
  if (first < 0) return 0
  const second = f.findIndex((v, i) => v && i > first)
  if (second < 0) return 0
  const step = second - first
  for (let v = min; v <= max; v++) if (f[v] !== (v >= first && (v - first) % step === 0)) return 0
  return step
}

/** Human-readable, UTC-based description of a cron expression; falls back to the raw expression. */
export function describeCron(raw: string): string {
  const parsed = parseCron(raw)
  if (!parsed.ok) return raw
  const e = parsed.expr
  const minute = single(e.minute)
  const hour = single(e.hour)
  const dow = single(e.dow, 7) // 7 is Sunday too, already folded into 0
  const dom = single(e.dom)
  const everyDay = e.domStar && e.dowStar
  const hours = isStep(e.hour, 0, 23)
  const minutes = isStep(e.minute, 0, 59)
  if (everyDay && minute < 0 && hours === 1 && minutes > 0) return minutes === 1 ? 'Every minute' : `Every ${minutes} minutes`
  if (everyDay && minute >= 0 && hours === 1) return `Hourly at :${pad(minute)}`
  if (everyDay && minute >= 0 && hours > 1) return `Every ${hours} hours (at ${pad(minute)} past)`
  if (hour >= 0 && minute >= 0) {
    const time = `${pad(hour)}:${pad(minute)} UTC`
    if (e.domStar && dow >= 0 && !e.dowStar) return `${WEEKDAYS[dow]}s at ${time}`
    if (e.dowStar && dom >= 0 && !e.domStar) return `Monthly on day ${dom} at ${time}`
    if (everyDay) return `Daily at ${time}`
  }
  return `Cron “${e.raw}” (UTC)`
}

const validZone = (tz: string | null | undefined): tz is string => Boolean(tz && /^[A-Za-z_]+\/[A-Za-z_+-]+(\/[A-Za-z_+-]+)?$/.test(tz))

/** `Intl` zone to use for local-time hints: the schedule's own (as stored from its creator's browser), else the visitor's. */
export function displayZone(scheduleZone: string | null | undefined): string | null {
  if (validZone(scheduleZone)) return scheduleZone
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

/** "Tue 08:00" for a timestamp in `timeZone` (falls back to UTC when the zone is unknown). */
export function fmtInZone(ms: number, timeZone: string | null, opts: { weekday?: boolean; date?: boolean } = {}): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone ?? 'UTC',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      ...(opts.weekday ? { weekday: 'short' } : {}),
      ...(opts.date ? { day: 'numeric', month: 'short' } : {}),
    }).format(ms)
  } catch {
    return new Date(ms).toISOString().slice(11, 16)
  }
}

/** Short zone label, e.g. "Europe/Berlin" → "Berlin", "UTC" → "UTC". */
export function shortZone(timeZone: string | null): string {
  if (!timeZone) return 'UTC'
  return timeZone.includes('/') ? timeZone.slice(timeZone.lastIndexOf('/') + 1).replace(/_/g, ' ') : timeZone
}
