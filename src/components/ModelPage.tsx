import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { REFERENCE_PROVIDERS } from '../data/catalog'
import { useAuth } from '../hooks/useAuth'
import { useBenchmark } from '../hooks/useBenchmark'
import { useCommunityResults } from '../hooks/useCommunityResults'
import { useLocalStorageState } from '../hooks/useLocalStorageState'
import { api, describeApiError, toPublishPayload } from '../lib/api'
import { consumePendingAuthAction, savePendingAuthAction } from '../lib/auth'
import { directoryRows } from '../lib/directory'
import { endpointFor, withModelId } from '../lib/endpoints'
import { recordUsage, syncUsage } from '../lib/usage'
import type { BenchmarkResult, Endpoint, Model, ReferenceProvider, Schedule, ScheduleTarget, TableRow } from '../types'
import { BenchmarkProgress, type PublishControls } from './BenchmarkProgress'
import { MetricNotes } from './MetricNotes'
import { ModelHeader } from './ModelHeader'
import { ProviderTable } from './ProviderTable'

/** Same lazy chunk as the Automations page (cron helpers stay off the first-load bundle). */
const ScheduleDialog = lazy(() => import('./AutomationsPage').then((m) => ({ default: m.ScheduleDialog })))

interface Props {
  model: Model
  endpoints: Endpoint[]
  setEndpoints: Dispatch<SetStateAction<Endpoint[]>>
  results: BenchmarkResult[]
  setResults: Dispatch<SetStateAction<BenchmarkResult[]>>
  /** A run to start as soon as the page shows it — what "Bench a model → Save & run" asks for. */
  autorun: { endpoint: Endpoint; reps: number } | null
  onAutorunDone: () => void
  /** Opens "Bench a model" for this model — the sign-in modal first when signed out. */
  onAddEndpoint: () => void
}

const AUTOPUBLISH_KEY = 'brc.autopublish.v1'
const EMPTY_SCHEDULES: Schedule[] = []

