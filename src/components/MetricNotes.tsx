import { METHODOLOGY_PATH } from '../lib/routing'
import { ArrowRightIcon } from './icons'
import { Link } from './Link'

const METRICS = [
  { id: 'ttft', label: 'Time to first token', note: 'Median wait for the first streamed token on a short prompt.' },
  { id: 'speed', label: 'Output speed', note: 'Tokens per second after the first token; median over ≈300-word answers.' },
  { id: 'latency', label: 'Latency', note: 'Median total time for the complete answer.' },
] as const

/** The compact methodology at the foot of every model page: what the three columns mean, and a link to the full article. */
export function MetricNotes() {
  return (
    <section aria-label="How these numbers are measured" className="card px-5 py-4">
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-3">
        {METRICS.map((m) => (
          <div key={m.id}>
            <dt className="text-sm font-medium text-text">{m.label}</dt>
            <dd className="mt-1 text-[13px] leading-relaxed text-text-muted">{m.note}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 border-t border-border pt-3 text-xs leading-relaxed text-text-muted">
        Medians over the row&apos;s repetitions, after one discarded warm-up request, against the provider&apos;s capacity at the time shown.{' '}
        <Link to={METHODOLOGY_PATH} className="inline-flex items-center gap-1 font-medium text-text underline decoration-border-strong underline-offset-2 transition-colors hover:text-accent-text">
          Read the full methodology <ArrowRightIcon className="h-3 w-3" />
        </Link>
      </p>
    </section>
  )
}
