import type { Model, ReferenceProvider } from '../types'
import { FIXTURE_MODELS, FIXTURE_REFERENCE_PROVIDERS } from './catalog.fixtures'

/**
 * Set by the bundler, never at runtime: `false` everywhere except the builds the test suites make, where it is
 * `true` and the fixtures in ./catalog.fixtures.ts are compiled in (Vite: `define` from BENCH_FIXTURES=1;
 * wrangler: `define` in wrangler.json, overridden with `--define` by scripts/test/run.mjs). Both bundlers fold
 * the flag, so a production build never carries the fixtures — scripts/deploy.mjs checks. Plain Node has no
 * bundler: scripts/test/unit.mjs sets `globalThis.__BENCH_FIXTURES__` before importing this module.
 */
declare const __BENCH_FIXTURES__: boolean

/**
 * Models the site ships with. Production ships none: every model on the site is one a visitor added from the
 * Hugging Face Hub — any public repository — held in D1 (worker/models.ts) and read through src/hooks/useCatalog.tsx.
 * To ship a model built in, add it here (see ./catalog.fixtures.ts for the shape): it immediately gets an index card
 * and a /models/<id>/providers page, and — what only a built-in model can have — a provider directory below.
 */
export const MODELS: Model[] = __BENCH_FIXTURES__ ? FIXTURE_MODELS : []

export function getModel(id: string): Model | undefined {
  return MODELS.find((m) => m.id === id)
}

/**
 * Provider directory: the official endpoints serving each built-in model. The site holds no provider keys and takes
 * no measurements of its own, so entries carry no numbers — on a model page a row shows the latest *public scheduled
 * run* against exactly this host and model id (src/lib/directory.ts), i.e. a measurement the Worker executed with a
 * signed-in user's key. Until somebody schedules one, the row says so and offers the button. Empty in production
 * (no built-in models); the suites compile the fixtures' directory in.
 *
 * To add a provider: one line here (+ a quick-fill preset in src/data/presets.ts if its endpoint is new).
 * `providerModelId` only when the provider names the model differently from the catalog default; `priceInPerM` /
 * `priceOutPerM` only once verified (any non-null price turns the Price column on).
 */
export const REFERENCE_PROVIDERS: ReferenceProvider[] = __BENCH_FIXTURES__ ? FIXTURE_REFERENCE_PROVIDERS : []