export function ModelPage({ model, endpoints, setEndpoints, results, setResults, autorun, onAutorunDone, onAddEndpoint }: Props) {
  const bench = useBenchmark()
  const { user, openSignIn } = useAuth()
  const community = useCommunityResults(model.id, user?.id ?? null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [publishError, setPublishError] = useState<string | null>(null)
  // What the "Schedule recurring runs" dialog is open for (a saved endpoint or a directory provider); requested while
  // signed out → saved in sessionStorage across the Ada AI OAuth redirect and opened after sign-in.
  const [scheduleTarget, setScheduleTarget] = useState<ScheduleTarget | null>(null)
  const [autoPublish, setAutoPublish] = useLocalStorageState<boolean>(AUTOPUBLISH_KEY, false)

  // The viewer's schedules, so a directory row can say "your schedule · next …" before its first public run exists.
  // Keyed by user id (as AutomationsPage does) so a previous session's list is never shown to the next one.
  const [schedulesState, setSchedulesState] = useState<{
    userId: string
    schedules: Schedule[]
  } | null>(null)
  const [schedulesNonce, setSchedulesNonce] = useState(0)
  const mySchedules = user && schedulesState?.userId === user.id ? schedulesState.schedules : EMPTY_SCHEDULES
  useEffect(() => {
    if (!user) return
    let alive = true
    api
      .schedules()
      .then(({ schedules }) => {
        if (alive) setSchedulesState({ userId: user.id, schedules })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [user, schedulesNonce])

  const publishedIds = useMemo(() => new Set(results.flatMap((r) => (r.remoteId ? [r.remoteId] : []))), [results])
  // `#community-<id>` from the Automations page's "latest result" links.
  const anchorResultId = useMemo(
    () => (window.location.hash.startsWith('#community-') ? window.location.hash.slice('#community-'.length) : null),
    [],
  )

  const rows = useMemo<TableRow[]>(() => {
    // Directory rows absorb the public scheduled rows that measured their official endpoint (shown in their details).
    const directory = directoryRows(
      model,
      REFERENCE_PROVIDERS.filter((r) => r.modelId === model.id),
      community.results,
      mySchedules,
    )
    const byId = new Map(endpoints.map((e) => [e.id, e] as const))
    const measured: TableRow[] = []
    for (const result of results) {
      if (result.modelId !== model.id) continue
      const endpoint = byId.get(result.endpointId)
      if (endpoint) measured.push({ kind: 'measured', endpoint, result })
    }
    // Published copies of local results are represented by the local row (with its badge), not duplicated.
    const published: TableRow[] = community.results
      .filter((r) => !publishedIds.has(r.id) && !directory.claimed.has(r.id))
      .map((result) => ({ kind: 'community', result }))
    return [...directory.rows, ...measured, ...published]
  }, [model, endpoints, results, community.results, publishedIds, mySchedules])

  const doPublish = useCallback(
    async (result: BenchmarkResult, endpoint: Endpoint) => {
      setBusyKey(`publish:${result.id}`)
      setPublishError(null)
      try {
        const { result: created, replaced } = await community.publish(toPublishPayload(result, endpoint))
        // Mark this result published; any local result pointing at a replaced record is now unpublished.
        setResults((prev) =>
          prev.map((r) =>
            r.id === result.id
              ? { ...r, remoteId: created.id }
              : r.remoteId && replaced.includes(r.remoteId)
                ? { ...r, remoteId: undefined }
                : r,
          ),
        )
      } catch (err) {
        setPublishError(describeApiError(err))
      } finally {
        setBusyKey(null)
      }
    },
    [community, setResults],
  )

  /** Publish, opening the sign-in modal first when necessary; the pending action resumes after OAuth redirect. */
  const handlePublish = useCallback(
    (result: BenchmarkResult, endpoint: Endpoint) => {
      if (!user) {
        savePendingAuthAction({ kind: 'publish', modelId: model.id, resultId: result.id, endpointId: endpoint.id })
        openSignIn({ intent: 'Sign in to publish your result' })
        return
      }
      void doPublish(result, endpoint)
    },
    [user, model.id, openSignIn, doPublish],
  )

  useEffect(() => {
    if (!user) return
    const pending = consumePendingAuthAction('publish', model.id)
    if (!pending) return
    const result = results.find((r) => r.id === pending.resultId && r.modelId === model.id)
    const endpoint = endpoints.find((e) => e.id === pending.endpointId)
    if (result && endpoint) void doPublish(result, endpoint)
  }, [user, model.id, results, endpoints, doPublish])

  useEffect(() => {
    if (!user) return
    const pending = consumePendingAuthAction('schedule', model.id)
    if (!pending) return
    if (pending.target.kind === 'endpoint') {
      const endpointId = pending.target.endpointId
      const endpoint = endpoints.find((e) => e.id === endpointId)
      if (endpoint) setScheduleTarget({ kind: 'endpoint', endpoint })
    } else if (pending.target.kind === 'directory') {
      const refId = pending.target.refId
      const ref = REFERENCE_PROVIDERS.find((r) => r.id === refId)
      if (ref) setScheduleTarget({ kind: 'directory', ref })
    } else {
      setScheduleTarget({ kind: 'custom' })
    }
  }, [user, model.id, endpoints])

  const handleSchedule = useCallback(
    (target: ScheduleTarget) => {
      if (!user) {
        savePendingAuthAction({
          kind: 'schedule',
          modelId: model.id,
          target:
            target.kind === 'endpoint'
              ? { kind: 'endpoint', endpointId: target.endpoint.id }
              : target.kind === 'directory'
                ? { kind: 'directory', refId: target.ref.id }
                : { kind: 'custom' },
        })
        openSignIn({ intent: 'Sign in to schedule recurring runs' })
        return
      }
      setScheduleTarget(target)
    },
    [user, model.id, openSignIn],
  )

  const handleScheduleEndpoint = useCallback((endpoint: Endpoint) => handleSchedule({ kind: 'endpoint', endpoint }), [handleSchedule])
  const handleScheduleDirectory = useCallback((ref: ReferenceProvider) => handleSchedule({ kind: 'directory', ref }), [handleSchedule])

  const handleUnpublish = useCallback(
    async (result: BenchmarkResult) => {
      if (!result.remoteId) return
      setBusyKey(`unpublish:${result.remoteId}`)
      setPublishError(null)
      try {
        await community.remove(result.remoteId)
        setResults((prev) => prev.map((r) => (r.id === result.id ? { ...r, remoteId: undefined } : r)))
      } catch (err) {
        setPublishError(describeApiError(err))
      } finally {
        setBusyKey(null)
      }
    },
    [community, setResults],
  )

  const handleDeleteCommunity = useCallback(
    async (id: string) => {
      setBusyKey(`delete:${id}`)
      setPublishError(null)
      try {
        await community.remove(id)
      } catch (err) {
        setPublishError(describeApiError(err))
      } finally {
        setBusyKey(null)
      }
    },
    [community],
  )

  const execute = async (endpoint: Endpoint, reps: number) => {
    // The endpoint as run for this model: its connection, with the model id this run sends.
    const result = await bench.run(endpointFor(endpoint, model), model.id, reps)
    if (!result) return
    setResults((prev) => [...prev.filter((r) => !(r.endpointId === endpoint.id && r.modelId === model.id)), result])
    // The token ledger (the dashboard): recorded here, reported to the account when signed in.
    recordUsage(result, endpoint)
    if (user) void syncUsage()
    if (autoPublish && user) void doPublish(result, endpoint)
  }

  // Latest `execute` for the effect below, which must fire only when `autorun` changes (not on every render).
  const executeRef = useRef(execute)
  // Declared before the autorun effect, so in the same commit it has already captured the latest `execute`.
  useEffect(() => {
    executeRef.current = execute
  })
  useEffect(() => {
    if (!autorun) return
    onAutorunDone()
    void executeRef.current(autorun.endpoint, autorun.reps)
  }, [autorun, onAutorunDone])

  // "Save & run" lands on #benchmark-run, but the card only exists once the run has started: scroll there when it does.
  const scrolledToRun = useRef(false)
  useEffect(() => {
    if (bench.status !== 'running' || scrolledToRun.current || window.location.hash !== '#benchmark-run') return
    scrolledToRun.current = true
    document.getElementById('benchmark-run')?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start',
    })
  }, [bench.status])

  const handleRerun = (endpoint: Endpoint) => {
    const previous = results.find((r) => r.endpointId === endpoint.id && r.modelId === model.id)
    const asRun = endpointFor(endpoint, model)
    setEndpoints((prev) => prev.map((e) => (e.id === endpoint.id ? withModelId(e, model.id, asRun.modelId) : e)))
    void execute(asRun, previous?.reps ?? 3)
  }

  const handleDelete = (endpoint: Endpoint) => {
    if (bench.status === 'running' && bench.endpointId === endpoint.id) bench.cancel()
    setEndpoints((prev) => prev.filter((e) => e.id !== endpoint.id))
    // Removing a local result also removes its published copy (best effort), so nothing lingers unattributed.
    for (const r of results) {
      if (r.endpointId === endpoint.id && r.remoteId) void community.remove(r.remoteId).catch(() => undefined)
    }
    setResults((prev) => prev.filter((r) => r.endpointId !== endpoint.id))
  }

  const runningEndpointId = bench.status === 'running' ? bench.endpointId : null

  // The most recent recorded result of the run that just finished — what the success card publishes.
  const lastResult =
    bench.status === 'success' && bench.endpointId
      ? (results.filter((r) => r.endpointId === bench.endpointId && r.modelId === model.id).at(-1) ?? null)
      : null
  const lastEndpoint = lastResult ? (endpoints.find((e) => e.id === lastResult.endpointId) ?? null) : null

  const publishControls: PublishControls | null =
    lastResult && lastEndpoint
      ? {
          signedIn: Boolean(user),
          busy: busyKey === `publish:${lastResult.id}`,
          published: Boolean(lastResult.remoteId),
          error: publishError,
          autoPublish,
          onAutoPublishChange: setAutoPublish,
          onPublish: () => handlePublish(lastResult, lastEndpoint),
          onUnpublish: () => void handleUnpublish(lastResult),
        }
      : null

  return (
    <div className="space-y-12 pt-6">
      <ModelHeader model={model} rows={rows} onAddEndpoint={onAddEndpoint} />
      <ProviderTable
        model={model}
        rows={rows}
        runningEndpointId={runningEndpointId}
        onRerun={handleRerun}
        onDelete={handleDelete}
        onAddEndpoint={onAddEndpoint}
        onScheduleEndpoint={handleScheduleEndpoint}
        onPublish={handlePublish}
        onUnpublish={(result) => void handleUnpublish(result)}
        onDeleteCommunity={(id) => void handleDeleteCommunity(id)}
        busyKey={busyKey}
        signedIn={Boolean(user)}
        communityStatus={community.status}
        communityError={community.error}
        onReloadCommunity={() => void community.reload()}
        onScheduleDirectory={handleScheduleDirectory}
        anchorResultId={anchorResultId}
      />
      {/* The run's card — the model's output streaming while it measures, then the result and its publish controls.
          The form that starts a run is the "Bench a model" dialog (account menu, index, or this page's header button). */}
      {bench.status !== 'idle' ? (
        <section id="benchmark-run" className="scroll-mt-20" aria-label="Benchmark run">
          <BenchmarkProgress state={bench} publish={publishControls} />
        </section>
      ) : null}
      <MetricNotes />
      {scheduleTarget ? (
        <Suspense fallback={null}>
          <ScheduleDialog
            key={
              scheduleTarget.kind === 'endpoint'
                ? scheduleTarget.endpoint.id
                : scheduleTarget.kind === 'directory'
                  ? scheduleTarget.ref.id
                  : 'custom'
            }
            model={model}
            target={scheduleTarget}
            onClose={() => {
              setScheduleTarget(null)
              // The dialog may have created a schedule → refresh the directory rows' "your schedule" lines.
              setSchedulesNonce((n) => n + 1)
            }}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
