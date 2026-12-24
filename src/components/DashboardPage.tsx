/**
 * "Your dashboard" (/dashboard): every result the user's endpoints produced — across models, devices and the
 * scheduler — and what those runs consumed, plus the endpoints saved in this browser that have no run anywhere yet.
 * A lazy chunk opened from the account menu.
 *
 * Two ledgers feed it. Results: this browser's localStorage (every run made here) merged with the account's rows
 * on the server (published results and the private rows of schedules, GET /api/me/results) — see
 * src/lib/dashboard.ts. Tokens: this browser's ledger (brc.usage.v1) merged with the server's (GET /api/me/usage),
 * which also counts scheduled runs and CLI publishes — see src/lib/usage.ts. Signed out, only this browser's
 * half is shown, with a nudge to sign in.
 */
import { lazy, Suspense, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { useLocalUsage } from '../hooks/useLocalUsage'
import { useAuth } from '../hooks/useAuth'
import { useCatalog } from '../hooks/useCatalog'
import { api, describeApiError } from '../lib/api'
import { groupByEndpoint, mergeResults, type DashResult, type EndpointGroup } from '../lib/dashboard'
import { fmtDate, fmtMs, fmtRelative, fmtTps, fmtTokens, maskKey } from '../lib/format'
import { clearLocalUsage, mergeUsage, totalsOf, type ServerUsageRow, type UsageRow } from '../lib/usage'
import { modelPath } from '../lib/routing'
import type { BenchmarkResult, CommunityResult, Endpoint } from '../types'
import { Badge } from './Badge'
import { Link } from './Link'
import { ArrowRightIcon, CloudUpIcon, RepeatIcon, TrashIcon } from './icons'

/** Scheduling a saved endpoint from here: with no model page in context, the dialog asks which site model. */
const ScheduleDialog = lazy(() => import('./AutomationsPage').then((m) => ({ default: m.ScheduleDialog })))

interface Props {
  results: BenchmarkResult[]
  endpoints: Endpoint[]
  /** Removing an endpoint here has the same effect as the model page's row action. */
  setEndpoints: Dispatch<SetStateAction<Endpoint[]>>
  setResults: Dispatch<SetStateAction<BenchmarkResult[]>>
}

interface Remote {
  userId: string
  results: CommunityResult[]
  usage: ServerUsageRow[]
}

export function DashboardPage({ results, endpoints, setEndpoints, setResults }: Props) {
  const { user, pending, openSignIn } = useAuth()
  const catalog = useCatalog()
  const localUsage = useLocalUsage()
  // Keyed by user so a stale list from a previous session is never shown to the next one.
  const [remote, setRemote] = useState<Remote | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const [busy, setBusy] = useState(false)
  const [scheduleFor, setScheduleFor] = useState<Endpoint | null>(null)

  useEffect(() => {
    if (!user) return
    let alive = true
    Promise.all([api.myResults(), api.usage()])
      .then(([r, u]) => {
        if (alive) setRemote({ userId: user.id, results: r.results, usage: u.usage })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setRemote({ userId: user.id, results: [], usage: [] })
        setError(describeApiError(err))
      })
    return () => {
      alive = false
    }
  }, [user])

  const mine = user && remote?.userId === user.id ? remote : null
  const signedIn = Boolean(user) && !pending
  const merged = useMemo(() => mergeResults(results, endpoints, mine?.results ?? null), [results, endpoints, mine])
  const groups = useMemo(() => groupByEndpoint(merged, endpoints), [merged, endpoints])
  // Saved endpoints with no row anywhere ("Save without running", or a run that was deleted): nothing groups them.
  const unrun = useMemo(() => endpoints.filter((e) => !groups.some((g) => g.endpoint?.id === e.id)), [endpoints, groups])
  const usage = useMemo(() => mergeUsage(localUsage, mine?.usage ?? null), [localUsage, mine])
  const totals = useMemo(() => totalsOf(usage), [usage])
  const models = useMemo(() => new Set(merged.map((r) => r.modelId)), [merged])
  const modelName = (id: string) => catalog.get(id)?.name ?? id

  /** The endpoint, its results in this browser, and their published copies (best effort), so nothing lingers unattributed. */
  function removeEndpoint(endpoint: Endpoint) {
    setEndpoints((prev) => prev.filter((e) => e.id !== endpoint.id))
    setResults((prev) => prev.filter((r) => r.endpointId !== endpoint.id))
    for (const r of results) {
      if (r.endpointId === endpoint.id && r.remoteId) void api.remove(r.remoteId).catch(() => undefined)
    }
  }

  async function reset() {
    setBusy(true)
    setError(null)
    try {
      if (user) await api.clearUsage()
      clearLocalUsage()
      if (user) {
        const u = await api.usage()
        setRemote((prev) => (prev ? { ...prev, usage: u.usage } : prev))
      }
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(false)
      setConfirmReset(false)
    }
  }

  const loading = signedIn && !mine && !error

  return (
    <div className="mx-auto max-w-5xl space-y-8 pt-8">
      <div>
        <h1 className="display text-2xl font-semibold">Your dashboard</h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-text-muted">
          Every benchmark your endpoints produced — across models, devices and the scheduler — and what those runs consumed.
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-4">
        <Stat label="Endpoints" value={String(groups.length + unrun.length)} />
        <Stat label="Models" value={String(models.size)} />
        <Stat label="Runs" value={String(totals.runs)} />
        <Stat
          label="Tokens"
          value={fmtTokens(totals.outputTokens + totals.promptTokens)}
          sub={`${fmtTokens(totals.outputTokens)} out · ${fmtTokens(totals.promptTokens)} in`}
        />
      </dl>

      {!signedIn && !pending ? (
        <div className="card flex flex-col items-start gap-3 p-6">
          <p className="text-sm text-text-muted">
            You are seeing this browser&apos;s runs only. Sign in to add your scheduled runs, CLI publishes and other devices.
          </p>
          <button type="button" className="btn-primary text-sm" onClick={() => openSignIn({ intent: 'Sign in to see your dashboard' })}>
            Sign in
          </button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/5 px-4 py-3 text-xs text-danger">
          {error}
        </p>
      ) : null}

      {/* Results */}
      <section aria-labelledby="dashboard-results">
        <h2 id="dashboard-results" className="text-base font-semibold tracking-tight">
          Results
          <span className="ml-2 text-sm font-normal text-text-muted">
            {merged.length === 0 ? '' : `${merged.length} endpoint × model · latest run each`}
          </span>
        </h2>
        {loading ? <div className="mt-3 h-32 animate-pulse rounded-xl bg-surface-2" aria-label="Loading results" /> : null}
        {!loading && groups.length === 0 && unrun.length === 0 ? (
          <div className="card mt-3 flex flex-col items-start gap-3 p-6">
            <p className="text-sm text-text-muted">
              No results yet. Open a model page, add your endpoint and run a benchmark — it shows up here, on every device.
            </p>
            <Link to="/" className="btn text-sm">
              Browse models
            </Link>
          </div>
        ) : null}
        {!loading ? (
          <ul className="mt-3 space-y-4">
            {groups.map((g) => (
              <EndpointCard key={g.id} group={g} modelName={modelName} onRemove={g.endpoint ? () => removeEndpoint(g.endpoint!) : undefined} />
            ))}
          </ul>
        ) : null}
        {!loading && unrun.length > 0 ? (
          <div className="card mt-4">
            <div className="flex items-baseline gap-2 border-b border-border px-5 py-3">
              <h3 className="text-sm font-semibold">Saved endpoints without runs</h3>
              <span className="tnum text-xs text-text-faint">{unrun.length}</span>
            </div>
            <ul className="divide-y divide-border">
              {unrun.map((ep) => (
                <li key={ep.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {ep.label}
                      <Badge>{ep.protocol}</Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-text-faint">
                      <span className="truncate font-mono">{ep.baseUrl}</span>
                      <span className="font-mono">{maskKey(ep.apiKey)}</span>
                      {Object.keys(ep.modelIds ?? {}).length > 0 ? (
                        <span>
                          serves{' '}
                          {Object.keys(ep.modelIds ?? {})
                            .map((id) => modelName(id))
                            .join(', ')}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setScheduleFor(ep)}
                      title="Run this endpoint on a schedule from Cloudflare's edge"
                    >
                      <RepeatIcon className="h-3.5 w-3.5" /> Schedule
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon hover:bg-danger/10 hover:text-danger"
                      onClick={() => removeEndpoint(ep)}
                      aria-label={`Delete ${ep.label}`}
                      title="Remove endpoint"
                    >
                      <TrashIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <p className="border-t border-border px-5 py-2.5 text-xs text-text-faint">
              Saved with “Save without running”. To measure one now, open its model page and press{' '}
              <span className="text-text-muted">Benchmark your endpoint</span>.
            </p>
          </div>
        ) : null}
      </section>

      {/* Token usage */}
      <section aria-labelledby="dashboard-usage">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="dashboard-usage" className="text-base font-semibold tracking-tight">
            Token usage
            <span className="ml-2 text-sm font-normal text-text-muted">
              {totals.runs === 0
                ? ''
                : `${totals.runs} runs · ${fmtTokens(totals.outputTokens)} output · ${fmtTokens(totals.promptTokens)} prompt`}
            </span>
          </h2>
          {usage.length > 0 ? (
            confirmReset ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-text-muted">Start the ledger from zero?</span>
                <button
                  type="button"
                  className="btn btn-sm hover:bg-danger/10 hover:text-danger"
                  onClick={() => void reset()}
                  disabled={busy}
                >
                  {busy ? 'Resetting…' : 'Yes, reset'}
                </button>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirmReset(false)} disabled={busy}>
                  Keep
                </button>
              </div>
            ) : (
              <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirmReset(true)} disabled={busy}>
                <TrashIcon className="h-3.5 w-3.5" /> Reset usage
              </button>
            )
          ) : null}
        </div>
        {loading ? <div className="mt-3 h-32 animate-pulse rounded-xl bg-surface-2" aria-label="Loading usage" /> : null}
        {!loading && usage.length === 0 ? <p className="mt-3 text-sm text-text-muted">No runs counted yet.</p> : null}
        {!loading && usage.length > 0 ? (
          <div className="card mt-3 overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                  <th scope="col" className="px-4 py-3">
                    Endpoint
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Model
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Runs
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Output tokens
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Prompt tokens
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Last run
                  </th>
                </tr>
              </thead>
              <tbody>
                {usage.map((u) => (
                  <UsageRowView key={usageRowKey(u)} row={u} modelName={modelName} />
                ))}
                <tr className="border-t border-border font-medium">
                  <td className="px-4 py-3" colSpan={2}>
                    Total
                  </td>
                  <td className="tnum px-4 py-3 text-right">{totals.runs}</td>
                  <td className="tnum px-4 py-3 text-right">{fmtTokens(totals.outputTokens)}</td>
                  <td className="tnum px-4 py-3 text-right">{fmtTokens(totals.promptTokens)}</td>
                  <td className="px-4 py-3" />
                </tr>
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="mt-2 text-xs leading-relaxed text-text-faint">
          Counted per benchmark run from the recorded samples; the one warm-up request per run is not included.{' '}
          <span className="text-text-muted">≈</span> = some prompt token counts were estimated from the task&apos;s prompt because the
          provider reported none. Scheduled runs and CLI publishes are counted by the server; runs made here are reported to your account
          when signed in
          {signedIn ? '' : ' — sign in to sync them'}.
        </p>
      </section>

      <p className="text-xs leading-relaxed text-text-faint">
        <Link to="/automations" className="text-text-muted hover:text-accent-text">
          Your automations
        </Link>{' '}
        hold the schedules behind the <ScheduledBadge /> rows; published rows can be removed from the model page.
      </p>

      {scheduleFor ? (
        <Suspense fallback={null}>
          <ScheduleDialog model={null} target={{ kind: 'endpoint', endpoint: scheduleFor }} onClose={() => setScheduleFor(null)} />
        </Suspense>
      ) : null}
    </div>
  )
}

function usageRowKey(u: UsageRow): string {
  return `${u.providerLabel}\u0000${u.baseUrlHost ?? ''}\u0000${u.providerModelId}\u0000${u.modelId}`
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0 bg-surface px-4 py-3">
      <dt className="text-xs font-medium text-text-muted">{label}</dt>
      <dd className="tnum mt-1 text-xl font-semibold tracking-tight">{value}</dd>
      {sub ? <dd className="text-xs text-text-faint">{sub}</dd> : null}
    </div>
  )
}

function EndpointCard({ group: g, modelName, onRemove }: { group: EndpointGroup; modelName: (id: string) => string; onRemove?: () => void }) {
  const first = g.rows[0]
  return (
    <li className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold tracking-tight">{g.label}</h3>
          <p className="mt-0.5 truncate text-xs text-text-faint">
            {g.baseUrlHost ?? 'no host recorded'}
            {g.endpoint ? (
              <>
                {' · '}
                <span title="The saved endpoint's key, masked">{maskKey(g.endpoint.apiKey)}</span>
                {' · '}
                {g.endpoint.protocol}
              </>
            ) : null}
            {' · '}
            {g.rows.length} {g.rows.length === 1 ? 'model' : 'models'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {first ? (
            <Link to={modelPath(first.modelId)} className="inline-flex items-center gap-1 py-1.5 text-xs text-text-muted transition-colors hover:text-accent-text">
              Open {modelName(first.modelId)} <ArrowRightIcon className="h-3 w-3" />
            </Link>
          ) : null}
          {onRemove ? (
            <button
              type="button"
              className="btn btn-icon hover:bg-danger/10 hover:text-danger"
              onClick={onRemove}
              aria-label={`Delete ${g.label}`}
              title="Remove endpoint and its results"
            >
              <TrashIcon className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>
      {/* Scrolls sideways on phones rather than squeezing values onto two lines or out of the card. */}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[36rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
              <th scope="col" className="px-2 py-2">
                Model
              </th>
              <th scope="col" className="px-2 py-2">
                Provider model id
              </th>
              <th scope="col" className="px-2 py-2 text-right">
                TTFT
              </th>
              <th scope="col" className="px-2 py-2 text-right">
                Speed
              </th>
              <th scope="col" className="px-2 py-2 text-right">
                Latency
              </th>
              <th scope="col" className="px-2 py-2 text-right">
                When
              </th>
              <th scope="col" className="px-2 py-2 text-right">
                Source
              </th>
            </tr>
          </thead>
          <tbody>
            {g.rows.map((r) => (
              <ResultRow key={r.key} r={r} modelName={modelName} />
            ))}
          </tbody>
        </table>
      </div>
    </li>
  )
}

function ResultRow({ r, modelName }: { r: DashResult; modelName: (id: string) => string }) {
  return (
    <tr className="border-b border-border/60 last:border-0">
      <td className="whitespace-nowrap px-2 py-2">
        <Link to={modelPath(r.modelId)} className="font-medium hover:text-accent-text">
          {modelName(r.modelId)}
        </Link>
      </td>
      <td className="px-2 py-2 font-mono text-xs text-text-muted">{r.providerModelId}</td>
      <td className="tnum whitespace-nowrap px-2 py-2 text-right">{fmtMs(r.ttftMs)}</td>
      <td className="tnum whitespace-nowrap px-2 py-2 text-right">{fmtTps(r.tokensPerSec)}</td>
      <td className="tnum whitespace-nowrap px-2 py-2 text-right">{fmtMs(r.latencyMs)}</td>
      <td className="px-2 py-2 text-right text-xs text-text-muted" title={fmtDate(r.createdAt)}>
        {fmtRelative(r.createdAt)}
      </td>
      <td className="px-2 py-2 text-right">
        <OriginBadge origin={r.origin} />
      </td>
    </tr>
  )
}

function OriginBadge({ origin }: { origin: DashResult['origin'] }) {
  if (origin === 'scheduled') return <ScheduledBadge />
  if (origin === 'published') return <Badge tone="success">Published</Badge>
  return (
    <Badge tone="neutral" title="Measured in this browser; not published">
      This browser
    </Badge>
  )
}

function ScheduledBadge() {
  return (
    <Badge tone="accent" title="Measured by the scheduler from one of your automations">
      <RepeatIcon className="h-3 w-3" /> Scheduled
    </Badge>
  )
}

function UsageRowView({ row: u, modelName }: { row: UsageRow; modelName: (id: string) => string }) {
  const estimated = u.estimatedRuns > 0
  return (
    <tr className="border-b border-border/60 last:border-0">
      <td className="px-4 py-3">
        <div className="font-medium">{u.providerLabel}</div>
        <div className="truncate text-xs text-text-faint">{u.baseUrlHost ?? 'no host recorded'}</div>
      </td>
      <td className="px-4 py-3">
        <Link to={modelPath(u.modelId)} className="hover:text-accent-text">
          {modelName(u.modelId)}
        </Link>
        <div className="truncate font-mono text-xs text-text-faint">{u.providerModelId}</div>
      </td>
      <td className="tnum px-4 py-3 text-right">{u.runs}</td>
      <td className="tnum px-4 py-3 text-right">{fmtTokens(u.outputTokens)}</td>
      <td
        className="tnum px-4 py-3 text-right"
        title={estimated ? `${u.estimatedRuns} of ${u.runs} runs had estimated prompt tokens` : undefined}
      >
        {estimated ? '≈ ' : ''}
        {fmtTokens(u.promptTokens)}
      </td>
      <td className="px-4 py-3 text-right text-xs text-text-muted" title={fmtDate(u.lastAt)}>
        {u.pending ? <CloudUpIcon className="mr-1 inline h-3 w-3 text-accent-text" aria-label="Not synced yet" /> : null}
        {fmtRelative(u.lastAt)}
      </td>
    </tr>
  )
}
