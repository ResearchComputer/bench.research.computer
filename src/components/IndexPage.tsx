import { useEffect, useMemo, useState } from 'react'
import { REFERENCE_PROVIDERS } from '../data/catalog'
import { useCatalog } from '../hooks/useCatalog'
import { api, type ModelSummary } from '../lib/api'
import { fmtCtx, fmtTps } from '../lib/format'
import { METHODOLOGY_PATH, modelPath } from '../lib/routing'
import type { BenchmarkResult, Endpoint, Model } from '../types'
import { Badge } from './Badge'
import { ArrowRightIcon, PlayIcon, ZapIcon } from './icons'
import { Link } from './Link'
import { RankingsSection } from './RankingsSection'

/**
 * The index: a short pitch, the three things a visitor should believe before pasting an API key into a website,
 * the model cards, and a pointer to the methodology article. Everything else lives on its own page.
 *
 * The cards are the whole catalog (useCatalog): in production every model is one a visitor added from Hugging Face;
 * "Bench a model" adds another, signed in — a Hugging Face repository gets its page when you save an endpoint for it.
 * Between the two, the rankings (RankingsSection): every published run by model and provider.
 */
export function IndexPage({
  results,
  endpoints,
  onBench,
}: {
  results: BenchmarkResult[]
  endpoints: Endpoint[]
  onBench: () => void
}) {
  const summary = useSummary()
  const { models, status, refresh } = useCatalog()
  const [filter, setFilter] = useState('')
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return models
    return models.filter((m) => [m.id, m.name, m.creator, m.hfId ?? '', ...m.tags].some((f) => f.toLowerCase().includes(q)))
  }, [models, filter])

  return (
    <>
      <section className="mb-14 pt-8 sm:pt-12">
        <h1 className="display max-w-3xl text-4xl font-semibold leading-[1.08] sm:text-5xl">
          LLM provider benchmarks, <span className="text-accent-text">measured from your own browser</span>.
        </h1>
        <p className="mt-5 max-w-2xl text-base leading-relaxed text-text-muted">
          Compare time to first token, output speed and latency across the providers serving each model — then sign in, plug in any endpoint
          and API key, and benchmark it on <em className="not-italic text-text">your</em> network.
        </p>
        <div className="mt-7 flex flex-wrap gap-3">
          {status === 'ready' && models.length === 0 ? (
            // A fresh site: nothing to browse yet, so the way forward is the one form.
            <button type="button" className="btn-primary" onClick={() => onBench()}>
              <PlayIcon className="h-4 w-4" /> Bench a model
            </button>
          ) : (
            <Link to={models[0] ? modelPath(models[0].id) : '#models'} className="btn-primary">
              Browse providers <ArrowRightIcon className="h-4 w-4" />
            </Link>
          )}
          <Link to={METHODOLOGY_PATH} className="btn">
            How it&apos;s measured
          </Link>
        </div>

        {/* The three promises the rest of the site has to keep (and the tests check the wording of). */}
        <dl className="mt-12 grid gap-x-8 gap-y-6 border-t border-border pt-8 sm:grid-cols-3">
          <Assurance title="Keys never leave your browser — unless you schedule">
            Sent only to the endpoint you type in, kept in localStorage, masked on screen. This site holds no provider keys of its own. The
            one exception is opt-in: a schedule stores your key AES-256-GCM-encrypted, opens it only inside its own runs, and erases it
            when you delete the schedule.
          </Assurance>
          <Assurance title="Fixed, published tasks">
            The same two prompts for everyone, medians over repetitions — so two runs of the same provider are comparable even on different
            networks.
          </Assurance>
          <Assurance title="Nothing public unless you publish">
            Results stay in your browser until you publish them to the public table; scheduled runs are yours alone unless you share them.
            Signed in, your account also keeps a private ledger of your runs (hostname, model id, token counts — never prompts or
            completions).
          </Assurance>
        </dl>
      </section>

      <RankingsSection mine={results} endpoints={endpoints} />

      <section aria-label="Models" className="mb-14">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Models</h2>
            <p className="mt-0.5 text-xs text-text-muted">
              Each model has a dedicated provider comparison page.
              {status === 'error' ? <span className="text-danger"> Models added from Hugging Face could not be loaded.</span> : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {models.length > 6 ? (
              <label className="sr-only" htmlFor="model-filter">
                Filter models
              </label>
            ) : null}
            {models.length > 6 ? (
              <input
                id="model-filter"
                className="input w-44 py-1.5 text-xs"
                placeholder="Filter models"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            ) : null}
            <button type="button" className="btn btn-sm" onClick={() => onBench()}>
              <PlayIcon className="h-3.5 w-3.5" />
              Bench a model
            </button>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((m) => (
            <ModelCard key={m.id} model={m} results={results} summary={summary.get(m.id) ?? null} />
          ))}
        </div>
        {shown.length > 0 ? null : status === 'loading' ? (
          <p className="text-sm text-text-faint" aria-live="polite">
            Loading models…
          </p>
        ) : status === 'error' ? (
          <p className="text-sm text-text-muted">
            The models could not be loaded.{' '}
            <button type="button" className="btn-ghost btn-sm" onClick={() => void refresh()}>
              Try again
            </button>
          </p>
        ) : filter ? (
          <p className="text-sm text-text-faint">No model matches “{filter}”.</p>
        ) : (
          <p className="text-sm text-text-muted">No models yet — bench one, and its page appears here.</p>
        )}
      </section>

      <section className="mb-14">
        <Link
          to={METHODOLOGY_PATH}
          className="card group flex flex-col gap-4 p-5 transition-colors hover:border-border-strong hover:bg-surface-2 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="max-w-2xl">
            <h2 className="text-base font-semibold tracking-tight">What exactly is measured?</h2>
            <p className="mt-1 text-[13px] leading-relaxed text-text-muted">
              The prompts, the run sequence, how the medians are computed, where scheduled runs execute and what published rows can be
              trusted for — in one article.
            </p>
          </div>
          <span className="btn btn-sm shrink-0 self-start sm:self-auto group-hover:border-border-hover">
            Read the methodology
            <ArrowRightIcon className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </span>
        </Link>
      </section>
    </>
  )
}

