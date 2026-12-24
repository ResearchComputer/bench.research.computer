/**
 * "Your automations" (/automations) and the "Schedule recurring runs" dialog. One lazy chunk, shared by
 * App (the page) and ModelPage (the dialog opened from a saved endpoint or a listed provider), so the cron
 * helpers in lib/schedule.ts stay off the first-load bundle.
 *
 * Privacy: creating a schedule is the only place where a user's API key leaves the browser. The dialog says
 * so, requires explicit consent, and the Worker stores the key encrypted (worker/secretbox.ts).
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useCatalog } from '../hooks/useCatalog'
import { useAuth } from '../hooks/useAuth'
import { api, describeApiError } from '../lib/api'
import { directoryEndpoint } from '../lib/directory'
import { providerModelIdFor } from '../lib/endpoints'
import { hostOf } from '../lib/payload'
import { cn, fmtDate, fmtMs, fmtRelative, fmtSecs, fmtTps, maskKey } from '../lib/format'
import { PROTOCOL_OPTIONS } from '../lib/protocols'
import { AUTOMATIONS_PATH, modelPath, navigate } from '../lib/routing'
import { describeCron, displayZone, fmtInZone, shortZone } from '../lib/schedule'
import { useScheduleWhen } from '../hooks/useScheduleWhen'
import { explainScheduleError, failureStreak } from '../lib/scheduleError'
import type { Model, Protocol, Schedule, SchedulePatch, ScheduleTarget } from '../types'
import { Badge } from './Badge'
import { Link } from './Link'
import { CheckIcon, ClockIcon, LockIcon, PlayIcon, PlusIcon, RepeatIcon, ShieldIcon, TrashIcon, XIcon } from './icons'
import { ScheduleConsent, ScheduleErrorNote, ScheduleWhen } from './ScheduleFields'

const REPS_OPTIONS = [1, 3, 5] as const

// ---------------------------------------------------------------------------
// Automations page
// ---------------------------------------------------------------------------

export function AutomationsPage() {
  const { user, pending, openSignIn } = useAuth()
  // Keyed by user so a stale list from a previous session is never shown to the next one.
  const [state, setState] = useState<{ userId: string; schedules: Schedule[]; configured: boolean } | null>(null)
  const schedules = user && state?.userId === user.id ? state.schedules : null
  const configured = state?.configured ?? true
  const [error, setError] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  // Schedules with a "Run now" in flight: id → when it was requested (cleared once lastRunAt moves past it).
  const [runStarted, setRunStarted] = useState<Map<string, number>>(() => new Map())

  useEffect(() => {
    if (!user) return
    let alive = true
    api
      .schedules()
      .then(({ schedules: list, configured: ok }) => {
        if (alive) setState({ userId: user.id, schedules: list, configured: ok })
      })
      .catch((err: unknown) => {
        if (!alive) return
        setState({ userId: user.id, schedules: [], configured: true })
        setError(describeApiError(err))
      })
    return () => {
      alive = false
    }
  }, [user])

  // Poll while a manual run is in flight (the benchmark takes ~30 s).
  useEffect(() => {
    if (runStarted.size === 0) return
    const started = Date.now()
    const timer = setInterval(async () => {
      let list: Schedule[] = []
      try {
        list = (await api.schedules()).schedules
      } catch {
        return
      }
      setState((prev) => (prev ? { ...prev, schedules: list } : prev))
      setRunStarted((prev) => {
        const next = new Map(prev)
        for (const [id, at] of prev)
          if (list.find((s) => s.id === id)?.lastRunAt !== null && (list.find((s) => s.id === id)?.lastRunAt ?? 0) >= at) next.delete(id)
        return next
      })
      // Give up polling after 2 minutes; the tick/history will catch up on the next visit.
      if (Date.now() - started > 120_000) setRunStarted(new Map())
    }, 3000)
    return () => clearInterval(timer)
  }, [runStarted.size])

  const replace = (s: Schedule) =>
    setState((prev) => (prev ? { ...prev, schedules: prev.schedules.map((x) => (x.id === s.id ? s : x)) } : prev))

  async function patch(id: string, p: SchedulePatch) {
    setBusy(`patch:${id}`)
    setError(null)
    try {
      replace((await api.updateSchedule(id, p)).schedule)
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(null)
    }
  }

  async function remove(id: string) {
    setBusy(`del:${id}`)
    setError(null)
    try {
      await api.deleteSchedule(id)
      setState((prev) => (prev ? { ...prev, schedules: prev.schedules.filter((s) => s.id !== id) } : prev))
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(null)
    }
  }

  async function runNow(id: string) {
    setBusy(`run:${id}`)
    setError(null)
    try {
      await api.runSchedule(id)
      setRunStarted((prev) => new Map(prev).set(id, Date.now() - 1000))
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 pt-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="display text-2xl font-semibold">Your automations</h1>
          <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-text-muted">
            Recurring benchmarks for your own endpoints, run from Cloudflare&apos;s edge on your schedule. Share the numbers on the
            leaderboard, or keep them private — either way they replace the previous run instead of piling up.
          </p>
        </div>
        {user && schedules !== null ? (
          <button type="button" className="btn-primary text-sm" onClick={() => setDialogOpen(true)} disabled={!configured}>
            <PlusIcon className="h-4 w-4" /> New schedule
          </button>
        ) : null}
      </div>

      {pending ? <div className="h-24 animate-pulse rounded-xl bg-surface-2" aria-label="Checking session" /> : null}

      {!pending && !user ? (
        <div className="card flex flex-col items-start gap-3 p-6">
          <p className="text-sm text-text-muted">Sign in to schedule recurring runs and see their history.</p>
          <button
            type="button"
            className="btn-primary text-sm"
            onClick={() => openSignIn({ intent: 'Sign in to manage your automations' })}
          >
            Sign in
          </button>
        </div>
      ) : null}

      {user && !configured ? (
        <div className="rounded-lg border border-warn/40 bg-warn/5 px-4 py-3 text-xs text-warn">
          Scheduled runs are not configured on this deployment: the Worker has no <code className="font-mono">BENCH_ENCRYPTION_KEY</code>{' '}
          secret to encrypt stored keys with. Set it and re-deploy to enable them.
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="rounded-lg border border-danger/40 bg-danger/5 px-4 py-3 text-xs text-danger">
          {error}
        </p>
      ) : null}

      {user && schedules === null && !error ? (
        <div className="h-32 animate-pulse rounded-xl bg-surface-2" aria-label="Loading schedules" />
      ) : null}

      {user && schedules && schedules.length === 0 ? (
        <div className="card flex flex-col items-start gap-3 p-6">
          <p className="text-sm text-text-muted">
            No schedules yet. Open a model page, add your endpoint and click <span className="text-text">Schedule</span> — or start here.
          </p>
          <Link to="/" className="btn text-sm">
            Browse models
          </Link>
        </div>
      ) : null}

      {user && schedules ? (
        <ul className="space-y-4">
          {schedules.map((s) => (
            <ScheduleCard
              key={s.id}
              schedule={s}
              busy={busy}
              running={runStarted.has(s.id)}
              onPatch={(p) => void patch(s.id, p)}
              onRemove={() => void remove(s.id)}
              onRun={() => void runNow(s.id)}
            />
          ))}
        </ul>
      ) : null}

      <p className="text-xs leading-relaxed text-text-faint">
        Keys for scheduled endpoints are stored encrypted (AES-256-GCM) and only ever sent to the endpoint you named; deleting a schedule
        erases the key and its history. Published results stay until you remove them.
      </p>

      {dialogOpen ? <ScheduleDialog model={null} target={{ kind: 'custom' }} onClose={() => setDialogOpen(false)} /> : null}
    </div>
  )
}

function ScheduleCard({
  schedule: s,
  busy,
  running,
  onPatch,
  onRemove,
  onRun,
}: {
  schedule: Schedule
  busy: string | null
  running: boolean
  onPatch: (p: SchedulePatch) => void
  onRemove: () => void
  onRun: () => void
}) {
  const { models } = useCatalog()
  const zone = displayZone(s.timezone)
  const okRuns = s.runs.filter((r) => r.status === 'ok')
  const disabled = busy !== null
  const next = s.enabled && s.nextRunAt ? fmtInZone(s.nextRunAt, zone, { weekday: true }) : null
  const last = s.lastRunAt ? (s.runs.find((r) => r.at === s.lastRunAt) ?? null) : null
  const failure = s.lastStatus === 'error' ? explainScheduleError(s.lastError ?? last?.error ?? '', s.baseUrlHost) : null
  const streak = failure ? failureStreak(s.runs) : 0

  return (
    <li className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-base font-semibold tracking-tight">{s.label}</h2>
            {s.share ? (
              <Badge tone="community">Public</Badge>
            ) : (
              <Badge tone="neutral">
                <LockIcon className="h-3 w-3" /> Private
              </Badge>
            )}
            {!s.enabled ? <Badge tone="neutral">Paused</Badge> : null}
            {running ? <Badge tone="measured">running…</Badge> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-text-faint">
            <Link to={modelPath(s.modelId)} className="font-medium text-text-muted hover:text-text">
              {models.find((m) => m.id === s.modelId)?.name ?? s.modelId}
            </Link>
            <span className="font-mono">{s.baseUrlHost ?? 'no host'}</span>
            <span className="font-mono">
              {s.protocol} · {s.providerModelId}
            </span>
            {s.keyHint ? <span className="font-mono">key {s.keyHint}</span> : <span>keyless</span>}
            <span>
              {s.reps} rep{s.reps === 1 ? '' : 's'}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="btn btn-sm"
            onClick={onRun}
            disabled={disabled || running}
            title="Run this endpoint now (does not change the schedule)"
          >
            <PlayIcon className="h-3.5 w-3.5" /> {running ? 'Running…' : 'Run now'}
          </button>
          <button type="button" className="btn btn-sm" onClick={() => onPatch({ enabled: !s.enabled })} disabled={disabled}>
            {s.enabled ? 'Pause' : 'Resume'}
          </button>
          <button
            type="button"
            className={cn('btn btn-sm', s.share ? '' : 'hover:text-success')}
            onClick={() => onPatch({ share: !s.share })}
            disabled={disabled}
            title={s.share ? 'Keep future runs private' : 'Publish future runs to the leaderboard'}
          >
            {s.share ? 'Make private' : 'Share publicly'}
          </button>
          <button
            type="button"
            className="btn btn-icon hover:bg-danger/10 hover:text-danger"
            onClick={onRemove}
            disabled={disabled}
            aria-label={`Delete ${s.label}`}
          >
            <TrashIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <div className="text-xs">
          <div className="mb-0.5 text-xs font-medium text-text-muted">When</div>
          <div className="text-text">{s.cronDescription}</div>
          <div className="mt-0.5 text-text-faint">
            {s.enabled ? (next ? `next ${next} (${shortZone(zone)})` : 'no upcoming slot') : 'paused'}
            {s.timezone && zone !== s.timezone ? ` · set in ${shortZone(s.timezone)}` : ''}
          </div>
        </div>
        <div className="text-xs">
          <div className="mb-0.5 text-xs font-medium text-text-muted">Last run</div>
          {s.lastRunAt ? (
            <div className="text-text">
              {s.lastStatus === 'ok' && last?.ttftMs != null ? (
                <>
                  <span className="text-success">✓</span> {fmtMs(last.ttftMs)} ttft · {fmtTps(last.tokensPerSec ?? 0)} ·{' '}
                  {fmtSecs(last.latencyMs ?? 0)}
                </>
              ) : (
                <div className="max-w-[16rem] truncate text-danger" title={s.lastError ?? ''}>
                  ✗ {failure?.headline ?? 'failed'}
                </div>
              )}
            </div>
          ) : (
            <div className="text-text-faint">not yet</div>
          )}
          {s.lastRunAt ? (
            <div className="mt-0.5 text-text-faint">
              {fmtRelative(s.lastRunAt)} · created {fmtDate(s.createdAt)}
            </div>
          ) : null}
        </div>
        <div className="text-xs">
          <div className="mb-0.5 text-xs font-medium text-text-muted">History</div>
          <Sparkline
            values={okRuns.map((r) => r.ttftMs).filter((v): v is number => v !== null)}
            ariaLabel="Time to first token over recent runs"
          />
          <div className="mt-0.5 text-text-faint">
            {s.runs.length === 0 ? 'no runs yet' : `${s.runs.length} recent run${s.runs.length === 1 ? '' : 's'} · ${okRuns.length} ok`}
            {s.lastResultId ? (
              <>
                {' · '}
                <Link to={`${modelPath(s.modelId)}#${`community-${s.lastResultId}`}`} className="text-text-muted hover:text-text">
                  latest result
                </Link>
              </>
            ) : null}
          </div>
        </div>
      </div>
      {failure ? (
        <div role="status" aria-label="Last run failed" className="mt-4 rounded-lg border border-danger/30 bg-danger/5 px-4 py-3 text-xs">
          <p className="text-text">
            <span className="text-danger">✗</span>{' '}
            <span className={failure.kind === 'other' ? 'break-words font-mono text-xs' : 'font-semibold'}>{failure.headline}</span>
            <span className="text-text-faint">
              {s.lastRunAt ? ` · ${fmtRelative(s.lastRunAt)}` : ''}
              {streak > 1 ? ` · failing for ${streak} runs in a row` : ''}
            </span>
          </p>
          {failure.advice ? <p className="mt-1 leading-relaxed text-text-muted">{failure.advice}</p> : null}
          {failure.kind !== 'other' ? (
            <details className="mt-2 text-text-faint">
              <summary className="cursor-pointer select-none">Technical details</summary>
              <code className="mt-1 block break-all font-mono text-xs">{s.lastError}</code>
            </details>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/** Tiny inline line chart (no library). */
