import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useLocalStorageState } from './hooks/useLocalStorageState'
import { useUsageSync } from './hooks/useLocalUsage'
import { useRoute } from './hooks/useRoute'
import type { BenchmarkResult, Endpoint } from './types'
import { AuthProvider } from './components/AuthProvider'
import { CatalogProvider } from './components/CatalogProvider'
import { Footer } from './components/Footer'
import { IndexPage } from './components/IndexPage'
import { ModelPage } from './components/ModelPage'
import { Nav } from './components/Nav'
import { Link } from './components/Link'
import { useAuth } from './hooks/useAuth'
import { useCatalog } from './hooks/useCatalog'
import { BenchDialogContext, type BenchDialogApi, type BenchTarget } from './hooks/useBenchDialog'
import { ArrowLeftIcon, PlayIcon } from './components/icons'
import { consumePendingAuthAction, savePendingAuthAction } from './lib/auth'
import { uid } from './lib/benchmark'
import { withModelId } from './lib/endpoints'
import { slugToHfId } from './lib/hf'
import { AUTOMATIONS_PATH, modelPath, navigate } from './lib/routing'

/** Automations page + schedule dialog share one lazy chunk (the cron helpers stay off the first-load bundle). */
const AutomationsPage = lazy(() =>
  import('./components/AutomationsPage').then((m) => ({
    default: m.AutomationsPage,
  })),
)
/** The per-user dashboard (results across endpoints + token ledger) is only ever opened from the account menu. */
const DashboardPage = lazy(() =>
  import('./components/DashboardPage').then((m) => ({
    default: m.DashboardPage,
  })),
)
/** The methodology article is a destination page most visitors never open — keep its prose off the first-load bundle too. */
const MethodologyPage = lazy(() =>
  import('./components/MethodologyPage').then((m) => ({
    default: m.MethodologyPage,
  })),
)
/** "Bench a model" (model picker + endpoint dropdown/form) is only ever opened on purpose. */
const BenchDialog = lazy(() =>
  import('./components/BenchDialog').then((m) => ({
    default: m.BenchDialog,
  })),
)

export default function App() {
  return (
    <AuthProvider>
      <CatalogProvider>
        <Shell />
      </CatalogProvider>
    </AuthProvider>
  )
}