function ModelCard({ model, results, summary }: { model: Model; results: BenchmarkResult[]; summary: ModelSummary | null }) {
  const refs = REFERENCE_PROVIDERS.filter((r) => r.modelId === model.id)
  const measured = results.filter((r) => r.modelId === model.id)
  const fromHf = model.origin === 'huggingface'
  const published = summary?.count ?? 0
  const speeds = [...measured.map((r) => r.tokensPerSec), ...(summary?.bestTokensPerSecond != null ? [summary.bestTokensPerSecond] : [])]
  const best = speeds.length ? Math.max(...speeds) : null

  return (
    <Link to={modelPath(model.id)} className="card group flex flex-col p-5 transition-colors hover:border-border-strong hover:bg-surface-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-text-muted">{model.creator}</div>
          <div className="mt-0.5 text-lg font-semibold tracking-tight text-text group-hover:text-accent-text">{model.name}</div>
        </div>
        <Badge tone="outline">{model.contextWindow ? `${fmtCtx(model.contextWindow)} ctx` : 'ctx unknown'}</Badge>
      </div>
      <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-text-muted">{model.description}</p>
      <p className="mb-4 mt-3 text-xs leading-relaxed text-text-faint">
        <span className="font-medium text-text-muted">Served by</span>{' '}
        {refs.length
          ? refs.map((r) => r.name).join(' · ')
          : fromHf
            ? 'any provider you point at it — HF Inference, Together, vLLM…'
            : 'no listed providers yet'}
      </p>
      <div className="mt-auto flex items-center justify-between gap-3 border-t border-border pt-3 text-xs">
        <span className="text-text-muted">
          <span className="tnum font-medium text-text">{refs.length}</span> listed
          {measured.length ? <span className="text-text-faint"> · {measured.length} yours</span> : null}
          {published ? <span className="text-text-faint"> · {published} published</span> : null}
        </span>
        <span className="tnum text-text-muted">
          <ZapIcon className="mr-1 inline h-3 w-3 text-accent-text" />
          {best != null ? fmtTps(best) : 'not yet measured'}
        </span>
      </div>
    </Link>
  )
}

function Assurance({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      {/* The first title runs to two lines; reserving that line keeps the three descriptions on one baseline. */}
      <dt className="text-sm font-medium text-text sm:min-h-10">{title}</dt>
      <dd className="mt-1.5 text-[13px] leading-relaxed text-text-muted">{children}</dd>
    </div>
  )
}

/** Published-result counts per model from the Worker. Best-effort: silent if the API is unreachable. */
function useSummary(): Map<string, ModelSummary> {
  const [summary, setSummary] = useState<Map<string, ModelSummary>>(() => new Map())
  useEffect(() => {
    let cancelled = false
    api
      .summary()
      .then(({ models }) => {
        if (!cancelled) setSummary(new Map(Object.entries(models)))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])
  return summary
}
