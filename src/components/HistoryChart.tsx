import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { cn, fmtDate, fmtMs, fmtRelative, fmtSecs, fmtTps } from '../lib/format'
import { median, rangeOf } from '../lib/stats'
import type { CommunityResult, Sample } from '../types'

/**
 * "Over time" for one published row: every run of that endpoint's series (GET /api/results/:id/history), one point per
 * run at its median, a vertical range for the run's repetitions, a line through the medians. Rendered only once a
 * series has at least two runs — a single run has nothing to compare with. Loaded lazily from a model page's row
 * details; sharing the series' endpoint is what makes runs comparable over time.
 */

type Metric = 'speed' | 'ttft' | 'latency'

const METRICS: Record<Metric, { label: string; value: (s: Sample[]) => number; format: (v: number) => string }> = {
  // The formatters carry their units.
  speed: { label: 'Output speed', value: (s) => median(s.filter((x) => x.task === 'speed').map((x) => x.tokensPerSec)), format: (v) => fmtTps(v) },
  ttft: { label: 'Time to first token', value: (s) => median(s.filter((x) => x.task === 'ttft').map((x) => x.ttftMs)), format: (v) => fmtMs(v) },
  latency: { label: 'Latency', value: (s) => median(s.filter((x) => x.task === 'speed').map((x) => x.totalMs)), format: (v) => fmtSecs(v) },
}
const METRIC_IDS = Object.keys(METRICS) as Metric[]

/** Where each repetition of a run landed, for one metric. */
function span(samples: Sample[], metric: Metric): { min: number; max: number } | null {
  if (metric === 'ttft') return rangeOf(samples.filter((x) => x.task === 'ttft').map((x) => x.ttftMs))
  return rangeOf(samples.filter((x) => x.task === 'speed').map((x) => (metric === 'speed' ? x.tokensPerSec : x.totalMs)))
}

export function HistoryChart({ resultId }: { resultId: string }) {
  const [runs, setRuns] = useState<CommunityResult[] | null>(null)
  useEffect(() => {
    let cancelled = false
    api
      .history(resultId)
      .then(({ results }) => {
        if (!cancelled) setRuns(results)
      })
      .catch(() => {
        if (!cancelled) setRuns([])
      })
    return () => {
      cancelled = true
    }
  }, [resultId])

  // A series with fewer than two runs has nothing to compare: no chart at all (and no measuring element to mount).
  if (!runs || runs.length < 2) return null
  return <HistoryChartBody runs={runs} />
}