function Shell() {
  const route = useRoute()
  const catalog = useCatalog()
  const { user, openSignIn } = useAuth()
  const [endpoints, setEndpoints] = useLocalStorageState<Endpoint[]>('brc.endpoints.v1', [])
  const [results, setResults] = useLocalStorageState<BenchmarkResult[]>('brc.results.v1', [])
  // Runs made while signed out or offline are reported to the token ledger once there is a session.
  useUsageSync()

  const model = route.kind === 'model' ? catalog.get(route.modelId) : undefined
  // Until GET /api/models settles, an unknown id may simply be one visitors added from Hugging Face.
  const resolving = route.kind === 'model' && !model && catalog.status === 'loading'

  // "Bench a model" — from the account menu, the index page, a not-found page or a model page's button — is signed-in
  // only: asked for signed out, save the intent across the Ada AI OAuth redirect and open the sign-in modal.
  const [bench, setBench] = useState<BenchTarget | null>(null)
  const requestBench = useCallback(
    (target: BenchTarget = {}) => {
      if (!user) {
        savePendingAuthAction({ kind: 'bench', target })
        openSignIn({ intent: 'Sign in to bench a model' })
        return
      }
      setBench(target)
    },
    [user, openSignIn],
  )
  useEffect(() => {
    if (!user) return
    const pending = consumePendingAuthAction('bench')
    if (!pending) return
    setBench(pending.target)
  }, [user])

  // The dialog hands back a validated draft; the run it asked for starts on the model page it lands on.
  const [pendingRun, setPendingRun] = useState<{
    endpoint: Endpoint
    reps: number
  } | null>(null)
  const handleEndpointSaved = useCallback(
    (savedModel: { id: string }, draft: Omit<Endpoint, 'id' | 'createdAt'>, reps: number, run: boolean, reuse: Endpoint | null, scheduled: boolean) => {
      // A reused endpoint is only taught the id it serves for this model; a new one is stored, remembering it likewise.
      const endpoint = reuse
        ? withModelId(reuse, savedModel.id, draft.modelId)
        : withModelId({ id: uid(), createdAt: Date.now(), ...draft }, savedModel.id, draft.modelId)
      setEndpoints((prev) => (reuse ? prev.map((e) => (e.id === reuse.id ? endpoint : e)) : [...prev, endpoint]))
      setBench(null)
      // A schedule on its own is confirmed on Your automations (the new entry and its next run); a run now needs the model page.
      navigate(run ? `${modelPath(savedModel.id)}#benchmark-run` : scheduled ? AUTOMATIONS_PATH : modelPath(savedModel.id))
      if (run) setPendingRun({ endpoint, reps })
    },
    [setEndpoints],
  )
  const benchDialog = useMemo<BenchDialogApi>(() => ({ open: requestBench }), [requestBench])

  // The model page's button: the same form, with this model prefilled.
  const openBenchForModel = useCallback(() => requestBench({ modelId: model?.id }), [requestBench, model?.id])

  useEffect(() => {
    document.title = model
      ? `${model.name} — Providers · bench.research.computer`
      : route.kind === 'automations'
        ? 'Your automations · bench.research.computer'
        : route.kind === 'dashboard'
          ? 'Your dashboard · bench.research.computer'
          : route.kind === 'methodology'
            ? 'Methodology · bench.research.computer'
            : route.kind === 'model'
              ? 'Model not found · bench.research.computer'
              : 'bench.research.computer — LLM provider benchmarks'
  }, [model, route.kind])

  return (
    <>
      <BenchDialogContext.Provider value={benchDialog}>
        <div className="flex min-h-screen flex-col">
          <Nav />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-16">
            {route.kind === 'index' && <IndexPage results={results} endpoints={endpoints} onBench={() => requestBench()} />}
            {route.kind === 'methodology' && (
              <Suspense
                fallback={
                  <div className="flex justify-center pt-24" aria-label="Loading methodology">
                    <span className="h-8 w-40 animate-pulse rounded-md bg-surface-2" />
                  </div>
                }
              >
                <MethodologyPage />
              </Suspense>
            )}
            {route.kind === 'model' && model && (
              <ModelPage
                key={model.id}
                model={model}
                endpoints={endpoints}
                setEndpoints={setEndpoints}
                results={results}
                setResults={setResults}
                autorun={pendingRun}
                onAutorunDone={() => setPendingRun(null)}
                onAddEndpoint={openBenchForModel}
              />
            )}
            {route.kind === 'model' && !model && resolving && <ResolvingModel />}
            {route.kind === 'model' && !model && !resolving && <NotFound modelId={route.modelId} onBench={(hfId) => requestBench({ hfId: hfId ?? undefined })} />}
            {route.kind === 'automations' && (
              <Suspense
                fallback={
                  <div className="flex justify-center py-24" aria-label="Loading automations">
                    <span className="h-8 w-40 animate-pulse rounded-md bg-surface-2" />
                  </div>
                }
              >
                <AutomationsPage />
              </Suspense>
            )}
            {route.kind === 'dashboard' && (
              <Suspense
                fallback={
                  <div className="flex justify-center py-24" aria-label="Loading dashboard">
                    <span className="h-8 w-40 animate-pulse rounded-md bg-surface-2" />
                  </div>
                }
              >
                <DashboardPage results={results} endpoints={endpoints} setEndpoints={setEndpoints} setResults={setResults} />
              </Suspense>
            )}
          </main>
          <Footer />
        </div>
      </BenchDialogContext.Provider>
      {bench ? (
        <Suspense fallback={null}>
          <BenchDialog
            initialModelId={bench.modelId}
            initialHfId={bench.hfId}
            endpoints={endpoints}
            onClose={() => setBench(null)}
            onSaved={handleEndpointSaved}
          />
        </Suspense>
      ) : null}
    </>
  )
}

function ResolvingModel() {
  return (
    <div className="flex flex-col items-center gap-3 py-24 text-center" aria-label="Loading model">
      <span className="h-8 w-64 animate-pulse rounded-md bg-surface-2" />
      <span className="h-4 w-96 max-w-full animate-pulse rounded-md bg-surface-2" />
    </div>
  )
}

function NotFound({ modelId, onBench }: { modelId: string; onBench: (hfId?: string) => void }) {
  // A slug shaped like `org--name` is a Hugging Face id with the site's separator — offer to bench exactly that.
  const hfId = slugToHfId(modelId)
  return (
    <div className="flex flex-col items-center gap-3 py-24 text-center">
      <h1 className="display text-2xl font-semibold">No model named “{modelId}”</h1>
      <p className="max-w-md text-sm text-text-muted">
        It is not on the site yet. Bench{' '}
        {hfId ? (
          <>
            its Hugging Face repository, <code className="font-mono text-text">{hfId}</code>,
          </>
        ) : (
          'any public Hugging Face repository,'
        )}{' '}
        to give it a page.
      </p>
      <div className="mt-2 flex flex-wrap justify-center gap-3">
        <button type="button" className="btn-primary" onClick={() => onBench(hfId ?? undefined)}>
          <PlayIcon className="h-4 w-4" /> {hfId ? `Bench ${hfId}` : 'Bench a model'}
        </button>
        <Link to="/" className="btn">
          <ArrowLeftIcon className="h-3.5 w-3.5" /> All models
        </Link>
      </div>
    </div>
  )
}
