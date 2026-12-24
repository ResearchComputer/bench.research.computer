import { useEffect, useMemo, useRef, useState } from 'react'
import { useCatalog } from '../hooks/useCatalog'
import { api } from '../lib/api'
import { cn, fmtMs, fmtRelative, fmtSecs, fmtTps } from '../lib/format'
import { hostOf } from '../lib/payload'
import { modelPath, navigate } from '../lib/routing'
import { rangeOf } from '../lib/stats'
import type { BenchmarkResult, CommunityResult, Endpoint, Sample } from '../types'
import { Link } from './Link'

/**
 * The rankings on the index: every published run by model and provider, as a ranked bar chart for one metric at a
 * time, with a speed-vs-first-token scatter beside it. One row per (model, provider) — a model served by several
 * providers appears once per provider, and hovering a row lines those up. The visitor's own unpublished runs join in
 * on request ("My runs"). Bars follow the model page's convention: length is relative to the best, so the best is
 * always a full bar. Part of the index's own bundle — it is the index's main content, not an on-purpose destination.
 */

type Metric = 'speed' | 'ttft' | 'latency'

interface Row {
  key: string
  modelId: string
  modelName: string
  /** The provider's label; for the visitor's own runs, the endpoint's name. */
  provider: string
  mine: boolean
  ttftMs: number
  tokensPerSec: number
  latencyMs: number
  reps: number
  client: string | null
  host: string | null
  createdAt: number
  /** The run's repetitions — where the range around each median comes from. */
  samples: Sample[]
}

/** Where a run's repetitions landed for one metric (min–max) — the whisker on its bar, the cross on its point. */
function spanOf(samples: Sample[], metric: Metric): { min: number; max: number } | null {
  if (metric === 'ttft') return rangeOf(samples.filter((x) => x.task === 'ttft').map((x) => x.ttftMs))
  return rangeOf(samples.filter((x) => x.task === 'speed').map((x) => (metric === 'speed' ? x.tokensPerSec : x.totalMs)))
}

const METRICS: Record<
  Metric,
  { label: string; better: 'higher' | 'lower'; value: (r: Row) => number; format: (v: number) => string }
> = {
  // The formatters carry their units ("94.2 tok/s", "109 ms", "5.57 s").
  speed: { label: 'Output speed', better: 'higher', value: (r) => r.tokensPerSec, format: (v) => fmtTps(v) },
  ttft: { label: 'Time to first token', better: 'lower', value: (r) => r.ttftMs, format: (v) => fmtMs(v) },
  latency: { label: 'Latency', better: 'lower', value: (r) => r.latencyMs, format: (v) => fmtSecs(v) },
}
const METRIC_IDS = Object.keys(METRICS) as Metric[]

/** Rows shown before "Show all"; the index is a landing page as much as a table. */
const VISIBLE_LIMIT = 25
const SERIES_COUNT = 8

