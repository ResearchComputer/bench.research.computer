import { useEffect, useMemo, useState, lazy, Suspense } from 'react'
import { TASKS } from '../lib/benchmark'
import { directoryEndpoint } from '../lib/directory'
import type { LoadStatus } from '../hooks/useCommunityResults'
import { cn, fmtCtx, fmtDate, fmtMs, fmtPrice, fmtRelative, fmtSecs, fmtTps, maskKey } from '../lib/format'
import type { BenchmarkResult, CommunityResult, Endpoint, Model, ReferenceProvider, Schedule, TableRow } from '../types'
import { Badge } from './Badge'
import { Bar } from './Bar'
import { Link } from './Link'
import { ArrowDownIcon, ArrowRightIcon, ArrowUpIcon, ClockIcon, CloudOffIcon, CloudUpIcon, ExternalIcon, GlobeIcon, LockIcon, PlayIcon, RepeatIcon, SortIcon, TrashIcon, UserIcon } from './icons'

type SortKey = 'name' | 'ttft' | 'speed' | 'latency' | 'price' | 'context'

interface Column {
  key: SortKey
  label: string
  sub?: string
}

const COLUMNS: Column[] = [
  { key: 'name', label: 'Provider' },
  { key: 'ttft', label: 'Time to first token', sub: 'median · lower is better' },
  { key: 'speed', label: 'Output speed', sub: 'tok/s · higher is better' },
  { key: 'latency', label: 'Latency', sub: '≈300-word answer · lower is better' },
  { key: 'price', label: 'Price', sub: '$ / 1M tokens · in / out' },
  { key: 'context', label: 'Context', sub: 'tokens' },
]

const DEFAULT_DIR: Record<SortKey, 'asc' | 'desc'> = {
  name: 'asc',
  ttft: 'asc',
  speed: 'desc',
  latency: 'asc',
  price: 'asc',
  context: 'desc',
}

interface Metrics {
  name: string
  /** `null` = no measurement (a directory entry nobody has scheduled yet). */
  ttft: number | null
  speed: number | null
  latency: number | null
  priceIn: number | null
  priceOut: number | null
  ctx: number | null
  url?: string
}

function measuredMetrics(result: BenchmarkResult | CommunityResult, name: string, model: Model): Metrics {
  return { name, ttft: result.ttftMs, speed: result.tokensPerSec, latency: result.latencyMs, priceIn: null, priceOut: null, ctx: model.contextWindow }
}

function metricsOf(row: TableRow, model: Model): Metrics {
  if (row.kind === 'reference') {
    const r = row.ref
    // The row shows the newest public scheduled run against the official endpoint (src/lib/directory.ts).
    const latest = row.measurements[0] ?? null
    return { name: r.name, ttft: latest?.ttftMs ?? null, speed: latest?.tokensPerSec ?? null, latency: latest?.latencyMs ?? null, priceIn: r.priceInPerM, priceOut: r.priceOutPerM, ctx: r.contextWindow, url: r.url }
  }
  if (row.kind === 'community') return measuredMetrics(row.result, row.result.providerLabel, model)
  return measuredMetrics(row.result, row.endpoint.label, model)
}

function sortValue(m: Metrics, key: SortKey): number | string | null {
  switch (key) {
    case 'name':
      return m.name.toLowerCase()
    case 'ttft':
      return m.ttft
    case 'speed':
      return m.speed
    case 'latency':
      return m.latency
    case 'price':
      return m.priceIn ?? Number.POSITIVE_INFINITY
    case 'context':
      return m.ctx ?? 0
  }
}

/** Row key and DOM id — the Automations page links to `#community-<resultId>`. */
function rowId(row: TableRow): string {
  return row.kind === 'reference' ? row.ref.id : row.kind === 'community' ? `community-${row.result.id}` : row.result.id
}

/** The row that represents a given result id: its own community row, or the directory row that absorbed it. */
function rowForResult(rows: TableRow[], resultId: string): TableRow | null {
  return rows.find((r) => (r.kind === 'community' && r.result.id === resultId) || (r.kind === 'reference' && r.measurements.some((m) => m.id === resultId))) ?? null
}

