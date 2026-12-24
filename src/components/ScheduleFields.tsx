import { cn } from '../lib/format'
import type { ScheduleWhen } from '../hooks/useScheduleWhen'
import { SCHEDULE_PRESETS, WEEKDAYS, describeCron, fmtInZone, shortZone } from '../lib/schedule'
import { explainScheduleError } from '../lib/scheduleError'
import { ShieldIcon } from './icons'

/**
 * The pieces every schedule is made of, shared by the two dialogs that create one: the "Schedule recurring runs"
 * dialog (AutomationsPage) and "Bench a model" (BenchDialog), which can set the recurring run in the same save.
 * The state behind the "When" picker is `useScheduleWhen` (src/hooks).
 */

const HOURS = Array.from({ length: 24 }, (_, h) => h)

/** Frequency, then day and time in the browser's zone (cron is UTC) or a custom expression — and when it fires next. */
export function ScheduleWhen({ when, idPrefix, className }: { when: ScheduleWhen; idPrefix: string; className?: string }) {
  return (
    <div className={cn('space-y-3', className)}>
      <div
        className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border border-border-strong bg-surface-2 p-1"
        role="radiogroup"
        aria-label="Frequency"
      >
        {SCHEDULE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={when.preset === p.id}
            onClick={() => when.setPreset(p.id)}
            className={cn(
              'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              when.preset === p.id ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      {when.preset === 'custom' ? (
        <div>
          <label htmlFor={`${idPrefix}cron`} className="label">
            Cron expression (UTC)
          </label>
          <input
            id={`${idPrefix}cron`}
            className="input font-mono"
            value={when.customCron}
            onChange={(e) => when.setCustomCron(e.target.value)}
            placeholder="0 6 * * 1"
            autoComplete="off"
            spellCheck={false}
          />
          <p className={cn('mt-1 text-xs', when.cronCheck.ok ? 'text-text-faint' : 'text-danger')}>
            {when.cronCheck.ok ? `Fires ${describeCron(when.cron)} · up to ${when.cronCheck.runsPerDay} times a day` : when.cronCheck.error}
          </p>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          {when.preset === 'weekly' ? (
            <div>
              <label htmlFor={`${idPrefix}weekday`} className="label">
                Day
              </label>
              <select
                id={`${idPrefix}weekday`}
                className="input-select"
                value={when.localWeekday}
                onChange={(e) => when.setLocalWeekday(Number(e.target.value))}
              >
                {WEEKDAYS.map((d, i) => (
                  <option key={d} value={i}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {when.preset === 'daily' || when.preset === 'weekly' ? (
            <div>
              <label htmlFor={`${idPrefix}hour`} className="label">
                {`Time (${shortZone(when.zone)})`}
              </label>
              <select id={`${idPrefix}hour`} className="input-select" value={when.localHour} onChange={(e) => when.setLocalHour(Number(e.target.value))}>
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
      )}
      <p className="text-xs text-text-faint">
        {describeCron(when.cron)}
        {when.nextLocal ? ` · next ${fmtInZone(when.nextLocal, when.zone, { weekday: true, date: true })} (${shortZone(when.zone)})` : ''}
        {when.preset !== 'custom' ? ` · cron ${when.cron}` : ''}
      </p>
    </div>
  )
}

/** The one consent a schedule needs: the OK to store the endpoint's URL and key, encrypted, on the server. */
export function ScheduleConsent({
  id,
  host,
  checked,
  onChange,
}: {
  id: string
  /** Where the key is sent — named so the consent says exactly that. */
  host: string | null
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface-2/60 p-3 text-xs">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
      />
      <span className="text-text-muted">
        <ShieldIcon className="mr-1 inline h-3.5 w-3.5 text-accent-text" />
        I&apos;m OK with{' '}
        <span className="text-text">bench.research.computer storing this endpoint&apos;s URL and API key, encrypted, to run the schedule</span>{' '}
        — the key is only ever sent to <span className="font-mono text-text">{host || 'the endpoint'}</span>, and deleting the schedule erases
        it.
      </span>
    </label>
  )
}

/** A refused schedule request, explained (reachability from the edge, the key, the limit…) — see explainScheduleError. */
export function ScheduleErrorNote({ text, host }: { text: string; host: string | null }) {
  const x = explainScheduleError(text, host)
  if (x.kind === 'other' || !x.advice) {
    return <p className="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">{text}</p>
  }
  return (
    <div role="alert" className="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs">
      <p className="font-semibold text-danger">{x.headline}</p>
      <p className="mt-1 leading-relaxed text-text-muted">{x.advice}</p>
    </div>
  )
}
