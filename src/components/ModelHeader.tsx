import type { Model, TableRow } from '../types'
import { cn, fmtCtx, fmtMs, fmtTps } from '../lib/format'
import { Badge } from './Badge'
import { ExternalIcon, PlayIcon } from './icons'

interface Props {
  model: Model
  rows: TableRow[]
  onAddEndpoint: () => void
}

interface Extremes {
  fastest: { name: string; ttft: number } | null
  quickest: { name: string; speed: number } | null
  measured: number
  community: number
}

function extremes(rows: TableRow[]): Extremes {
  let fastest: Extremes['fastest'] = null
  let quickest: Extremes['quickest'] = null
  let measured = 0
  let community = 0
  for (const row of rows) {
    if (row.kind === 'community') {
      community++
      if (!fastest || row.result.ttftMs < fastest.ttft) fastest = { name: row.result.providerLabel, ttft: row.result.ttftMs }
      if (!quickest || row.result.tokensPerSec > quickest.speed) quickest = { name: row.result.providerLabel, speed: row.result.tokensPerSec }
      continue
    }
    // A listed provider only counts once a scheduled run has measured it.
    const latest = row.kind === 'reference' ? row.measurements[0] ?? null : row.result
    if (!latest) continue
    const name = row.kind === 'reference' ? row.ref.name : row.endpoint.label
    if (row.kind === 'measured') measured++
    if (!fastest || latest.ttftMs < fastest.ttft) fastest = { name, ttft: latest.ttftMs }
    if (!quickest || latest.tokensPerSec > quickest.speed) quickest = { name, speed: latest.tokensPerSec }
  }
  return { fastest, quickest, measured, community }
}

/**
 * Title block, the page's one primary action, and every figure the page can state about the model in a single
 * hairline strip: two facts from the catalog, the row count, and the two best measurements (— while nothing is measured).
 */
export function ModelHeader({ model, rows, onAddEndpoint }: Props) {
  const ext = extremes(rows)
  const listed = rows.filter((r) => r.kind === 'reference').length
  const breakdown = [`${listed} listed`, ext.measured ? `${ext.measured} yours` : null, ext.community ? `${ext.community} published` : null].filter(Boolean).join(' · ')

  return (
    <section className="mb-10">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 max-w-2xl">
          <div className="mb-2 flex items-center gap-2 text-sm text-text-muted">
            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-surface-3 text-xs font-semibold text-text">{model.creator.slice(0, 1)}</span>
            {model.origin === 'huggingface' && model.hfId ? (
              <a
                href={`https://huggingface.co/${model.hfId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 transition-colors hover:text-text hover:underline"
              >
                {model.creator}
                <ExternalIcon className="h-3 w-3" />
                <span className="sr-only"> on huggingface.co</span>
              </a>
            ) : (
              model.creator
            )}
            <span className="text-text-faint">·</span>
            <span className="text-text-faint">{model.origin === 'huggingface' ? (model.tags[0] ?? 'Hugging Face') : 'Text generation'}</span>
          </div>
          <h1 className="display text-3xl font-semibold sm:text-4xl">{model.name}</h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-text-muted">{model.description}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {model.tags.map((tag) => (
              <Badge key={tag} tone="outline">
                {tag}
              </Badge>
            ))}
          </div>
        </div>

        <button type="button" onClick={onAddEndpoint} className="btn-primary shrink-0 self-start">
          <PlayIcon className="h-4 w-4" /> Benchmark your endpoint
        </button>
      </div>

      {/* Two columns on phones, three from sm, five from lg — the last cell stretches so no empty cell shows the grid's border colour. */}
      <dl className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Context window" value={fmtCtx(model.contextWindow)} sub={model.contextWindow ? 'tokens' : 'unknown'} />
        <Stat label="Max output" value={fmtCtx(model.maxOutputTokens)} sub={model.maxOutputTokens ? 'tokens' : 'unknown'} />
        <Stat label="Providers" value={String(rows.length)} sub={breakdown} />
        <Stat label="Fastest first token" value={ext.fastest ? fmtMs(ext.fastest.ttft) : '—'} sub={ext.fastest?.name} />
        <Stat
          className="col-span-2 sm:col-span-2 lg:col-span-1"
          label="Highest output speed"
          value={ext.quickest ? fmtTps(ext.quickest.speed) : '—'}
          sub={ext.quickest?.name}
        />
      </dl>
    </section>
  )
}

function Stat({ label, value, sub, className }: { label: string; value: string; sub?: string; className?: string }) {
  return (
    <div className={cn('min-w-0 bg-surface px-4 py-3', className)}>
      <dt className="text-xs font-medium text-text-muted">{label}</dt>
      <dd className="tnum mt-1 text-xl font-semibold tracking-tight text-text">{value}</dd>
      {sub ? (
        <dd className="mt-0.5 truncate text-xs text-text-faint" title={sub}>
          {sub}
        </dd>
      ) : null}
    </div>
  )
}