interface Props {
  model: Model
  rows: TableRow[]
  runningEndpointId: string | null
  onRerun: (endpoint: Endpoint) => void
  onDelete: (endpoint: Endpoint) => void
  onAddEndpoint: () => void
  /** Open the "Schedule recurring runs" dialog for one of the visitor's saved endpoints (the sign-in modal opens first if needed). */
  onScheduleEndpoint: (endpoint: Endpoint) => void
  /** Publish a local result to bench.research.computer (the modal opens if signed out). */
  onPublish: (result: BenchmarkResult, endpoint: Endpoint) => void
  onUnpublish: (result: BenchmarkResult) => void
  /** Delete one of the visitor's own community results. */
  onDeleteCommunity: (id: string) => void
  /** Key of the in-flight publish/unpublish/delete, e.g. `publish:<resultId>`. */
  busyKey: string | null
  signedIn: boolean
  communityStatus: LoadStatus
  communityError: string | null
  onReloadCommunity: () => void
  /** Open the "Schedule recurring runs" dialog for a directory provider (the sign-in modal opens first if needed). */
  onScheduleDirectory: (ref: ReferenceProvider) => void
  /** Result id from the page's `#community-<id>` hash (Automations page links): its row opens and scrolls into view. */
  anchorResultId?: string | null
}

