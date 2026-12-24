/**
 * /methodology — how every number on the site is measured, written as an article: a narrow reading column with a sticky
 * table of contents, prose, the exact prompts (rendered from TASKS so this page cannot drift from the code) and the
 * aggregation spelled out. Lazy-loaded by App (a destination page, like AutomationsPage, that most visitors never open);
 * the compact version at the foot of model pages lives in MetricNotes.tsx.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useCatalog } from '../hooks/useCatalog'
import { TASKS } from '../lib/benchmark'
import { cn } from '../lib/format'
import { METHODOLOGY_PATH, modelPath } from '../lib/routing'
import { ArrowRightIcon } from './icons'
import { Link } from './Link'

const SECTIONS = [
  { id: 'metrics', title: 'The three metrics' },
  { id: 'prompts', title: 'The prompts' },
  { id: 'sequence', title: 'The run sequence' },
  { id: 'where', title: 'Where it runs' },
  { id: 'tokens', title: 'Counting tokens' },
  { id: 'publishing', title: 'Publishing and trust' },
  { id: 'caveats', title: 'Caveats' },
  { id: 'reproduce', title: 'Reproduce it yourself' },
] as const
const SECTION_IDS: readonly string[] = SECTIONS.map((s) => s.id)

const CLI_EXAMPLE = [
  'npx tsx scripts/benchmark.ts \\',
  '  --endpoint https://api.z.ai/api/paas/v4 --model glm-5.2 --label Z.ai \\',
  '  --api-key-env ZAI_API_KEY --reps 3 --publish --token-env BENCH_PUBLISH_TOKEN',
].join('\n')

export function MethodologyPage() {
  const active = useActiveSection(SECTION_IDS)
  const { models } = useCatalog()

  return (
    <div className="pt-8 sm:pt-12">
      <div className="gap-12 lg:grid lg:grid-cols-[minmax(0,1fr)_13rem]">
        <div className="max-w-[42rem]">
          <header>
            <h1 className="display text-3xl font-semibold leading-[1.15] sm:text-4xl">How every number on this site is measured</h1>
            <p className="mt-4 text-base leading-relaxed text-text-muted">
              Every row comes from the same two prompts, run the same way, by the same code — in your browser, from Cloudflare&apos;s edge, or with the CLI.
              This page documents what is sent, what is timed, how the medians are computed, and what a published number can and cannot tell you.
            </p>
            <p className="mt-3 text-xs text-text-faint">
              The measurement code is <code className="font-mono">src/lib/benchmark.ts</code>; the browser, the scheduler and the CLI all call the same function.
            </p>
          </header>

          <article className="article mt-10 space-y-12">
            <Section id="metrics" title="The three metrics">
              <p>
                Each provider row shows three numbers. They come from two fixed tasks — one short, one long — each run several times, and every
                reported figure is the <strong>median</strong> over that task&apos;s repetitions, never a single request.
              </p>
              {/* Phones: a stacked list (a 3-column table on 360px wraps the metric name onto three lines). sm and up: the table. */}
              <dl className="divide-y divide-border border-y border-border sm:hidden">
                {METRIC_ROWS.map((row) => (
                  <div key={row.metric} className="py-3">
                    <dt className="text-sm font-medium text-text">
                      {row.metric} <span className="font-normal text-text-muted">· {row.task} task</span>
                    </dt>
                    <dd className="mt-1 text-sm leading-relaxed text-text-muted">{row.definition}</dd>
                  </div>
                ))}
              </dl>
              <table className="hidden sm:table">
                <thead>
                  <tr>
                    <th>Metric</th>
                    <th>Task</th>
                    <th>Definition</th>
                  </tr>
                </thead>
                <tbody>
                  {METRIC_ROWS.map((row) => (
                    <tr key={row.metric}>
                      <td className="whitespace-nowrap text-text">{row.metric}</td>
                      <td className="whitespace-nowrap">{row.task}</td>
                      <td>{row.definition}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3>Time to First Token</h3>
              <p>
                Isolates everything that happens before generation gets going: the network round-trip, the provider&apos;s queue, prefill of the
                prompt and the first decode step. It is what makes a model feel <em>responsive</em> — the pause before a chat reply or an
                agent&apos;s first tool call starts appearing. The task is deliberately tiny, so the answer itself barely influences the number.
              </p>
              <h3>Output Speed</h3>
              <p>
                Measures sustained decoding: how fast tokens come out once they have started. The first-token time is subtracted from the
                denominator so a slow start does not masquerade as slow generation (or the reverse). This is the number that decides how long a
                long answer or a large diff takes.
              </p>
              <h3>Latency</h3>
              <p>
                The total wait for the complete ≈300-word answer — what a user actually experiences. It is roughly the sum of the two effects
                above, which is why a provider can lead on first token and still trail on latency.
              </p>
            </Section>

            <Section id="prompts" title="The prompts">
              <p>
                The prompts are fixed and published here. Two people benchmarking the same provider send byte-for-byte the same requests, so
                their numbers are comparable even though their networks are not.
              </p>
              <CodeBlock label={`Short task · time to first token · at most ${TASKS.ttft.maxTokens} output tokens`}>{TASKS.ttft.prompt}</CodeBlock>
              <CodeBlock label={`Long task · output speed and latency · at most ${TASKS.speed.maxTokens} output tokens`}>{TASKS.speed.prompt}</CodeBlock>
              <p>
                Both are sent as <strong>streaming</strong> requests. The first chunk that carries text — or, for a reasoning model, reasoning
                content — marks the first token; the end of the stream marks the total. Requests carry the token limits above, so a verbose
                model cannot make a run arbitrarily long or expensive.
              </p>
            </Section>

            <Section id="sequence" title="The run sequence">
              <p>One benchmark of one endpoint runs the tasks in this order:</p>
              <ol>
                <li>
                  <strong>Warm-up.</strong> One short request, executed but never recorded. It absorbs connection setup, TLS negotiation and any
                  cold path on the provider&apos;s side, so the recorded samples start on a warm connection.
                </li>
                <li>
                  <strong>
                    <code>reps</code> × short task.
                  </strong>{' '}
                  Recorded. Each request yields one time-to-first-token sample.
                </li>
                <li>
                  <strong>
                    <code>reps</code> × long task.
                  </strong>{' '}
                  Recorded. Each request yields one output-speed sample and one latency sample.
                </li>
              </ol>
              <p>The form offers 1, 3 or 5 repetitions (3 by default; the API accepts up to 10). Each task&apos;s samples are then reduced to a median:</p>
              <CodeBlock label="Aggregation — the same in the browser, the Worker and the server-side validation">
                {[
                  'ttft         = median(s.ttftMs)                               over short samples',
                  'tokensPerSec = median(s.outputTokens / (s.totalMs - s.ttftMs)) over long samples',
                  'latency      = median(s.totalMs)                               over long samples',
                ].join('\n')}
              </CodeBlock>
              <p>
                The median rather than the mean because a single slow request — a garbage-collection pause, a retried connection, a brief queue
                spike — would drag an average while leaving the median where the provider actually performs. Nothing is discarded, though: every
                individual sample is kept and shown when you expand a row.
              </p>
              <p>
                Cost is bounded. At 3 repetitions a run generates about {(16 + 3 * 32 + 3 * 512).toLocaleString()} output tokens in total (the
                warm-up, then 3 × 32 and 3 × 512 at most), so measuring a provider costs cents even on a premium model.
              </p>
            </Section>

            <Section id="where" title="Where it runs">
              <p>
                The same <code>runBenchmark()</code> executes in three places, and <em>where</em> a number was taken is part of the number: every
                row carries a client label, and published rows also the publisher&apos;s region and the time.
              </p>
              <div className="mt-5 grid gap-3 md:grid-cols-3">
                <WhereCard title="Your browser" sub="the default">
                  Requests go straight from the page to the endpoint you entered — no proxy, no server in the request path. Your key stays in
                  the browser&apos;s localStorage and is sent only to that endpoint. The numbers therefore reflect <em>your</em> region and your
                  route to the provider — which is the point.
                </WhereCard>
                <WhereCard title="Cloudflare's edge" sub="automations">
                  A signed-in user schedules a run of their own endpoint, or of a listed provider&apos;s official endpoint, with their own key.
                  The Worker executes the same tasks from Cloudflare&apos;s network; the row is labelled{' '}
                  <code>Cloudflare Workers (scheduled)</code>, stores the colo region, and is marked as server-executed in a way a browser
                  cannot forge. Listed providers&apos; rows show only these.
                </WhereCard>
                <WhereCard title="Your terminal" sub="CLI · scripts/benchmark.ts">
                  <code>scripts/benchmark.ts</code> runs the identical code under Node and publishes with a token; rows carry a label such as{' '}
                  <code>CLI · Linux x64 · node 22</code>.
                </WhereCard>
              </div>
              <p>
                Consequence: numbers from different places were not taken under the same conditions. Compare rows that share a client label
                and a time window if you want apples to apples — or simply run the benchmark yourself.
              </p>
            </Section>

            <Section id="tokens" title="Counting tokens">
              <p>
                Output speed needs a token count. When the provider reports usage at the end of the stream (<code>usage.completion_tokens</code>,{' '}
                <code>usage.output_tokens</code>, <code>usageMetadata.candidatesTokenCount</code> and their equivalents), that count is used.
                When it does not, the output text is divided by four characters per token. The estimate is close for English prose, but it is
                an estimate.
              </p>
              <p>Two consequences are worth knowing:</p>
              <ul>
                <li>
                  A provider that under-reports usage will look faster than one that reports accurately. Expand a row to see, per sample,
                  whether the provider reported usage — the input-token column is populated only when it did.
                </li>
                <li>
                  Tokenizers differ between models, so the same answer is a different number of tokens on each. Speed is therefore most
                  meaningful when comparing providers of the <em>same</em> model — which is what each model page does.
                </li>
              </ul>
            </Section>

            <Section id="publishing" title="Publishing and trust">
              <p>
                Publishing is opt-in and requires signing in. The browser sends the raw samples, the endpoint&apos;s <strong>hostname</strong> (no
                scheme, path or credentials), the provider&apos;s model id, a label and the repetition count — never the API key, never the full
                URL.
              </p>
              <p>The server trusts nothing the client computes:</p>
              <ul>
                <li>
                  every aggregate — first-token time, speed, latency — is <strong>recomputed from the raw samples</strong> when a row is
                  stored; the client&apos;s arithmetic is discarded
                </li>
                <li>
                  the payload is validated strictly: types, bounds, exactly <code>2 × reps</code> samples with no repeated repetition number,
                  and a 64 KB body cap
                </li>
                <li>publishing is rate-limited to 30 per hour and 300 per day per account, counted as events so re-publishing cannot bypass it</li>
                <li>
                  re-benchmarking the <strong>same endpoint</strong> — model × label × hostname × provider model id — <strong>replaces</strong>{' '}
                  your earlier row instead of piling up duplicates
                </li>
                <li>
                  each row stores when it was taken, the publisher&apos;s Cloudflare region, an anonymous tag (<code>u/xxxxxxxx</code>, derived
                  from the user id), the client label, and its source
                </li>
              </ul>
              <h3>Listed providers</h3>
              <p>
                A listed provider&apos;s row — Z.ai, OpenRouter, Together AI and so on — shows only <strong>public, server-executed</strong> runs
                whose stored hostname and provider model id equal the site&apos;s own preset for that provider. The host is the URL the Worker
                actually requested, not a label a client typed, so nothing a browser publishes can pose as the official endpoint. What this
                does <em>not</em> give you: all providers measured at the same minute, or a guarantee that anyone has scheduled a given provider
                yet — such rows show <code>—</code> until someone does.
              </p>
              <p>You can delete your published rows at any time, from any browser, by signing in with the same account.</p>
            </Section>

            <Section id="caveats" title="Caveats">
              <dl className="mt-5 divide-y divide-border rounded-xl border border-border bg-surface">
                <Caveat title="CORS">
                  The browser can only call endpoints that allow cross-origin requests. The major APIs do; self-hosted servers need it enabled
                  explicitly — vLLM <code>--allowed-origins</code>, Ollama <code>OLLAMA_ORIGINS</code>, llama.cpp <code>--cors-origin</code>.
                </Caveat>
                <Caveat title="Variance">
                  First-token time and speed move with the time of day, the provider&apos;s load and your route to it. A single run is a sample,
                  not a verdict; raise the repetitions, or schedule the run, to see a trend.
                </Caveat>
                <Caveat title="A ≈300-word answer">
                  Latency is measured for the long task, not for a maximal output. A provider that is quick on 300 words may scale differently
                  on 4,000; first-token time and speed are the numbers to extrapolate from.
                </Caveat>
                <Caveat title="Not a quality benchmark">Nothing here says how good the answers are — only how fast they arrive.</Caveat>
              </dl>
            </Section>

            <Section id="reproduce" title="Reproduce it yourself">
              <p>
                The shortest path: open a model page, add an endpoint with your key, press <em>Run benchmark</em>. To run the same measurement
                outside a browser — from a terminal or a cron job — use the CLI; publishing needs a token from the account menu&apos;s{' '}
                <em>Publish tokens</em>:
              </p>
              <CodeBlock label="CLI · scripts/benchmark.ts">{CLI_EXAMPLE}</CodeBlock>
              <p>
                <code>--config bench.config.json</code> runs many endpoints from a file (<code>examples/bench.config.json</code> is a template);{' '}
                <code>--help</code> lists the flags.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link to="/" className="btn-primary">
                  Browse models <ArrowRightIcon className="h-4 w-4" />
                </Link>
                {models[0] ? (
                  <Link to={modelPath(models[0].id)} className="btn">
                    Benchmark your first endpoint
                  </Link>
                ) : null}
              </div>
            </Section>
          </article>
        </div>

        <nav aria-label="On this page" className="hidden lg:sticky lg:top-20 lg:self-start lg:block">
          <div className="text-xs font-medium text-text-muted">On this page</div>
          <ol className="mt-3 border-l border-border text-sm">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <Link
                  to={`${METHODOLOGY_PATH}#${s.id}`}
                  className={cn(
                    '-ml-px block border-l py-1 pl-4 transition-colors',
                    active === s.id ? 'border-focus text-text' : 'border-transparent text-text-muted hover:text-text',
                  )}
                >
                  {s.title}
                </Link>
              </li>
            ))}
          </ol>
        </nav>
      </div>
    </div>
  )
}

