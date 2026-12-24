import { useEffect, useState } from 'react'
import { TASKS } from '../lib/benchmark'
import type { BenchmarkRunState } from '../hooks/useBenchmark'
import { fmtMs, fmtTps } from '../lib/format'
import type { TaskId } from '../types'
import { Badge } from './Badge'
import { Bar } from './Bar'
import { AlertCircleIcon, CheckCircleIcon, StopIcon } from './icons'

const TASK_ORDER: TaskId[] = ['ttft', 'speed']

/** Publishing controls shown on the success card. */
export interface PublishControls {
  signedIn: boolean
  busy: boolean
  published: boolean
  error: string | null
  autoPublish: boolean
  onAutoPublishChange: (value: boolean) => void
  onPublish: () => void
  onUnpublish: () => void
}

interface Props {
  state: BenchmarkRunState
  /** Present once the finished run has been recorded, enabling the publish CTA; `null` while there is nothing to publish. */
  publish?: PublishControls | null
}

/**
 * The run's card: streaming while it measures, then a status card. Colour marks the state on the status icon and
 * the title only — the card itself stays a neutral surface, so the numbers in the table stay the loudest thing here.
 */
export function BenchmarkProgress({ state, publish }: Props) {
  const { status, progress, error, liveText, cancel, reset } = state
  if (status === 'idle') return null

  if (status === 'error') {
    return (
      <div role="alert" className="card flex items-start gap-3 p-4 sm:p-5">
        <AlertCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-danger" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-text">Benchmark failed</div>
          <p className="mt-1 break-words text-[13px] leading-relaxed text-text-muted">{error}</p>
        </div>
        <button type="button" onClick={reset} className="btn-ghost btn-sm shrink-0">
          Dismiss
        </button>
      </div>
    )
  }

  if (status === 'success') {
    return (
      <div className="card p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <CheckCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-success" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-text">Benchmark complete</div>
            <p className="mt-1 text-[13px] text-text-muted">Results have been added to the provider table and saved in this browser.</p>
          </div>
          <button type="button" onClick={reset} className="btn-ghost btn-sm shrink-0">
            Run another
          </button>
        </div>
        {publish ? <PublishBox {...publish} /> : null}
      </div>
    )
  }

  const p = progress
  const recorded = p?.samples.length ?? 0
  const total = p ? p.reps * TASK_ORDER.length : 0
  const sampleKey = p ? `${p.task}-${p.rep}-${p.warmup ? 'w' : 'r'}` : ''

  return (
    <div className="card p-4 sm:p-5" aria-live="polite">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
          </span>
          <div>
            <div className="text-sm font-semibold">
              {p ? (p.warmup ? 'Warm-up request' : TASKS[p.task].label) : 'Starting…'}
              {p && !p.warmup ? (
                <span className="ml-2 text-xs font-normal text-text-muted">
                  rep {p.rep} of {p.reps}
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 text-xs text-text-muted">
              {recorded} of {total} recorded samples{p ? (
                <>
                  {' '}
                  · <Elapsed key={sampleKey} since={p.startedAt} />
                </>
              ) : null}
            </div>
          </div>
        </div>
        <button type="button" onClick={cancel} className="btn-ghost btn-sm shrink-0">
          <StopIcon className="h-3.5 w-3.5" /> Cancel
        </button>
      </div>

      <Bar className="mt-4" ratio={total ? recorded / total : 0} />

      <pre className="mt-3 min-h-16 max-h-28 overflow-hidden whitespace-pre-wrap break-words rounded-lg border border-border bg-bg p-3 font-mono text-xs leading-relaxed text-text-muted">
        {liveText || <span className="animate-pulse text-text-faint">waiting for first token…</span>}
        <span className="ml-0.5 inline-block h-3 w-1.5 translate-y-0.5 animate-pulse bg-accent" />
      </pre>

      {p && p.samples.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {p.samples.map((s) => (
            <Badge key={`${s.task}-${s.rep}`} tone={s.task === 'ttft' ? 'neutral' : 'measured'}>
              {TASKS[s.task].label.split(' ').slice(-2).join(' ')} · {s.task === 'ttft' ? fmtMs(s.ttftMs) : fmtTps(s.tokensPerSec)}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function PublishBox({ signedIn, busy, published, error, autoPublish, onAutoPublishChange, onPublish, onUnpublish }: PublishControls) {
  return (
    <div className="mt-4 border-t border-border pt-4">
      <div className="flex flex-wrap items-center gap-3">
        {published ? (
          <>
            <Badge tone="success">
              <CheckCircleIcon className="h-3 w-3" /> Published to bench.research.computer
            </Badge>
            <button type="button" onClick={onUnpublish} disabled={busy} className="btn-ghost btn-sm">
              Remove
            </button>
          </>
        ) : (
          <button type="button" onClick={onPublish} disabled={busy} className="btn-primary btn-sm">
            {busy ? 'Publishing…' : signedIn ? 'Publish to bench.research.computer' : 'Sign in to publish'}
          </button>
        )}
        <label className="flex cursor-pointer items-center gap-2 text-xs text-text-muted select-none">
          <input type="checkbox" checked={autoPublish} onChange={(e) => onAutoPublishChange(e.target.checked)} className="accent-accent" />
          Auto-publish future runs in this browser
        </label>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-text-faint">
        Sharing stores the measurements, your endpoint’s hostname, and an anonymous tag — never your API key or the full endpoint URL.
        You can remove it at any time.
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(performance.now()), 100)
    return () => window.clearInterval(id)
  }, [])
  return <span className="tnum">elapsed {fmtMs(now - since)}</span>
}