export function ProviderTable({
  model,
  rows,
  runningEndpointId,
  onRerun,
  onDelete,
  onAddEndpoint,
  onScheduleEndpoint,
  onPublish,
  onUnpublish,
  onDeleteCommunity,
  busyKey,
  signedIn,
  communityStatus,
  communityError,
  onReloadCommunity,
  onScheduleDirectory,
  anchorResultId = null,
}: Props) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'speed', dir: 'desc' })
  const [expanded, setExpanded] = useState<string | null>(null)

  // Open (once results have loaded) the row a `#community-<id>` link points at — a directory row if that is where it is shown.
  const anchorRow = useMemo(() => (anchorResultId ? rowForResult(rows, anchorResultId) : null), [rows, anchorResultId])
  useEffect(() => {
    if (!anchorRow) return
    const id = rowId(anchorRow)
    // Deliberately synchronous: the row only exists once its results have loaded.
    // eslint-disable-next-line react/set-state-in-effect -- fires once, when the anchored row loads
    setExpanded(id)
    document.getElementById(id)?.scrollIntoView({ block: 'center' })
  }, [anchorRow])

  const counts = useMemo(() => {
    const c = { reference: 0, measured: 0, community: 0 }
    for (const row of rows) c[row.kind]++
    return c
  }, [rows])

  const sorted = useMemo(() => {
    const items = rows.map((row) => ({ row, m: metricsOf(row, model) }))
    items.sort((a, b) => {
      const va = sortValue(a.m, sort.key)
      const vb = sortValue(b.m, sort.key)
      // Rows without a number in this column sink to the bottom whichever way the column is sorted.
      if (va === null && vb === null) return a.m.name.localeCompare(b.m.name)
      if (va === null) return 1
      if (vb === null) return -1
      const cmp = typeof va === 'string' && typeof vb === 'string' ? va.localeCompare(vb) : Number(va) - Number(vb)
      return sort.dir === 'asc' ? cmp : -cmp
    })
    return items
  }, [rows, sort, model])

  // Best-in-column and bar lengths are computed over measured rows only.
  const measured = sorted.filter((i) => i.m.ttft !== null && i.m.speed !== null && i.m.latency !== null)
  const maxSpeed = Math.max(0, ...measured.map((i) => i.m.speed ?? 0))
  const minTtft = Math.min(Number.POSITIVE_INFINITY, ...measured.map((i) => i.m.ttft ?? Infinity))
  const minLatency = Math.min(Number.POSITIVE_INFINITY, ...measured.map((i) => i.m.latency ?? Infinity))
  const isBest = (v: number | null, best: number) => v !== null && Number.isFinite(best) && v === best

  // The price column only appears once some listed price has been verified.
  const columns = useMemo(() => (rows.some((r) => { const m = metricsOf(r, model); return m.priceIn !== null || m.priceOut !== null }) ? COLUMNS : COLUMNS.filter((c) => c.key !== 'price')), [rows, model])

  const showPrice = columns.length === COLUMNS.length

  const toggle = (key: SortKey) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: DEFAULT_DIR[key] }))

  if (rows.length === 0) {
    if (communityStatus === 'loading') {
      return (
        <div className="card flex items-center gap-3 px-6 py-10 text-sm text-text-muted" role="status" aria-live="polite">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-accent" /> Loading published results…
        </div>
      )
    }
    if (communityStatus === 'error') {
      return (
        <div className="card border-danger/40 bg-danger/5 p-4" role="alert">
          <div className="text-sm font-semibold text-danger">Could not load published results</div>
          <p className="mt-1 text-xs text-text-muted">{communityError}</p>
          <button type="button" onClick={onReloadCommunity} className="btn-ghost mt-2 text-xs">
            Try again
          </button>
        </div>
      )
    }
    return (
      <div className="card flex flex-col items-center gap-3 px-6 py-14 text-center">
        <p className="text-sm text-text-muted">No providers have been benchmarked for this model yet.</p>
        <button type="button" onClick={onAddEndpoint} className="btn-primary">
          <PlayIcon className="h-4 w-4" /> Be the first — add your endpoint
        </button>
      </div>
    )
  }

  const countParts = [
    counts.reference ? `${counts.reference} listed` : null,
    counts.measured ? `${counts.measured} yours` : null,
    counts.community ? `${counts.community} published` : null,
  ].filter(Boolean)

  return (
    <section aria-label="Provider comparison">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Providers</h2>
          <p className="text-xs text-text-muted">
            {rows.length} provider{rows.length === 1 ? '' : 's'} · {countParts.join(' · ')} · click a column to sort · click a row for details
          </p>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <table className={cn('w-full border-collapse text-sm', columns.length === COLUMNS.length ? 'min-w-[960px]' : 'min-w-[860px]')}>
          <thead>
            <tr className="border-b border-border">
              {columns.map((col) => {
                const active = sort.key === col.key
                return (
                  <th key={col.key} scope="col" className={cn('px-4 py-3 font-normal', col.key === 'name' ? 'text-left' : 'text-right')}>
                    <button
                      type="button"
                      onClick={() => toggle(col.key)}
                      className={cn(
                        'group inline-flex flex-col gap-0.5 transition-colors hover:text-text',
                        col.key === 'name' ? 'items-start' : 'items-end',
                        active ? 'text-text' : 'text-text-muted',
                      )}
                      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                    >
                      <span className="flex items-center gap-1 text-[13px] font-medium">
                        {col.label}
                        <span className={cn('text-text-faint transition-opacity', active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100')}>
                          {active ? (
                            sort.dir === 'asc' ? (
                              <ArrowUpIcon className="h-3 w-3" />
                            ) : (
                              <ArrowDownIcon className="h-3 w-3" />
                            )
                          ) : (
                            <SortIcon className="h-3 w-3" />
                          )}
                        </span>
                      </span>
                      {col.sub ? <span className="text-xs font-normal text-text-faint">{col.sub}</span> : null}
                    </button>
                  </th>
                )
              })}
              <th scope="col" className="w-36 px-4 py-3" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ row, m }) => {
              const id = rowId(row)
              const isOpen = expanded === id
              return [
                <tr
                  key={`${id}-row`}
                  id={id}
                  onClick={() => setExpanded(isOpen ? null : id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setExpanded(isOpen ? null : id)
                    }
                  }}
                  tabIndex={0}
                  aria-expanded={isOpen}
                  className={cn(
                    'cursor-pointer border-b border-border outline-none transition-colors focus-visible:bg-surface-2 last:border-b-0 hover:bg-surface-2',
                    isOpen && 'bg-surface-2',
                    row.kind === 'measured' && runningEndpointId === row.endpoint.id && 'opacity-70',
                  )}
                >
                  <td className="px-4 py-3 align-top">
                    <div className="flex items-center gap-2 font-medium text-text">
                      {m.name}
                      {row.kind === 'measured' && runningEndpointId === row.endpoint.id ? (
                        <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-accent" aria-label="Running" />
                      ) : null}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-faint">
                      {row.kind === 'reference' ? (
                        <DirectoryBadges row={row} />
                      ) : row.kind === 'community' ? (
                        <>
                          {row.result.visibility === 'private' ? (
                            <Badge tone="neutral">
                              <LockIcon className="h-3 w-3" /> Private
                            </Badge>
                          ) : (
                            <Badge tone="community">
                              <GlobeIcon className="h-3 w-3" /> Published
                            </Badge>
                          )}
                          {row.result.source === 'scheduled' ? (
                            <Badge tone="accent">
                              <ClockIcon className="h-3 w-3" /> Scheduled
                            </Badge>
                          ) : null}
                          {row.result.mine ? <Badge tone="measured">yours</Badge> : null}
                          <span className="text-xs text-text-faint">
                            <UserIcon className="mr-0.5 inline h-3 w-3" />
                            u/{row.result.userTag}
                            {row.result.region ? ` · ${row.result.region}` : ''}
                            {' · '}
                            {fmtRelative(row.result.createdAt)}
                          </span>
                          {row.result.baseUrlHost ? <span className="font-mono text-xs text-text-faint">{row.result.baseUrlHost}</span> : null}
                        </>
                      ) : (
                        <>
                          <Badge tone="measured">Your benchmark</Badge>
                          {row.result.remoteId ? <Badge tone="success">Published</Badge> : null}
                        </>
                      )}
                      {m.url ? (
                        <a
                          href={m.url}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          aria-label="Provider website"
                          title="Provider website"
                          className="inline-flex text-text-faint transition-colors hover:text-text"
                        >
                          <ExternalIcon className="h-3.5 w-3.5" />
                        </a>
                      ) : null}
                    </div>
                  </td>

                  <td className="px-4 py-3 align-top text-right">
                    <NumCell value={fmtMs(m.ttft)} best={isBest(m.ttft, minTtft)} bar={m.ttft ? <Bar ratio={minTtft / m.ttft} className="ml-auto mt-2 w-24" /> : null} />
                  </td>
                  <td className="px-4 py-3 align-top text-right">
                    <NumCell value={fmtTps(m.speed)} best={isBest(m.speed, maxSpeed)} bar={m.speed && maxSpeed > 0 ? <Bar ratio={m.speed / maxSpeed} className="ml-auto mt-2 w-24" /> : null} />
                  </td>
                  <td className="px-4 py-3 align-top text-right">
                    <NumCell value={fmtSecs(m.latency)} best={isBest(m.latency, minLatency)} bar={m.latency ? <Bar ratio={minLatency / m.latency} className="ml-auto mt-2 w-24" /> : null} />
                  </td>
                  {showPrice ? (
                    <td className="tnum px-4 py-3 align-top text-right text-xs leading-5">
                      <div>
                        <span className="text-text-muted">in</span> {fmtPrice(m.priceIn)}
                      </div>
                      <div>
                        <span className="text-text-muted">out</span> {fmtPrice(m.priceOut)}
                      </div>
                    </td>
                  ) : null}
                  <td className="tnum px-4 py-3 align-top text-right text-text-muted">{fmtCtx(m.ctx)}</td>
                  <td className="px-4 py-3 align-top" onClick={(e) => e.stopPropagation()}>
                    {row.kind === 'reference' ? (
                      row.mine.length === 0 ? (
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          title="Schedule recurring runs of this provider's official endpoint, with your key"
                          aria-label={`Schedule ${row.ref.name}`}
                          onClick={() => onScheduleDirectory(row.ref)}
                        >
                          <RepeatIcon className="h-3.5 w-3.5" /> Schedule
                        </button>
                      ) : (
                        <Link to="/automations" className="btn-ghost btn-sm" title="You already schedule this provider">
                          Manage
                        </Link>
                      )
                    ) : row.kind === 'measured' ? (
                      <div className="flex items-center justify-end gap-1">
                        <IconBtn
                          title={row.result.remoteId ? 'Remove from bench.research.computer' : signedIn ? 'Publish to bench.research.computer' : 'Sign in to publish this result'}
                          onClick={() => (row.result.remoteId ? onUnpublish(row.result) : onPublish(row.result, row.endpoint))}
                          disabled={busyKey !== null}
                          active={!row.result.remoteId}
                        >
                          {row.result.remoteId ? <CloudOffIcon className="h-3.5 w-3.5" /> : <CloudUpIcon className="h-3.5 w-3.5" />}
                        </IconBtn>
                        <IconBtn title="Schedule recurring runs" onClick={() => onScheduleEndpoint(row.endpoint)} disabled={runningEndpointId === row.endpoint.id}>
                          <RepeatIcon className="h-3.5 w-3.5" />
                        </IconBtn>
                        <IconBtn title="Re-run benchmark" onClick={() => onRerun(row.endpoint)} disabled={runningEndpointId === row.endpoint.id}>
                          <PlayIcon className="h-3.5 w-3.5" />
                        </IconBtn>
                        <IconBtn title="Remove endpoint and result" onClick={() => onDelete(row.endpoint)} danger>
                          <TrashIcon className="h-3.5 w-3.5" />
                        </IconBtn>
                      </div>
                    ) : row.kind === 'community' && row.result.mine ? (
                      <div className="flex items-center justify-end gap-1">
                        <IconBtn title="Remove from bench.research.computer" onClick={() => onDeleteCommunity(row.result.id)} disabled={busyKey !== null} danger>
                          <TrashIcon className="h-3.5 w-3.5" />
                        </IconBtn>
                      </div>
                    ) : null}
                  </td>
                </tr>,
                isOpen ? (
                  <tr key={`${id}-details`} className="border-b border-border bg-surface-2/60">
                    <td colSpan={columns.length + 1} className="px-4 py-4">
                      {row.kind === 'measured' ? (
                        <MeasuredDetails row={row} />
                      ) : row.kind === 'community' ? (
                        <CommunityDetails row={row} />
                      ) : (
                        <DirectoryDetails model={model} row={row} busy={busyKey !== null} onSchedule={() => onScheduleDirectory(row.ref)} onDeleteRun={onDeleteCommunity} />
                      )}
                    </td>
                  </tr>
                ) : null,
              ]
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 space-y-2 text-xs leading-relaxed text-text-muted">
        <p className="flex items-start gap-2">
          <span className="mt-[0.45rem] h-1 w-5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
          <span>Bars are relative to the best provider in each column. Rows you measured inherit the model&apos;s catalog context window.</span>
        </p>
        <p className="flex items-start gap-2">
          <Badge tone="accent" className="mt-0.5 shrink-0">
            <ClockIcon className="h-3 w-3" /> Scheduled
          </Badge>
          <span>Executed by bench.research.computer's Worker, on a signed-in user's schedule, with that user's key — the site itself holds no provider keys. Listed providers (Z.ai, OpenRouter, …) show the
          latest public scheduled run against their official endpoint; until someone schedules one, the row says so.</span>
        </p>
        <p className="flex items-start gap-2">
          <Badge tone="community" className="mt-0.5 shrink-0">
            Published
          </Badge>
          <span>Measured in other visitors' browsers (or with the CLI) and uploaded with their consent. The server recomputes every aggregate from the raw samples and stores no API keys or full endpoint URLs.</span>
        </p>
        {communityStatus === 'error' ? (
          <span className="flex flex-wrap items-center gap-2 text-warn" role="status">
            Published results could not be refreshed: {communityError}
            <button type="button" onClick={onReloadCommunity} className="font-medium underline underline-offset-2 hover:text-text">
              Retry
            </button>
          </span>
        ) : null}
      </div>
    </section>
  )
}

