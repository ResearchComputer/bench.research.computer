import { METHODOLOGY_PATH } from '../lib/routing'
import { Link } from './Link'

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-6 text-xs text-text-faint sm:flex-row sm:items-center sm:justify-between">
        <p>
          bench.research.computer — provider benchmarks measured in your browser, or from Cloudflare&apos;s edge once you schedule a run.
          API keys never leave your device unless you do; publishing is opt-in.
        </p>
        <p>
          Sign-in by{' '}
          <a
            href="https://neon.com/docs/auth/overview"
            target="_blank"
            rel="noreferrer"
            className="underline decoration-border-strong underline-offset-2 hover:text-text-muted"
          >
            Neon Auth
          </a>{' '}
          · published results stored in Cloudflare D1 ·{' '}
          <Link to={METHODOLOGY_PATH} className="underline decoration-border-strong underline-offset-2 hover:text-text-muted">
            methodology
          </Link>{' '}
          inspired by{' '}
          <a
            href="https://artificialanalysis.ai"
            target="_blank"
            rel="noreferrer"
            className="underline decoration-border-strong underline-offset-2 hover:text-text-muted"
          >
            Artificial Analysis
          </a>
          .
        </p>
      </div>
    </footer>
  )
}