export function RankingsSection({ mine, endpoints }: { mine: BenchmarkResult[]; endpoints: Endpoint[] }) {
  const catalog = useCatalog()
  const [published, setPublished] = useState<CommunityResult[]>(() => (cache && Date.now() - cache.at < 60_000 ? cache.rows : []))
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(() => (published.length ? 'ready' : 'loading'))
  const [tick, setTick] = useState(0)
  const [metric, setMetric] = useState<Metric>('speed')
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const [showMine, setShowMine] = useState(false)
  const [active, setActive] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)

  useEffect(() => {
    let cancelled = false
    api
      .allResults()
      .then(({ results }) => {
        if (cancelled) return
        cache = { rows: results, at: Date.now() }
        setPublished(results)
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [tick])

  const publishedRows = useMemo<Row[]>(
    () =>
      published.map((r) => ({
        key: `p-${r.id}`,
        modelId: r.modelId,
        modelName: catalog.get(r.modelId)?.name ?? r.modelId,
        provider: r.providerLabel,
        mine: false,
        ttftMs: r.ttftMs,
        tokensPerSec: r.tokensPerSec,
        latencyMs: r.latencyMs,
        reps: r.reps,
        client: r.client,
        host: r.baseUrlHost,
        createdAt: r.createdAt,
        samples: r.samples ?? [],
      })),
    // Model names arrive with the catalog, after the rows may have.
    [published, catalog],
  )
  const mineRows = useMemo<Row[]>(
    () =>
      mine.map((r) => {
        const endpoint = endpoints.find((e) => e.id === r.endpointId)
        return {
          key: `m-${r.id}`,
          modelId: r.modelId,
          modelName: catalog.get(r.modelId)?.name ?? r.modelId,
          provider: endpoint?.label ?? 'My run',
          mine: true,
          ttftMs: r.ttftMs,
          tokensPerSec: r.tokensPerSec,
          latencyMs: r.latencyMs,
          reps: r.reps,
          client: r.client,
          host: endpoint ? hostOf(endpoint.baseUrl) : null,
          createdAt: r.createdAt,
          samples: r.samples ?? [],
        }
      }),
    [mine, endpoints, catalog],
  )

  // Providers are ranked by how many runs they have; that order fixes their colour for everyone.
  const providers = useMemo(() => {
    const counts = new Map<string, number>()
    for (const r of publishedRows) counts.set(r.provider, (counts.get(r.provider) ?? 0) + 1)
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }, [publishedRows])
  const colorOf = (provider: string) => `var(--color-series-${((providers.findIndex((p) => p.name === provider) % SERIES_COUNT) + SERIES_COUNT) % SERIES_COUNT + 1})`

  const m = METRICS[metric]
  const rows = useMemo(() => {
    const all = [...publishedRows, ...(showMine ? mineRows : [])].filter((r) => !off.has(r.provider))
    return all.filter((r) => m.value(r) > 0).sort((a, b) => (m.better === 'higher' ? m.value(b) - m.value(a) : m.value(a) - m.value(b)))
  }, [publishedRows, mineRows, showMine, off, m])
  const best = rows.length ? m.value(rows[0]) : null
  const visible = showAll ? rows : rows.slice(0, VISIBLE_LIMIT)

  const activeRow = rows.find((r) => r.key === active) ?? null
  const activeModel = activeRow?.modelId ?? null
  const bestOfModel = activeRow ? rows.find((r) => r.modelId === activeRow.modelId) ?? null : null

  if (status === 'ready' && published.length === 0 && mine.length === 0) return null

  const toggleProvider = (name: string) => {
    setOff((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      return next
    })
    // Rows re-sort on every control change: a hovered row may have moved since, so the readout goes back to the caption.
    setActive(null)
  }

  const readout = activeRow
    ? `${activeRow.modelName} · ${activeRow.provider}${activeRow.mine ? ' (your run)' : ''} · ${m.format(m.value(activeRow))}${rangeLabel(spanOf(activeRow.samples, metric), activeRow.reps, m.format)} · first token ${fmtMs(activeRow.ttftMs)} · latency ${fmtSecs(activeRow.latencyMs)} · ${activeRow.reps} reps · ${activeRow.client ?? 'browser'} · ${fmtRelative(activeRow.createdAt)}${activeRow.host ? ` · ${activeRow.host}` : ''}${
        bestOfModel && bestOfModel.key !== activeRow.key
          ? ` · best for this model: ${bestOfModel.provider}, ${m.format(m.value(bestOfModel))}`
          : bestOfModel && rows.filter((r) => r.modelId === activeRow.modelId).length > 1
            ? ' · best for this model'
            : ''
      }`
    : `${m.better === 'higher' ? 'Higher' : 'Lower'} is better · bars are medians relative to the best (${best != null ? m.format(best) : '—'}), the faint band each run's range over its repetitions · ${rows.length} ${rows.length === 1 ? 'run' : 'runs'}`

  const chip = (on: boolean) =>
    cn(
      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
      on ? 'border-border-strong bg-surface text-text hover:bg-surface-2' : 'border-border text-text-faint hover:border-border-strong hover:text-text-muted',
    )

  return (
    <section aria-label="Rankings" className="mb-14">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Rankings</h2>
          <p className="mt-0.5 text-xs text-text-muted">
            Every published run by model and provider — hover a row to line up a model&apos;s providers.
          </p>
        </div>
        <div role="radiogroup" aria-label="Metric" className="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg border border-border-strong bg-surface-2 p-1">
          {METRIC_IDS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={metric === k}
              onClick={() => {
                setMetric(k)
                setActive(null)
              }}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                metric === k ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
              )}
            >
              {METRICS[k].label}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {providers.map((p) => {
          const on = !off.has(p.name)
          return (
            <button key={p.name} type="button" aria-pressed={on} onClick={() => toggleProvider(p.name)} className={chip(on)}>
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full"
                style={on ? { background: colorOf(p.name) } : undefined}
              />
              <span>{p.name}</span>
              <span className="tnum text-text-faint">{p.count}</span>
            </button>
          )
        })}
        {mine.length ? (
          <button
            type="button"
            aria-pressed={showMine}
            onClick={() => {
              setShowMine(!showMine)
              setActive(null)
            }}
            className={chip(showMine)}
          >
            <span aria-hidden="true" className={cn('h-2 w-2 rounded-full border border-dashed border-accent-text', showMine && 'bg-accent-soft')} />
            <span>My runs</span>
            <span className="tnum text-text-faint">{mine.length}</span>
          </button>
        ) : null}
      </div>

      <p className="mb-2 min-h-5 text-xs text-text-muted" aria-live="polite">
        {readout}
      </p>

      {status === 'error' ? (
        <p className="mb-3 text-sm text-text-muted">
          The rankings could not be loaded.{' '}
          <button type="button" className="btn-ghost btn-sm" onClick={() => (setTick((t) => t + 1), setStatus('loading'))}>
            Try again
          </button>
        </p>
      ) : null}

      {status === 'loading' ? (
        <div aria-label="Loading rankings" className="space-y-3">
          {[92, 78, 70, 64, 58, 50, 44].map((w, i) => (
            <div key={i} className="flex items-center gap-3">
              <span className="h-4 w-12 animate-pulse rounded bg-surface-3" />
              <span className="h-2 animate-pulse rounded-full bg-surface-3" style={{ width: `${w}%` }} />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div>
            {visible.length === 0 ? (
              <p className="text-sm text-text-muted">
                {published.length === 0 && !showMine
                  ? 'No published runs yet — publish one from a model page and it shows up here.'
                  : 'No runs match the selected providers.'}
              </p>
            ) : (
              <ol role="list" aria-label={`${m.label} ranking`} className="border-t border-border">
                {visible.map((r, i) => {
                  const value = m.value(r)
                  const ratio = best ? (m.better === 'higher' ? value / best : best / value) : 0
                  // Bar lengths are relative to the best (as on the model pages), so a range maps through the same ratio.
                  const spanPct = (v: number) => (m.better === 'higher' ? v / best! : best! / v) * 100
                  const span = spanOf(r.samples, metric)
                  const dim = activeModel !== null && r.modelId !== activeModel
                  return (
                    <li key={r.key} className={cn('border-b border-border/70 transition-opacity', dim && 'opacity-50')}>
                      <Link
                        to={modelPath(r.modelId)}
                        className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-md px-2 py-2 transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 sm:grid-cols-[1.5rem_13rem_minmax(0,1fr)_6rem]"
                        onMouseEnter={() => setActive(r.key)}
                        onMouseLeave={() => setActive(null)}
                        onFocus={() => setActive(r.key)}
                        onBlur={() => setActive(null)}
                      >
                        <span className="tnum text-xs text-text-faint">{i + 1}</span>
                        <span className="min-w-0 truncate text-sm text-text">
                          {r.modelName}
                          {r.mine ? <span className="ml-1.5 text-xs text-accent-text">yours</span> : null}
                        </span>
                        {/* Placed last on mobile so the value keeps the first line; on wider screens it sits between the provider and the value. */}
                        <span className="order-last col-span-2 col-start-2 flex min-w-0 items-center gap-3 sm:order-none sm:col-span-1 sm:col-start-auto">
                          <span className="inline-flex w-24 shrink-0 items-center gap-1.5 overflow-hidden text-xs text-text-muted">
                            <span
                              aria-hidden="true"
                              className={cn('h-2 w-2 shrink-0 rounded-full', r.mine && 'border border-dashed border-accent-text')}
                              style={r.mine ? undefined : { background: colorOf(r.provider) }}
                            />
                            <span className="truncate">{r.provider}</span>
                          </span>
                          <span className="relative block h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-3">
                            {span && best ? (
                              // The run's range over its repetitions, under the median bar: visible where it reaches past it.
                              <span
                                aria-hidden="true"
                                className="absolute inset-y-0 rounded-full"
                                style={{
                                  left: `${Math.min(99, spanPct(span.min))}%`,
                                  width: `${Math.max(1, Math.min(100, spanPct(span.max)) - Math.min(99, spanPct(span.min)))}%`,
                                  background: r.mine ? 'var(--color-accent-text)' : colorOf(r.provider),
                                  opacity: r.mine ? 0.18 : 0.32,
                                }}
                              />
                            ) : null}
                            <span
                              className={cn('absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ease-out', r.mine && 'border border-dashed border-accent-text bg-accent-soft')}
                              style={{ width: `${Math.max(1.5, ratio * 100)}%`, background: r.mine ? undefined : colorOf(r.provider) }}
                            />
                            {span && best && span.min !== span.max ? (
                              // The low end of the range, notched into the bar.
                              <span aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-surface" style={{ left: `calc(${Math.max(1, spanPct(span.min))}% - 1px)` }} />
                            ) : null}
                          </span>
                        </span>
                        <span className="tnum whitespace-nowrap text-right text-sm text-text">{m.format(value)}</span>
                      </Link>
                    </li>
                  )
                })}
              </ol>
            )}
            {rows.length > VISIBLE_LIMIT ? (
              <button type="button" className="btn-ghost btn-sm mt-2" onClick={() => setShowAll(!showAll)}>
                {showAll ? `Show the top ${VISIBLE_LIMIT}` : `Show all ${rows.length}`}
              </button>
            ) : null}
          </div>

          <aside className="lg:sticky lg:top-24 lg:self-start">
            <h3 className="text-sm font-semibold text-text">Speed vs first token</h3>
            <p className="mt-0.5 text-xs text-text-muted">Each point is one run at its medians; the cross is its range over the repetitions. The top right is best.</p>
            <Scatter rows={rows} colorOf={colorOf} active={active} onActive={setActive} />
          </aside>
        </div>
      )}
    </section>
  )
}

let cache: { rows: CommunityResult[]; at: number } | null = null

/** "(3 reps: 226–241 tok/s)" — only when the repetitions actually spread. */
function rangeLabel(span: { min: number; max: number } | null, reps: number, format: (v: number) => string): string {
  if (!span) return ''
  const lo = format(span.min)
  const hi = format(span.max)
  return lo !== hi ? ` (${reps} reps: ${lo}–${hi})` : ''
}

// ---------------------------------------------------------------------------

function Scatter({
  rows,
  colorOf,
  active,
  onActive,
}: {
  rows: Row[]
  colorOf: (provider: string) => string
  active: string | null
  onActive: (key: string | null) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const width = useElementWidth(ref)
  const height = 290
  const pad = { l: 40, r: 16, t: 30, b: 42 }
  const activeRow = rows.find((r) => r.key === active) ?? null
  const activeModel = activeRow?.modelId ?? null

  let plot: React.ReactNode = null
  if (width > 0 && rows.length) {
    const [x0, x1] = extent(rows.map((r) => r.tokensPerSec), 0.07)
    const [y0, y1] = extent(rows.map((r) => r.ttftMs), 0.1)
    const sx = (v: number) => pad.l + ((v - x0) / (x1 - x0 || 1)) * (width - pad.l - pad.r)
    // Less time to first token is better, so it sits higher.
    const sy = (v: number) => pad.t + (1 - (v - y0) / (y1 - y0 || 1)) * (height - pad.t - pad.b)
    plot = (
      <>
        {ticks(y0, y1, 4).map((v) => (
          <g key={`y${v}`}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(v)} y2={sy(v)} className="stroke-border" />
            <text x={pad.l - 8} y={sy(v)} textAnchor="end" dominantBaseline="middle" className="tnum fill-text-faint text-[11px]">
              {Math.round(v)}
            </text>
          </g>
        ))}
        {ticks(x0, x1, 4).map((v) => (
          <text key={`x${v}`} x={sx(v)} y={height - pad.b + 16} textAnchor="middle" className="tnum fill-text-faint text-[11px]">
            {Math.round(v)}
          </text>
        ))}
        <text x={(pad.l + width - pad.r) / 2} y={height - 6} textAnchor="middle" className="fill-text-muted text-[11px]">
          Output speed (tok/s)
        </text>
        <text x={0} y={11} textAnchor="start" className="fill-text-muted text-[11px]">
          First token (ms)
        </text>
        {rows.map((r) => {
          const isActive = active === r.key
          const dim = activeModel !== null && r.modelId !== activeModel
          const x = sx(r.tokensPerSec)
          const y = sy(r.ttftMs)
          const labelRight = x < width - 150
          const tps = spanOf(r.samples, 'speed')
          const ttft = spanOf(r.samples, 'ttft')
          return (
            <a
              key={r.key}
              href={modelPath(r.modelId)}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                e.preventDefault()
                navigate(modelPath(r.modelId))
              }}
              onMouseEnter={() => onActive(r.key)}
              onMouseLeave={() => onActive(null)}
              onFocus={() => onActive(r.key)}
              onBlur={() => onActive(null)}
              aria-label={`${r.modelName}, ${r.provider}: ${fmtTps(r.tokensPerSec)}, first token ${fmtMs(r.ttftMs)}`}
              className="focus:outline-none"
            >
              {tps && tps.min !== tps.max ? (
                <line x1={sx(tps.min)} x2={sx(tps.max)} y1={y} y2={y} stroke={r.mine ? 'var(--color-accent-text)' : colorOf(r.provider)} strokeOpacity={0.55} strokeWidth={isActive ? 2 : 1.25} />
              ) : null}
              {ttft && ttft.min !== ttft.max ? (
                <line x1={x} x2={x} y1={sy(ttft.min)} y2={sy(ttft.max)} stroke={r.mine ? 'var(--color-accent-text)' : colorOf(r.provider)} strokeOpacity={0.55} strokeWidth={isActive ? 2 : 1.25} />
              ) : null}
              <circle
                cx={x}
                cy={y}
                r={isActive ? 6 : 4.5}
                fill={r.mine ? 'var(--color-surface)' : colorOf(r.provider)}
                stroke={r.mine ? 'var(--color-accent-text)' : isActive ? 'var(--color-text)' : 'none'}
                strokeWidth={r.mine ? 1.5 : isActive ? 1.5 : 0}
                className={cn('transition-[r,opacity] duration-150', dim && 'opacity-40')}
              />
              {isActive ? (
                <text
                  x={labelRight ? x + 10 : x - 10}
                  y={y - 10}
                  textAnchor={labelRight ? 'start' : 'end'}
                  className="fill-text text-[11px] font-medium"
                >
                  {r.modelName.length > 28 ? `${r.modelName.slice(0, 27)}…` : r.modelName}
                </text>
              ) : null}
            </a>
          )
        })}
      </>
    )
  }
  return (
    <div ref={ref} className="mt-3">
      <svg role="img" aria-label={`Output speed against time to first token, ${rows.length} ${rows.length === 1 ? 'run' : 'runs'}`} width={width || undefined} height={height} className="block max-w-full">
        {plot}
      </svg>
      {width > 0 && rows.length === 0 ? <p className="text-xs text-text-faint">No runs to plot.</p> : null}
    </div>
  )
}

/** The element's content width, kept current with a ResizeObserver (0 until measured). */
function useElementWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setWidth(el.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

function extent(values: number[], padFrac: number): [number, number] {
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || max || 1
  return [min - span * padFrac, max + span * padFrac]
}

/** Up to `n` "nice" tick values covering [min, max]. */
function ticks(min: number, max: number, n: number): number[] {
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