function NumCell({ value, best, bar }: { value: string; best: boolean; bar: React.ReactNode }) {
  return (
    <div>
      <div className={cn('tnum text-sm', best ? 'font-semibold text-text' : value === '—' ? 'text-text-faint' : 'text-text-muted')}>{value}</div>
      {/* No measurement → no track: an empty bar would only be a placeholder. */}
      {bar}
    </div>
  )
}

function IconBtn({
  title,
  onClick,
  danger,
  active,
  disabled,
  children,
}: {
  title: string
  onClick: () => void
  danger?: boolean
  active?: boolean
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-3 hover:text-text disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
        danger && 'hover:text-danger',
        active && 'text-accent-text hover:text-accent-text',
      )}
    >
      {children}
    </button>
  )
}

/** Badges + one-line provenance of a directory row: the latest public scheduled run, else the viewer's own schedule, else "not yet". */
function DirectoryBadges({ row }: { row: Extract<TableRow, { kind: 'reference' }> }) {
  const latest = row.measurements[0] ?? null
  const mine = row.mine[0] ?? null
  return (
    <>
      {latest ? (
        <Badge tone="accent" title="Executed by bench.research.computer's Worker on a user's schedule">
          <ClockIcon className="h-3 w-3" /> Scheduled
        </Badge>
      ) : (
        <Badge tone="neutral" title="The provider's official endpoint, as listed by the site">
          Official endpoint
        </Badge>
      )}
      {latest?.mine ? <Badge tone="measured">yours</Badge> : null}
      <span className="text-xs text-text-faint" data-testid="directory-state">
        {latest ? (
          <>
            <UserIcon className="mr-0.5 inline h-3 w-3" />
            u/{latest.userTag} · {fmtRelative(latest.createdAt)}
            {row.measurements.length > 1 ? ` · ${row.measurements.length} public schedules` : ''}
          </>
        ) : mine ? (
          <>your schedule · {describeScheduleState(mine)}</>
        ) : (
          'no scheduled run yet'
        )}
      </span>
    </>
  )
}