/** The three columns of every provider row, defined once and rendered as a list on phones and as a table from sm up. */
const METRIC_ROWS = [
  {
    metric: 'Time to First Token',
    task: 'short',
    definition: 'wall-clock from sending the request until the first streamed token — text or reasoning — arrives; median over repetitions',
  },
  {
    metric: 'Output Speed',
    task: 'long',
    definition: 'output tokens ÷ (total time − time to first token); median over repetitions',
  },
  {
    metric: 'Latency',
    task: 'long',
    definition: 'total wall-clock to receive the complete answer; median over repetitions',
  },
] as const

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

function CodeBlock({ label, children }: { label: string; children: string }) {
  return (
    <figure className="mt-5">
      <figcaption className="text-xs text-text-faint">{label}</figcaption>
      <pre className="mt-2 overflow-x-auto rounded-lg border border-border bg-surface-2 px-4 py-3 font-mono text-[13px] leading-relaxed text-text">{children}</pre>
    </figure>
  )
}

function WhereCard({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="card p-4 text-[13px] leading-relaxed text-text-muted">
      <div className="text-sm font-semibold tracking-tight text-text">{title}</div>
      <div className="mt-0.5 text-xs text-text-faint">{sub}</div>
      <p className="mt-3">{children}</p>
    </div>
  )
}

function Caveat({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_1fr] sm:gap-4">
      <dt className="text-sm font-medium text-text">{title}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/** Id of the section under the reading line (≈35% down the viewport) — the last one whose top has passed it. */
function useActiveSection(ids: readonly string[]): string | null {
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const update = () => {
      let current: string | null = null
      for (const id of ids) {
        const el = document.getElementById(id)
        if (el && el.getBoundingClientRect().top <= window.innerHeight * 0.35) current = id
      }
      setActive(current)
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [ids])
  return active
}