function HistoryChartBody({ runs }: { runs: CommunityResult[] }) {
  const [metric, setMetric] = useState<Metric>('speed')
  const [active, setActive] = useState<number | null>(null) // index into runs
  // Inside a model page's table the details cell can be wider than what is visible (the table scrolls sideways on a
  // phone): the chart takes the visible width, so its text wraps and its plot stays in view. The root below is mounted
  // whenever this component is, so the effect that measures finds it.
  const rootRef = useRef<HTMLDivElement>(null)
  const width = useVisibleWidth(rootRef)
  const m = METRICS[metric]
  const points = runs.map((r, i) => {
    const samples = r.samples ?? []
    const value = m.value(samples)
    const s = span(samples, metric)
    return { i, at: r.createdAt, value, min: s?.min ?? value, max: s?.max ?? value, reps: r.reps, client: r.client, source: r.source }
  })
  const current = active != null ? points[active] : null

  return (
    <div data-testid="history-chart" ref={rootRef} style={width > 0 ? { maxWidth: width } : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h4 className="text-sm font-semibold text-text">Over time</h4>
          <p className="mt-0.5 text-xs text-text-muted">
            {runs.length} runs of this endpoint · first {fmtDate(runs[0].createdAt)} · latest {fmtRelative(runs[runs.length - 1].createdAt)} · points are medians,
            lines the range over each run&apos;s repetitions
          </p>
        </div>
        <div role="radiogroup" aria-label="History metric" className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border border-border-strong bg-surface-2 p-1">
          {METRIC_IDS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={metric === k}
              onClick={() => setMetric(k)}
              className={cn('rounded-md px-2.5 py-1 text-xs font-medium transition-colors', metric === k ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text')}
            >
              {METRICS[k].label}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-2 min-h-4 text-xs text-text-muted" aria-live="polite">
        {current
          ? `${fmtDate(current.at)} · ${current.source === 'scheduled' ? 'scheduled run' : (current.client ?? 'browser')} · ${m.format(current.value)}${rangeLabel(current, m.format)}`
          : 'Hover a run for its numbers.'}
      </p>
      <div className="mt-1">{width > 0 ? <Plot points={points} metric={metric} active={active} onActive={setActive} width={width} /> : null}</div>
    </div>
  )
}

type Points = Array<{ i: number; at: number; value: number; min: number; max: number; reps: number }>

function Plot({ points, metric, active, onActive, width }: { points: Points; metric: Metric; active: number | null; onActive: (i: number | null) => void; width: number }) {
  const height = 200
  const pad = { l: 76, r: 14, t: 12, b: 26 }
  const times = points.map((p) => p.at)
  const t0 = Math.min(...times)
  const t1 = Math.max(...times)
  const lows = points.map((p) => p.min)
  const highs = points.map((p) => p.max)
  const lo = Math.min(...lows)
  const hi = Math.max(...highs)
  const padV = (hi - lo || hi || 1) * 0.12
  const y0 = Math.max(0, lo - padV)
  const y1 = hi + padV
  // Runs share a timestamp only when published in the same millisecond: spread them anyway.
  const sx = (t: number) => pad.l + (t1 === t0 ? 0.5 : (t - t0) / (t1 - t0)) * (width - pad.l - pad.r)
  const sy = (v: number) => pad.t + (1 - (v - y0) / (y1 - y0 || 1)) * (height - pad.t - pad.b)
  const yt = niceTicks(y0, y1, 3)
  const format = METRICS[metric].format
  return (
    <svg role="img" aria-label={`${METRICS[metric].label} over time, ${points.length} runs`} width={width} height={height} className="block max-w-full">
      {yt.map((v) => (
        <g key={`y${v}`}>
          <line x1={pad.l} x2={width - pad.r} y1={sy(v)} y2={sy(v)} className="stroke-border" />
          <text x={pad.l - 8} y={sy(v)} textAnchor="end" dominantBaseline="middle" className="tnum fill-text-faint text-[11px]">
            {format(v)}
          </text>
        </g>
      ))}
      <text x={pad.l} y={height - 8} textAnchor="start" className="fill-text-faint text-[11px]">
        {fmtDate(t0)}
      </text>
      <text x={width - pad.r} y={height - 8} textAnchor="end" className="fill-text-faint text-[11px]">
        {fmtDate(t1)}
      </text>
      <polyline points={points.map((p) => `${sx(p.at)},${sy(p.value)}`).join(' ')} fill="none" className="stroke-accent-text" strokeWidth={1.5} strokeLinejoin="round" />
      {points.map((p) => {
        const isActive = active === p.i
        const isNewest = p.i === points.length - 1
        const x = sx(p.at)
        const y = sy(p.value)
        return (
          <g
            key={p.i}
            onMouseEnter={() => onActive(p.i)}
            onMouseLeave={() => onActive(null)}
            tabIndex={0}
            role="button"
            aria-label={`${fmtDate(p.at)}: ${format(p.value)}${rangeLabel(p, format)}`}
            onFocus={() => onActive(p.i)}
            onBlur={() => onActive(null)}
            className="outline-none"
          >
            {/* An invisible generous target, so the thin range line is easy to hit. */}
            <rect x={x - 10} y={pad.t} width={20} height={height - pad.t - pad.b} fill="transparent" />
            <line x1={x} x2={x} y1={sy(p.max)} y2={sy(p.min)} className="stroke-accent-text" strokeOpacity={0.55} strokeWidth={isActive ? 2.5 : 1.5} strokeLinecap="round" />
            <line x1={x - 3.5} x2={x + 3.5} y1={sy(p.max)} y2={sy(p.max)} className="stroke-accent-text" strokeOpacity={0.55} strokeWidth={1.5} />
            <line x1={x - 3.5} x2={x + 3.5} y1={sy(p.min)} y2={sy(p.min)} className="stroke-accent-text" strokeOpacity={0.55} strokeWidth={1.5} />
            <circle cx={x} cy={y} r={isActive ? 5.5 : 4} fill={isNewest || isActive ? 'var(--color-accent-text)' : 'var(--color-surface)'} stroke="var(--color-accent-text)" strokeWidth={1.5} />
          </g>
        )
      })}
    </svg>
  )
}

/** " (3 reps: 172–174 tok/s)" — only when the ends differ once formatted (a spread narrower than the digits shown is no spread). */
function rangeLabel(p: { min: number; max: number; reps: number }, format: (v: number) => string): string {
  const lo = format(p.min)
  const hi = format(p.max)
  return lo !== hi ? ` (${p.reps} reps: ${lo}–${hi})` : ''
}

function niceTicks(min: number, max: number, n: number): number[] {
  // "Nice" steps can leave fewer than two ticks inside a short range: ask for more until at least two land.
  for (const count of [n, n * 2, n * 4]) {
    const got = ticksWithStep(min, max, count)
    if (got.length >= 2) return got
  }
  return [min, max]
}

function ticksWithStep(min: number, max: number, n: number): number[] {
  const raw = (max - min) / Math.max(1, n)
  const mag = 10 ** Math.floor(Math.log10(raw))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag
  const out: number[] = []
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-6; v += step) out.push(Number(v.toPrecision(12)))
  return out
}

/**
 * The element's width, capped at the visible width of its nearest sideways-scrolling ancestor (none → its own). The
 * element is mounted whenever this runs: the component renders its root before the data arrives.
 */
function useVisibleWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let scroller: HTMLElement | null = null
    for (let a = el.parentElement; a; a = a.parentElement) {
      const ox = getComputedStyle(a).overflowX
      if (ox === 'auto' || ox === 'scroll') {
        scroller = a
        break
      }
    }
    const update = () => setWidth(Math.max(0, Math.min(el.clientWidth, scroller?.clientWidth ?? Infinity)))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (scroller) observer.observe(scroller)
    return () => observer.disconnect()
  }, [ref])
  return width
}
