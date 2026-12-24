import type { Model, ReferenceProvider } from '../types'

/**
 * Test fixtures — three models with a provider directory, exactly the shape the suites need to exercise a model
 * page with *listed provider* rows (src/lib/directory.ts) and a built-in model's page.
 *
 * They are NOT part of the site. Production ships no built-in models: every model on the site is one a visitor added
 * from the Hugging Face Hub (worker/models.ts, D1). Bundlers compile these in only when `__BENCH_FIXTURES__` is
 * `true` — the builds scripts/test/run.mjs makes (Vite `define`, wrangler `--define`); scripts/deploy.mjs refuses a
 * bundle that carries them. Plain Node has no bundler: scripts/test/unit.mjs sets `globalThis.__BENCH_FIXTURES__`
 * before importing src/data/catalog.ts.
 *
 * To ship a model built in again, move its entry (and its directory rows) into src/data/catalog.ts.
 */
export const FIXTURE_MODELS: Model[] = [
  {
    id: 'glm-5-2',
    name: 'GLM-5.2',
    creator: 'Z.ai',
    providerModelId: 'glm-5.2',
    contextWindow: 200_000,
    maxOutputTokens: 128_000,
    tags: ['Text', 'Reasoning', 'Tool use', 'Agent'],
    origin: 'catalog',
    description:
      'Z.ai\'s flagship general-purpose model, tuned for agentic coding, long-horizon tool use and reasoning.',
  },
  {
    id: 'glm-5-2-air',
    name: 'GLM-5.2-Air',
    creator: 'Z.ai',
    providerModelId: 'glm-5.2-air',
    contextWindow: 200_000,
    maxOutputTokens: 128_000,
    tags: ['Text', 'Reasoning', 'Tool use', 'Lightweight'],
    origin: 'catalog',
    description:
      'A lighter, faster and cheaper sibling of GLM-5.2 aimed at high-throughput production workloads.',
  },
  {
    id: 'glm-5-2-flash',
    name: 'GLM-5.2-Flash',
    creator: 'Z.ai',
    providerModelId: 'glm-5.2-flash',
    contextWindow: 128_000,
    maxOutputTokens: 64_000,
    tags: ['Text', 'Tool use', 'Latency-optimized'],
    origin: 'catalog',
    description:
      'Latency-optimized variant for realtime and high-volume serving where cost and speed matter most.',
  },
]

/** The fixtures' provider directory — what makes a "listed provider" row on their pages. */
export const FIXTURE_REFERENCE_PROVIDERS: ReferenceProvider[] = [
  // ---- GLM-5.2 ----
  { id: 'ref-glm52-zai', modelId: 'glm-5-2', name: 'Z.ai', url: 'https://z.ai', presetId: 'zai', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
  { id: 'ref-glm52-openrouter', modelId: 'glm-5-2', name: 'OpenRouter', url: 'https://openrouter.ai', presetId: 'openrouter', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
  { id: 'ref-glm52-together', modelId: 'glm-5-2', name: 'Together AI', url: 'https://www.together.ai', presetId: 'together', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
  { id: 'ref-glm52-fireworks', modelId: 'glm-5-2', name: 'Fireworks AI', url: 'https://fireworks.ai', presetId: 'fireworks', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
  { id: 'ref-glm52-deepinfra', modelId: 'glm-5-2', name: 'DeepInfra', url: 'https://deepinfra.com', presetId: 'deepinfra', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
  { id: 'ref-glm52-novita', modelId: 'glm-5-2', name: 'Novita AI', url: 'https://novita.ai', presetId: 'novita', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },

  // ---- GLM-5.2-Air ----
  { id: 'ref-glm52air-zai', modelId: 'glm-5-2-air', name: 'Z.ai', url: 'https://z.ai', presetId: 'zai', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
  { id: 'ref-glm52air-fireworks', modelId: 'glm-5-2-air', name: 'Fireworks AI', url: 'https://fireworks.ai', presetId: 'fireworks', priceInPerM: null, priceOutPerM: null, contextWindow: 200_000 },
]