/** "Daily at 06:00 UTC · next Tue 08:00 · last run failed" — the viewer's own schedule, in this browser's time zone. */
function describeScheduleState(s: Schedule): string {
  const next = !s.enabled ? 'paused' : s.nextRunAt ? `next ${fmtLocal(s.nextRunAt)}` : 'no upcoming slot'
  const last = s.lastStatus === 'error' ? ' · last run failed' : s.lastRunAt ? ` · last run ${fmtRelative(s.lastRunAt)}` : ''
  return `${s.cronDescription} · ${next}${last}`
}

function fmtLocal(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  } catch {
    return new Date(ms).toUTCString()
  }
}

function DirectoryDetails({
  model,
  row,
  busy,
  onSchedule,
  onDeleteRun,
}: {
  model: Model
  row: Extract<TableRow, { kind: 'reference' }>
  busy: boolean
  onSchedule: () => void
  onDeleteRun: (id: string) => void
}) {
  const r = row.ref
  const dir = directoryEndpoint(r, model)
  const latest = row.measurements[0] ?? null
  const mine = row.mine[0] ?? null
  const source = latest
    ? "Scheduled run — executed by bench.research.computer's Worker on a user's schedule. The endpoint is the site's; the API key was the user's own and is never shown."
    : mine
      ? 'Your schedule — waiting for its first public run.'
      : 'Not measured yet. The site takes no measurements of its own: schedule this endpoint with your key to fill the row (public by default).'
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_1fr]">
      <dl className="space-y-2 text-xs">
        <Detail label="Source" value={source} />
        {dir ? (
          <>
            <Detail label="Endpoint" value={<span className="font-mono">{dir.baseUrl}</span>} />
            <Detail label="Protocol / model" value={`${dir.protocol} · ${dir.modelId}`} />
          </>
        ) : null}
        {latest ? (
          <>
            <Detail label="Latest run" value={`u/${latest.userTag}${latest.mine ? ' (you)' : ''} · ${fmtDate(latest.createdAt)}`} />
            <Detail label="Repetitions" value={`${latest.reps} per task (after 1 warm-up)`} />
          </>
        ) : null}
        {mine ? <Detail label="Your schedule" value={`${mine.label} · ${describeScheduleState(mine)}${mine.lastError ? ` · ${mine.lastError}` : ''}`} /> : null}
        {r.url ? (
          <Detail
            label="Website"
            value={
              <a href={r.url} target="_blank" rel="noreferrer" className="text-accent-text hover:underline">
                {r.url}
              </a>
            }
          />
        ) : null}
        <div className="flex flex-wrap gap-2 pt-1">
          {row.mine.length === 0 ? (
            <button type="button" className="btn-primary btn-sm" onClick={onSchedule}>
              <RepeatIcon className="h-3.5 w-3.5" /> Schedule this provider
            </button>
          ) : (
            <Link to="/automations" className="btn btn-sm">
              Your automations <ArrowRightIcon className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      </dl>
      <div className="space-y-3">
        {latest ? <SamplesTable samples={latest.samples} /> : <p className="rounded-lg border border-dashed border-border px-3 py-4 text-xs text-text-muted">Numbers appear here after the first scheduled run.</p>}
        {row.measurements.length > 0 ? (
          <div>
            <div className="mb-1.5 text-xs font-medium text-text-muted">Public schedules measuring this endpoint ({row.measurements.length})</div>
            <ul className="divide-y divide-border rounded-lg border border-border text-xs">
              {row.measurements.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span className="tnum text-text-muted">
                    <UserIcon className="mr-1 inline h-3 w-3" />
                    u/{m.userTag}
                    {m.mine ? ' (you)' : ''} · {fmtRelative(m.createdAt)} · {fmtTps(m.tokensPerSec)} · {m.reps}×
                  </span>
                  {m.mine ? (
                    <IconBtn title="Remove this run from bench.research.computer" onClick={() => onDeleteRun(m.id)} disabled={busy} danger>
                      <TrashIcon className="h-3.5 w-3.5" />
                    </IconBtn>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function SamplesTable({ samples }: { samples: BenchmarkResult['samples'] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-border text-left text-text-faint">
            <th className="px-3 py-2 font-medium">Task</th>
            <th className="px-3 py-2 text-right font-medium">Rep</th>
            <th className="px-3 py-2 text-right font-medium">TTFT</th>
            <th className="px-3 py-2 text-right font-medium">Total</th>
            <th className="px-3 py-2 text-right font-medium">Out tokens</th>
            <th className="px-3 py-2 text-right font-medium">In tokens</th>
            <th className="px-3 py-2 text-right font-medium">Speed</th>
          </tr>
        </thead>
        <tbody className="tnum">
          {samples.map((s) => (
            <tr key={`${s.task}-${s.rep}`} className="border-b border-border/60 last:border-b-0">
              <td className="px-3 py-1.5 text-text-muted">{TASKS[s.task].label}</td>
              <td className="px-3 py-1.5 text-right text-text-muted">{s.rep}</td>
              <td className="px-3 py-1.5 text-right text-text">{fmtMs(s.ttftMs)}</td>
              <td className="px-3 py-1.5 text-right text-text">{fmtMs(s.totalMs)}</td>
              <td className="px-3 py-1.5 text-right text-text">{s.outputTokens}</td>
              <td className="px-3 py-1.5 text-right text-text-muted">{s.promptTokens ?? '—'}</td>
              <td className="px-3 py-1.5 text-right text-text">{fmtTps(s.tokensPerSec)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function MeasuredDetails({ row }: { row: Extract<TableRow, { kind: 'measured' }> }) {
  const { endpoint, result } = row
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,18rem)_1fr]">
      <dl className="space-y-2 text-xs">
        <Detail label="Endpoint" value={<span className="font-mono">{endpoint.baseUrl}</span>} />
        <Detail label="Protocol / model" value={`${endpoint.protocol} · ${result.providerModelId}`} />
        <Detail label="API key" value={<span className="font-mono">{maskKey(endpoint.apiKey)}</span>} />
        <Detail label="Run" value={`${fmtDate(result.createdAt)} · ${result.client}`} />
        <Detail label="Repetitions" value={`${result.reps} per task (after 1 warm-up)`} />
        <Detail
          label="Published"
          value={
            result.remoteId ? (
              <span className="text-success">Yes — visible to everyone on bench.research.computer</span>
            ) : (
              <span className="text-text-muted">No — only in this browser. Use the cloud button to share.</span>
            )
          }
        />
      </dl>
      <SamplesTable samples={result.samples} />
    </div>
  )
}

/** The "Over time" chart only exists inside an expanded row — keep it out of the model page's first load. */
const HistoryChart = lazy(() => import('./HistoryChart').then((m) => ({ default: m.HistoryChart })))

function CommunityDetails({ row }: { row: Extract<TableRow, { kind: 'community' }> }) {
  const c = row.result
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,18rem)_1fr]">
      <dl className="space-y-2 text-xs">
        <Detail
          label="Measured"
          value={
            c.source === 'scheduled'
              ? "by bench.research.computer's Worker, on the publisher's schedule, with the publisher's key (stored encrypted, never shown)"
              : 'by the publisher, in their browser or with the CLI, and uploaded with their consent'
          }
        />
        <Detail label="Endpoint host" value={<span className="font-mono">{c.baseUrlHost ?? 'not shared'}</span>} />
        <Detail label="Protocol / model" value={`${c.protocol} · ${c.providerModelId}`} />
        <Detail label={c.visibility === 'private' ? 'Run' : 'Published'} value={`${fmtDate(c.createdAt)} · ${fmtRelative(c.createdAt)}`} />
        <Detail
          label="Shared"
          value={
            c.visibility === 'private'
              ? 'No — from one of your schedules that keeps results private; only you see this row'
              : 'Yes — on the public leaderboard under your anonymous tag'
          }
        />
        <Detail label="Publisher" value={`u/${c.userTag}${c.mine ? ' (you)' : ''}${c.region ? ` · measured from ${c.region}` : ''}`} />
        <Detail label="Repetitions" value={`${c.reps} per task (after 1 warm-up) · ${c.client ?? 'unknown client'}`} />
        <Detail label="Total tokens" value={c.totalTokens.toLocaleString()} />
      </dl>
      <div className="min-w-0 space-y-4">
        <Suspense fallback={null}>
          <HistoryChart resultId={c.id} />
        </Suspense>
        <SamplesTable samples={c.samples} />
      </div>
    </div>
  )
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-text-faint">{label}</dt>
      <dd className="mt-0.5 break-all text-text">{value}</dd>
    </div>
  )
}