function Sparkline({ values, ariaLabel }: { values: number[]; ariaLabel: string }) {
  const w = 120
  const h = 28
  if (values.length < 2)
    return (
      <div className="h-7 leading-7 text-text-faint" aria-label={ariaLabel}>
        —
      </div>
    )
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const pts = values.map(
    (v, i) => `${((i / (values.length - 1)) * (w - 4) + 2).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 6)).toFixed(1)}`,
  )
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={ariaLabel} className="block">
      <polyline points={pts.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-accent-text" />
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Schedule dialog
// ---------------------------------------------------------------------------

/** An API error inside the dialog: a known failure (e.g. the create preflight) gets a headline + what to do; anything else is verbatim. */
interface ScheduleDialogProps {
  /** Model page context: the model is fixed and shown as a heading. */
  model: Model | null
  /** What is being scheduled — see ScheduleTarget. */
  target: ScheduleTarget
  onClose: () => void
}

export function ScheduleDialog({ model, target, onClose }: ScheduleDialogProps) {
  const when = useScheduleWhen()
  const { zone, cron, cronCheck } = when
  const endpoint = target.kind === 'endpoint' ? target.endpoint : null
  // A listed provider: protocol, base URL and model id come from the site's directory and are not editable here —
  // that is what lets the model page show the run under the provider's name. Only the key is the visitor's.
  const directory = target.kind === 'directory' && model ? directoryEndpoint(target.ref, model) : null
  const collectEndpoint = target.kind === 'custom'
  // From the dashboard a saved endpoint arrives with no model page in context: the dialog asks which site model to schedule it for.
  const chooseModel = collectEndpoint || (target.kind === 'endpoint' && !model)
  const { models } = useCatalog()
  const [catalogModelId, setCatalogModelId] = useState(model?.id ?? (collectEndpoint ? (models[0]?.id ?? '') : ''))
  const [label, setLabel] = useState(endpoint?.label ?? (target.kind === 'directory' ? target.ref.name : ''))
  const [protocol, setProtocol] = useState<Protocol>(endpoint?.protocol ?? directory?.protocol ?? 'openai')
  const [baseUrl, setBaseUrl] = useState(endpoint?.baseUrl ?? directory?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(endpoint?.apiKey ?? '')
  // What this endpoint sends for the model page it was opened from (remembered / default), else its entered id.
  const endpointModelId = endpoint ? (model ? providerModelIdFor(endpoint, model) : endpoint.modelId) : null
  const [providerModelId, setProviderModelId] = useState(endpointModelId ?? directory?.modelId ?? '')
  const [reps, setReps] = useState<number>(3)
  // Listing a provider is about filling the public row, so public is the default there; everything else defaults to private.
  const [share, setShare] = useState(target.kind === 'directory')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<Schedule | null>(null)
  // First field is a <select> on this page and an <input> from a model page; focus whichever renders.
  const firstFieldRef = useRef<HTMLInputElement & HTMLSelectElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    firstFieldRef.current?.focus()
  }, [])

  const host = (() => {
    try {
      return new URL(baseUrl.trim()).host
    } catch {
      return ''
    }
  })()
  const canSubmit =
    !busy &&
    catalogModelId !== '' &&
    label.trim().length > 0 &&
    baseUrl.trim().length > 0 &&
    providerModelId.trim().length > 0 &&
    cronCheck.ok &&
    consent

  function pickModel(id: string) {
    setCatalogModelId(id)
    const picked = models.find((m) => m.id === id)
    if (collectEndpoint) setProviderModelId(picked?.providerModelId ?? '')
    // A saved endpoint: the id it sends for that model — remembered from an earlier run, else the model's default.
    else if (endpoint) setProviderModelId(picked ? providerModelIdFor(endpoint, picked) : endpoint.modelId)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    try {
      const { schedule } = await api.createSchedule({
        label: label.trim(),
        protocol,
        baseUrl: baseUrl.trim(),
        modelId: providerModelId.trim(),
        catalogModelId,
        apiKey: apiKey.trim(),
        reps,
        cron: cronCheck.ok ? cronCheck.expr.raw : cron,
        timezone: zone,
        share,
        consent: true,
      })
      setCreated(schedule)
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(false)
    }
  }

  // Portal to <body>: the sticky header's backdrop-filter would otherwise clamp a fixed overlay (see TokensDialog).
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-title"
        className="card shadow-pop max-h-[calc(100dvh-2rem)] w-full max-w-xl overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="schedule-title" className="text-lg font-semibold tracking-tight">
              Schedule recurring runs
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-text-muted">
              {model && target.kind === 'directory' ? (
                <>
                  Benchmark <span className="text-text">{model.name}</span> on <span className="text-text">{target.ref.name}</span>&apos;s
                  official endpoint from Cloudflare&apos;s edge, with your key, on your schedule.
                </>
              ) : model ? (
                <>
                  Benchmark <span className="text-text">{model.name}</span> from Cloudflare&apos;s edge, on your schedule.
                </>
              ) : (
                'Benchmark your endpoint from Cloudflare\u2019s edge, on your schedule.'
              )}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="btn-ghost btn-icon">
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        {created ? (
          <div className="mt-5 space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-success/40 bg-success/5 p-4 text-sm">
              <CheckIcon className="mt-0.5 h-5 w-5 shrink-0 text-success" />
              <div>
                <div className="font-medium text-text">Scheduled — {created.cronDescription}</div>
                <div className="mt-1 text-xs text-text-muted">
                  {created.enabled && created.nextRunAt ? (
                    <>
                      Next run {fmtInZone(created.nextRunAt, zone, { weekday: true, date: true })} ({shortZone(zone)}).
                    </>
                  ) : null}{' '}
                  Results{' '}
                  {created.share ? (
                    target.kind === 'directory' ? (
                      <>
                        will be published under <span className="text-text">{target.ref.name}</span> on the model page — that row shows the
                        latest public run
                      </>
                    ) : (
                      'will be published to the leaderboard'
                    )
                  ) : (
                    'stay private — only you can see them'
                  )}
                  .
                </div>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn-primary text-sm"
                onClick={() => {
                  onClose()
                  navigate(AUTOMATIONS_PATH)
                }}
              >
                View your automations
              </button>
              <button type="button" className="btn text-sm" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-5 space-y-6">
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-text">What</h3>
              {chooseModel ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Model on this site" htmlFor="schedule-model">
                    <select
                      id="schedule-model"
                      ref={firstFieldRef}
                      className="input-select"
                      value={catalogModelId}
                      onChange={(e) => pickModel(e.target.value)}
                    >
                      {chooseModel && !collectEndpoint ? (
                        <option value="" disabled>
                          Choose a model…
                        </option>
                      ) : null}
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Model id at the provider" htmlFor="schedule-provider-model">
                    <input
                      id="schedule-provider-model"
                      className="input font-mono"
                      value={providerModelId}
                      onChange={(e) => setProviderModelId(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </Field>
                </div>
              ) : null}
              {collectEndpoint ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Endpoint name" htmlFor="schedule-label">
                      <input
                        id="schedule-label"
                        ref={model ? (firstFieldRef as RefObject<HTMLInputElement>) : undefined}
                        className="input"
                        value={label}
                        onChange={(e) => setLabel(e.target.value)}
                        placeholder="e.g. My vLLM box, OpenRouter…"
                        autoComplete="off"
                        maxLength={64}
                        required
                      />
                    </Field>
                    <Field label="Protocol" htmlFor="schedule-protocol">
                      <select
                        id="schedule-protocol"
                        className="input-select"
                        value={protocol}
                        onChange={(e) => setProtocol(e.target.value as Protocol)}
                      >
                        {PROTOCOL_OPTIONS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Field label="Base URL" htmlFor="schedule-base-url">
                    <input
                      id="schedule-base-url"
                      className="input font-mono"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="https://api.example.com/v1"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </Field>
                  <Field label="API key" htmlFor="schedule-api-key">
                    <input
                      id="schedule-api-key"
                      className="input font-mono"
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="sk-… (leave empty for a key-less server)"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </Field>
                </>
              ) : endpoint ? (
                <dl className="grid gap-x-4 gap-y-2 rounded-lg border border-border bg-surface-2/60 p-3 text-xs sm:grid-cols-[auto_1fr]">
                  <dt className="text-text-faint">Endpoint</dt>
                  <dd className="break-all font-mono text-text">{endpoint.baseUrl}</dd>
                  <dt className="text-text-faint">Protocol / model</dt>
                  <dd className="font-mono text-text">
                    {endpoint.protocol}
                    {chooseModel ? '' : ` · ${endpointModelId}`}
                  </dd>
                  <dt className="text-text-faint">API key</dt>
                  <dd className="font-mono text-text">{maskKey(endpoint.apiKey)}</dd>
                </dl>
              ) : directory && target.kind === 'directory' ? (
                <>
                  <dl className="grid gap-x-4 gap-y-2 rounded-lg border border-border bg-surface-2/60 p-3 text-xs sm:grid-cols-[auto_1fr]">
                    <dt className="text-text-faint">Endpoint</dt>
                    <dd className="break-all font-mono text-text">{directory.baseUrl}</dd>
                    <dt className="text-text-faint">Protocol / model</dt>
                    <dd className="font-mono text-text">
                      {directory.protocol} · {directory.modelId}
                    </dd>
                  </dl>
                  <p className="text-xs leading-relaxed text-text-faint">
                    <ShieldIcon className="mr-1 inline h-3.5 w-3.5 text-accent-text" />
                    This is <span className="text-text">{target.ref.name}</span>&apos;s official endpoint as this site lists it — the URL
                    and model id are fixed here so the run shows up under that name on the model page. All you supply is a key for{' '}
                    <span className="font-mono text-text">{directory.host ?? directory.baseUrl}</span>.
                  </p>
                  <Field label={`API key for ${target.ref.name}`} htmlFor="schedule-api-key">
                    <input
                      id="schedule-api-key"
                      ref={firstFieldRef as RefObject<HTMLInputElement>}
                      className="input font-mono"
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="sk-…"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </Field>
                </>
              ) : null}
              {!collectEndpoint ? (
                <Field label="Name this schedule" htmlFor="schedule-label">
                  <input
                    id="schedule-label"
                    className="input sm:max-w-[20rem]"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g. Nightly Z.ai"
                    autoComplete="off"
                    maxLength={64}
                    required
                  />
                </Field>
              ) : null}
              <Field label="Repetitions per task" htmlFor="schedule-reps">
                <select
                  id="schedule-reps"
                  className="input-select sm:max-w-[15rem]"
                  value={reps}
                  onChange={(e) => setReps(Number(e.target.value))}
                >
                  {REPS_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n} (after 1 warm-up)
                    </option>
                  ))}
                </select>
              </Field>
            </section>

            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-text">When</h3>
              <ScheduleWhen when={when} idPrefix="schedule-" />
            </section>

            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-text">Share results?</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setShare(false)}
                  aria-pressed={!share}
                  className={cn(
                    'rounded-lg border p-3 text-left text-xs transition-colors',
                    !share ? 'border-focus bg-accent-soft' : 'border-border hover:bg-surface-3',
                  )}
                >
                  <div className="flex items-center gap-1.5 font-medium text-text">
                    <LockIcon className="h-3.5 w-3.5" /> Private
                  </div>
                  <div className="mt-1 text-text-muted">
                    Saved for you only. You see them on the model page with a “Private” badge; nobody else does.
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setShare(true)}
                  aria-pressed={share}
                  className={cn(
                    'rounded-lg border p-3 text-left text-xs transition-colors',
                    share ? 'border-focus bg-accent-soft' : 'border-border hover:bg-surface-3',
                  )}
                >
                  <div className="flex items-center gap-1.5 font-medium text-text">
                    <RepeatIcon className="h-3.5 w-3.5" /> Public
                  </div>
                  <div className="mt-1 text-text-muted">
                    Published to the leaderboard under your anonymous tag, like a manual publish. Each run replaces the previous one.
                  </div>
                </button>
              </div>
            </section>

            <ScheduleConsent id="schedule-consent" host={host} checked={consent} onChange={setConsent} />

            {error ? <ScheduleErrorNote text={error} host={hostOf(baseUrl)} /> : null}

            <div className="flex items-center justify-end gap-2">
              <span className="mr-auto inline-flex items-center gap-1 text-xs text-text-faint">
                <ClockIcon className="h-3.5 w-3.5" /> {cronCheck.ok ? describeCron(cron) : 'Invalid schedule'}
              </span>
              <button type="button" className="btn text-sm" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn-primary text-sm" disabled={!canSubmit}>
                {busy ? 'Creating…' : 'Create schedule'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  )
}

function Field({ label, htmlFor, className, children }: { label: string; htmlFor: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="label">
        {label}
      </label>
      {children}
    </div>
  )
}
