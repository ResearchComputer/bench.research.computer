// Unit tests for the browser-side pure modules that have no HTTP surface: src/lib/directory.ts, the glue
// between the provider directory (src/data/catalog.ts) and stored rows — a listed provider's row shows the latest
// *public scheduled run* against exactly its official endpoint, and nothing else can pose as it — the
// error-code mapping in src/lib/auth.ts, and src/lib/hf.ts (Hugging Face repository ids ↔ site models, Hub
// API JSON → model fields, config.json → context window). Run by `npm test`
// (standalone: node scripts/test/unit.mjs — no server, no network).
import { tsImport } from 'tsx/esm/api'

// tsImport (rather than a plain import) so Node resolves TypeScript with extension-less paths, like the CLI does.
const { directoryEndpoint, directoryMeasurements, directorySchedules, directoryRows } = await tsImport(
  '../../src/lib/directory.ts',
  import.meta.url,
)
// No bundler here: say so before the catalog module evaluates its compile-time flag (see src/data/catalog.ts).
globalThis.__BENCH_FIXTURES__ = true
const { MODELS, REFERENCE_PROVIDERS } = await tsImport('../../src/data/catalog.ts', import.meta.url)
const { hostOf } = await tsImport('../../src/lib/payload.ts', import.meta.url)
const {
  adaLoginUrl,
  clearPendingAuthAction,
  consumePendingAuthAction,
  describeAuthError,
  savePendingAuthAction,
} = await tsImport('../../src/lib/auth.ts', import.meta.url)
const { HF_ID_RE, contextWindowOf, hfCreatorOf, hfIdToSlug, isHfId, mapHfModel, slugToHfId, toHfLookup } = await tsImport(
  '../../src/lib/hf.ts',
  import.meta.url,
)
const { PRESETS, presetModelId } = await tsImport('../../src/data/presets.ts', import.meta.url)
const { HttpError, cloudflareEdgeDiagnosis, describeError } = await tsImport('../../src/lib/http.ts', import.meta.url)
const { findModel, looksLikeHfId, suggestModels } = await tsImport('../../src/lib/modelPicker.ts', import.meta.url)
const { endpointFor, providerModelIdFor, withModelId } = await tsImport('../../src/lib/endpoints.ts', import.meta.url)

let failures = 0
let passes = 0
function check(name, cond, detail = '') {
  if (cond) {
    passes++
    console.log(`  ✓ ${name}`)
  } else {
    failures++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const section = (title) => console.log(`\n## ${title}`)
const MODEL = MODELS.find((m) => m.id === 'glm-5-2')
const ZAI = REFERENCE_PROVIDERS.find((r) => r.id === 'ref-glm52-zai')
const OPENROUTER = REFERENCE_PROVIDERS.find((r) => r.id === 'ref-glm52-openrouter')

const row = (id, extra = {}) => ({
  id,
  modelId: 'glm-5-2',
  providerLabel: 'whoever',
  protocol: 'openai',
  baseUrlHost: 'api.z.ai',
  providerModelId: MODEL.providerModelId,
  ttftMs: 300,
  tokensPerSec: 90,
  latencyMs: 4000,
  totalTokens: 1,
  reps: 3,
  samples: [],
  client: 'Cloudflare Workers (scheduled)',
  region: null,
  visibility: 'public',
  source: 'scheduled',
  userTag: 'aaaaaaaa',
  createdAt: 1_000,
  mine: false,
  ...extra,
})
const schedule = (id, extra = {}) => ({
  id,
  label: id,
  protocol: 'openai',
  baseUrlHost: 'api.z.ai',
  modelId: 'glm-5-2',
  providerModelId: MODEL.providerModelId,
  createdAt: 1,
  ...extra,
})

section('directory: the catalog is consistent')
check(
  'every directory entry points at an existing quick-fill preset',
  REFERENCE_PROVIDERS.every(
    (r) =>
      directoryEndpoint(
        r,
        MODELS.find((m) => m.id === r.modelId),
      ) !== null,
  ),
  REFERENCE_PROVIDERS.filter(
    (r) =>
      !directoryEndpoint(
        r,
        MODELS.find((m) => m.id === r.modelId),
      ),
  )
    .map((r) => r.id)
    .join(', '),
)
check(
  'every directory entry targets a model in the catalog',
  REFERENCE_PROVIDERS.every((r) => MODELS.some((m) => m.id === r.modelId)),
)
const zai = directoryEndpoint(ZAI, MODEL)
check(
  'Z.ai entry → its preset protocol + URL, the catalog model id, host without path',
  zai &&
    zai.protocol === 'openai' &&
    zai.baseUrl === 'https://api.z.ai/api/paas/v4' &&
    zai.modelId === 'glm-5.2' &&
    zai.host === 'api.z.ai',
  JSON.stringify(zai),
)
check(
  'hostOf keeps subdomain and port, drops scheme, path and userinfo',
  hostOf('http://127.0.0.1:8080/v1') === '127.0.0.1:8080' &&
    hostOf('https://api.openrouter.ai/api/v1') === 'api.openrouter.ai' &&
    hostOf('https://user:pw@api.z.ai/v1?x=1') === 'api.z.ai' &&
    hostOf('not a url') === null,
)

section('directoryMeasurements: only public scheduled runs against exactly the official host + model id')
const a = row('a', { createdAt: 1_000 })
const b = row('b', { createdAt: 3_000 }) // newer, same endpoint
const wrongModel = row('wrong-model', { providerModelId: 'glm-5.2-flash' })
const browserPublish = row('browser-publish', { source: 'publish', providerLabel: 'Z.ai', client: 'Chrome' })
const lookalikeHost = row('lookalike', { baseUrlHost: 'api.z.ai.evil.example' })
const privateRun = row('private', { visibility: 'private', mine: true })
const otherProvider = row('openrouter', { baseUrlHost: 'openrouter.ai', createdAt: 2_000 })
const noHost = row('no-host', { baseUrlHost: null })
const results = [a, b, wrongModel, browserPublish, lookalikeHost, privateRun, otherProvider, noHost]
const ids = (list) => list.map((r) => r.id).join(',')
check(
  'Z.ai: both matching runs, newest first',
  ids(directoryMeasurements(ZAI, MODEL, results)) === 'b,a',
  ids(directoryMeasurements(ZAI, MODEL, results)),
)
check('OpenRouter: its own run only', ids(directoryMeasurements(OPENROUTER, MODEL, results)) === 'openrouter')
check(
  'a browser publish labelled "Z.ai" with the right host is NOT shown under the directory row',
  !directoryMeasurements(ZAI, MODEL, results).some((r) => r.id === 'browser-publish'),
)
check(
  'a different provider model id on the same host is not the listed model',
  !directoryMeasurements(ZAI, MODEL, results).some((r) => r.id === 'wrong-model'),
)
check('a look-alike host does not match', !directoryMeasurements(ZAI, MODEL, results).some((r) => r.id === 'lookalike'))
check(
  'private runs never feed a directory row (not even for their owner)',
  !directoryMeasurements(ZAI, MODEL, results).some((r) => r.id === 'private'),
)
check('rows without a host never match', !directoryMeasurements(ZAI, MODEL, results).some((r) => r.id === 'no-host'))
check(
  'a glm-5-2-Air entry never picks up glm-5.2 runs with the same host (model id differs)',
  directoryMeasurements(
    REFERENCE_PROVIDERS.find((r) => r.id === 'ref-glm52air-zai'),
    MODELS.find((m) => m.id === 'glm-5-2-air'),
    results,
  ).length === 0,
)

section('directorySchedules: the viewer’s own schedules aimed at the entry, oldest first')
const s1 = schedule('s1', { createdAt: 5, share: true })
const s2 = schedule('s2', { createdAt: 2 })
const sOtherHost = schedule('s3', { baseUrlHost: 'api.openrouter.ai' })
const sOtherModel = schedule('s4', { modelId: 'glm-5-2-air' })
check(
  'matching schedules oldest-first; other hosts / models excluded',
  directorySchedules(ZAI, MODEL, [s1, s2, sOtherHost, sOtherModel])
    .map((s) => s.id)
    .join(',') === 's2,s1',
)

section('directoryRows: one row per entry, claimed ids absorbed from the community list')
const refs = REFERENCE_PROVIDERS.filter((r) => r.modelId === MODEL.id)
const fold = directoryRows(MODEL, refs, results, [s1, s2])
check(
  'one row per listed provider, in catalog order',
  fold.rows.length === refs.length && fold.rows.every((r, i) => r.kind === 'reference' && r.ref.id === refs[i].id),
)
const zaiRow = fold.rows[0]
check(
  'Z.ai row shows the newest run first and lists both of the viewer’s schedules',
  zaiRow.measurements[0]?.id === 'b' && zaiRow.mine.map((s) => s.id).join(',') === 's2,s1',
)
check(
  'exactly the two matching runs are claimed (hidden as separate community rows)',
  [...fold.claimed].sort().join(',') === 'a,b,openrouter' && fold.claimed.size === 3,
  [...fold.claimed].join(','),
)
check('the browser publish claiming to be Z.ai is left as an ordinary community row', !fold.claimed.has('browser-publish'))
check(
  'with no results, rows are still produced (the "no scheduled run yet" state)',
  directoryRows(MODEL, refs, [], []).rows.length === refs.length,
)

section('auth: Ada AI OAuth error messages, login URL, and pending action storage')
check(
  'describeAuthError maps every OAuth error code to a clear sentence',
  /canceled/.test(describeAuthError('access_denied')) &&
    /expired/.test(describeAuthError('invalid_state')) &&
    /Could not finish/.test(describeAuthError('token_exchange_failed')) &&
    /profile/.test(describeAuthError('userinfo_failed')) &&
    /Ada AI OAuth/.test(describeAuthError('not_configured')) &&
    /error during sign-in/.test(describeAuthError('oauth_error')) &&
    /Could not complete/.test(describeAuthError('something_else')) &&
    /Could not complete/.test(describeAuthError(null)),
)
check(
  'adaLoginUrl keeps path/query/hash and strips stale auth_error',
  adaLoginUrl('/models/glm-5-2/providers?foo=1&auth_error=access_denied#results') ===
    '/api/auth/login?returnTo=%2Fmodels%2Fglm-5-2%2Fproviders%3Ffoo%3D1%23results' &&
    adaLoginUrl('https://evil.example/steal') === '/api/auth/login?returnTo=%2F' &&
    adaLoginUrl('//evil.example/steal') === '/api/auth/login?returnTo=%2F',
  adaLoginUrl('/models/glm-5-2/providers?foo=1&auth_error=access_denied#results'),
)
{
  const mem = new Map()
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
    configurable: true,
    writable: true,
  })
  savePendingAuthAction({ kind: 'publish', modelId: 'glm-5-2', resultId: 'r1', endpointId: 'e1' })
  check(
    'consumePendingAuthAction ignores wrong kind or modelId, then consumes the match',
    consumePendingAuthAction('bench') === null &&
      consumePendingAuthAction('publish', 'other-model') === null &&
      consumePendingAuthAction('publish', 'glm-5-2')?.resultId === 'r1' &&
      consumePendingAuthAction('publish', 'glm-5-2') === null,
  )
  savePendingAuthAction({ kind: 'bench', target: { hfId: 'Qwen/Qwen3-32B' } })
  clearPendingAuthAction()
  check('clearPendingAuthAction removes stored action', consumePendingAuthAction('bench') === null)
}

section('hf: repository ids ↔ slugs')
check(
  'isHfId accepts org/name and bare names, rejects spaces, empty segments, leading/trailing dots',
  isHfId('Qwen/Qwen3-32B') &&
    isHfId('gpt2') &&
    isHfId('a-b.c_d/e') &&
    !isHfId('Qwen/') &&
    !isHfId('/x') &&
    !isHfId('two words') &&
    !isHfId('.hidden/x') &&
    !isHfId('') &&
    !isHfId(42),
)
check(
  'HF_ID_RE and MODEL_SLUG_RE are in sync with hfIdToSlug/slugToHfId',
  HF_ID_RE.test('meta-llama/Llama-3.1-8B-Instruct') &&
    hfIdToSlug('meta-llama/Llama-3.1-8B-Instruct') === 'meta-llama--llama-3.1-8b-instruct',
)
check(
  'org/name → org--name, lowercased; a root-level repository keeps its name as the slug',
  hfIdToSlug('Qwen/Qwen3-32B') === 'qwen--qwen3-32b' && hfIdToSlug('gpt2') === 'gpt2',
)
check(
  'slugToHfId inverts org--name slugs and refuses everything else (built-in ids, bare names, malformed)',
  slugToHfId('qwen--qwen3-32b') === 'qwen/qwen3-32b' &&
    slugToHfId('Qwen/Qwen3-32B') === null &&
    slugToHfId('glm-5-2') === null &&
    slugToHfId('gpt2') === null &&
    slugToHfId('org--') === null,
)
check(
  'hfCreatorOf: the org, or "huggingface" for a root-level repository',
  hfCreatorOf('Qwen/Qwen3-32B') === 'Qwen' && hfCreatorOf('gpt2') === 'huggingface',
)
check(
  'built-in catalog ids never collide with Hub slugs',
  MODELS.every((m) => !m.id.includes('--')),
  MODELS.map((m) => m.id).join(','),
)

section('hf: Hub API JSON → model fields')
const qwen = mapHfModel({
  modelId: 'Qwen/Qwen3-32B',
  author: 'Qwen',
  pipeline_tag: 'text-generation',
  tags: ['transformers', 'safetensors', 'conversational', 'license:apache-2.0', 'base_model:quantized:Qwen/Qwen3-32B'],
  downloads: 2_345_678,
  likes: 321,
  sha: 'f5f6f7e8d9c0b1a2f3e4d5c6b7a8f9e0d1c2b3a4',
  gated: false,
})
check(
  'name from the repository, creator from author, providerModelId = the Hub id',
  qwen.name === 'Qwen3-32B' && qwen.creator === 'Qwen' && qwen.providerModelId === 'Qwen/Qwen3-32B' && qwen.hfSha?.startsWith('f5f6f7e8'),
)
check(
  'tags: pipeline label, Conversational, licence — nothing else',
  qwen.tags.join('|') === 'Text Generation|Conversational|Apache-2.0',
  qwen.tags.join('|'),
)
check('gated flag and counts', qwen.gated === false && qwen.downloads === 2345678 && qwen.likes === 321)
check(
  'cardData.name wins over the repository name',
  mapHfModel({ modelId: 'org/repo', cardData: { name: 'Friendly Name' }, pipeline_tag: 'text-generation' }).name === 'Friendly Name',
)
check(
  'creator falls back to the org when author is missing',
  mapHfModel({ modelId: 'org/repo', pipeline_tag: 'text-generation' }).creator === 'org',
)
let pipelineError = null
try {
  mapHfModel({ modelId: 'Test/Image-Model', pipeline_tag: 'text-to-image' })
} catch (err) {
  pipelineError = err
}
check(
  'a non-text pipeline throws UNSUPPORTED_PIPELINE naming the pipeline',
  pipelineError?.code === 'UNSUPPORTED_PIPELINE' && /text to image/.test(pipelineError?.message ?? ''),
  String(pipelineError?.message),
)
check(
  'gated: true / "auto" / "manual" all count as gated; the description says so',
  mapHfModel({ modelId: 'a/b', pipeline_tag: 'text-generation', gated: 'auto' }).gated === true &&
    /Gated on the Hub/.test(mapHfModel({ modelId: 'a/b', pipeline_tag: 'text-generation', gated: true }).description),
)
check(
  'unknown architecture (pipeline_tag null) is accepted, counts default to 0, junk counts to 0',
  mapHfModel({ modelId: 'a/b', pipeline_tag: null }).pipelineTag === null &&
    mapHfModel({ modelId: 'a/b', downloads: -5, likes: 'many' }).downloads === 0,
)
check(
  'no repository id → MODEL_NOT_FOUND',
  (() => {
    try {
      mapHfModel({ pipeline_tag: 'text-generation' })
      return false
    } catch (err) {
      return err.code === 'MODEL_NOT_FOUND'
    }
  })(),
)
check(
  'contextWindowOf: top level, text_config (multimodal), n_positions; else null',
  contextWindowOf({ max_position_embeddings: 40960 }) === 40960 &&
    contextWindowOf({ text_config: { max_position_embeddings: 32768 }, vision_config: {} }) === 32768 &&
    contextWindowOf({ n_positions: 2048 }) === 2048 &&
    contextWindowOf({ _class_name: 'UNet2DConditionModel' }) === null &&
    contextWindowOf(null) === null &&
    contextWindowOf({ max_position_embeddings: 1.5 }) === null,
)
const lookup = toHfLookup(qwen, 40960)
check(
  'toHfLookup: slug, lowercase for the Hub API, no hfSha',
  lookup.slug === 'qwen--qwen3-32b' &&
    lookup.hfId === 'Qwen/Qwen3-32B' &&
    lookup.contextWindow === 40960 &&
    !('hfSha' in lookup) &&
    lookup.existing === undefined,
  JSON.stringify(Object.keys(lookup)),
)
check('toHfLookup flags an existing model', toHfLookup(qwen, 40960, MODELS[0]).existing === MODELS[0])

section('presets: the provider model id follows the preset')
const openrouter = PRESETS.find((p) => p.id === 'openrouter')
const together = PRESETS.find((p) => p.id === 'together')
const hfInference = PRESETS.find((p) => p.id === 'huggingface')
check(
  'OpenRouter and Groq lowercase a Hub id; Together keeps it',
  presetModelId(openrouter, 'Qwen/Qwen3-32B') === 'qwen/qwen3-32b' &&
    presetModelId(
      PRESETS.find((p) => p.id === 'groq'),
      'Qwen/Qwen3-32B',
    ) === 'qwen/qwen3-32b' &&
    presetModelId(together, 'Qwen/Qwen3-32B') === 'Qwen/Qwen3-32B',
)
check(
  'the default (built-in) model id is kept as-is everywhere',
  presetModelId(openrouter, 'glm-5.2') === 'glm-5.2' && presetModelId(together, 'glm-5.2') === 'glm-5.2',
)
check(
  'Hugging Face Inference is a preset over router.huggingface.co, OpenAI-compatible',
  Boolean(hfInference) &&
    hfInference.protocol === 'openai' &&
    hfInference.baseUrl === 'https://router.huggingface.co/v1' &&
    presetModelId(hfInference, 'Qwen/Qwen3-32B') === 'Qwen/Qwen3-32B',
)
check(
  'every preset has a unique id and the last one is Custom',
  new Set(PRESETS.map((p) => p.id)).size === PRESETS.length && PRESETS[PRESETS.length - 1].id === 'custom',
)
const cscs = PRESETS.find((p) => p.id === 'cscs')
check(
  'CSCS Inference is a preset over api.inference.cscs.ch/v1 whose hint says it needs an automation (no CORS)',
  Boolean(cscs) &&
    cscs.protocol === 'openai' &&
    cscs.baseUrl === 'https://api.inference.cscs.ch/v1' &&
    /CORS/.test(cscs.hint ?? '') &&
    /automation/i.test(cscs.hint ?? ''),
)

section('http errors: the failed request is named, the query string never is')
const notFound = new HttpError(404, '{"detail":"Not Found"}', {
  method: 'POST',
  url: 'https://api.cscs.ch/v1/chat/completions?api_key=SECRET#frag',
})
check(
  'HttpError message: status, summarized body, method + URL without query/fragment/credentials',
  notFound.message === 'HTTP 404 — Not Found · POST https://api.cscs.ch/v1/chat/completions',
  notFound.message,
)
check(
  'credentials in the URL are stripped too',
  new HttpError(401, '', { url: 'https://user:pw@api.example.org/v1/x?k=v' }).message === 'HTTP 401 · POST https://api.example.org/v1/x',
)
check(
  'no request → message unchanged (status + body only)',
  new HttpError(500, 'boom').message === 'HTTP 500 — boom' && new HttpError(429, '').message === 'HTTP 429',
)
check(
  'describeError appends the 404 hint after the URL',
  describeError(notFound) ===
    'HTTP 404 — Not Found · POST https://api.cscs.ch/v1/chat/completions · Check the base URL and the provider model id.',
  describeError(notFound),
)
check(
  'describeError on a CORS/network failure points at automations (server-side, no CORS)',
  /automation/i.test(describeError(new TypeError('Failed to fetch'))) && /CORS/.test(describeError(new TypeError('Failed to fetch'))),
)
const edge1016 = describeError(
  new HttpError(530, '<html>…error code: 1016…</html>', { url: 'https://box.internal/v1/chat/completions' }),
  'cloudflare',
)
check(
  'describeError from the edge: Cloudflare 530/1016 → one-sentence diagnosis, no "what to do" (that is the UI’s), under the 300-char scrub cap',
  /error 1016/.test(edge1016) &&
    /no DNS record on the public internet/.test(edge1016) &&
    !/Scheduled runs fetch/.test(edge1016) &&
    edge1016.length < 300,
  edge1016,
)
check(
  'describeError from the edge: 522 → refused/timed out; TypeError → could not connect; never the browser CORS advice',
  /refused, reset or timed out/.test(describeError(new HttpError(522, ''), 'cloudflare')) &&
    /Cloudflare’s edge could not connect|Cloudflare's edge could not connect/.test(
      describeError(new TypeError('Failed to fetch'), 'cloudflare'),
    ) &&
    !/CORS/.test(describeError(new TypeError('Failed to fetch'), 'cloudflare')),
)
check(
  'describeError keeps the browser advice by default (browser origin)',
  /CORS/.test(describeError(new TypeError('Failed to fetch'))) && !/Cloudflare/.test(describeError(new HttpError(500, 'boom'))),
)
check('edge diagnosis names the host when known', /box\.internal/.test(cloudflareEdgeDiagnosis(530, 'error code: 1016', 'box.internal')))

const { explainScheduleError: explain, failureStreak } = await tsImport('../../src/lib/scheduleError.ts', import.meta.url)
const OLD_RAW = 'HTTP 530 — error code: 1016 · POST …/chat/completions'
check(
  'explain: the bare 530/1016 text stored before diagnoses existed → unreachable-dns, host named, advice explains why',
  explain(OLD_RAW, 'box.internal').kind === 'unreachable-dns' &&
    /box\.internal/.test(explain(OLD_RAW, 'box.internal').headline) &&
    /public internet/.test(explain(OLD_RAW, 'box.internal').advice) &&
    /this endpoint/.test(explain(OLD_RAW).headline) &&
    /box\.internal/.test(explain(edge1016, 'box.internal').headline),
)
check(
  'explain: every diagnosed failure maps to its kind',
  explain('HTTP 530 — error code: 1000 · POST …').kind === 'unreachable-private' &&
    explain('HTTP 522 — <html> · POST …').kind === 'unreachable' &&
    explain("Cloudflare's edge could not connect to this endpoint (the connection failed or timed out)").kind === 'unreachable' &&
    explain('HTTP 525 —  · POST …').kind === 'tls' &&
    explain('HTTP 401 — {"error":"no"} · POST … · Check your API key and that it has access to this model.').kind === 'auth' &&
    explain('HTTP 404 — {"error":{"message":"not found"}} · POST … · Check the base URL and the provider model id.').kind === 'not-found' &&
    explain('HTTP 429 — slow down · POST … · Rate limited — wait a moment and try again.').kind === 'rate' &&
    explain('HTTP 503 — maintenance · POST … · The provider returned a server error.').kind === 'server' &&
    explain('timed out after 180s').kind === 'timeout' &&
    /3-minute/.test(explain('timed out after 180s').headline),
)
check(
  'explain: unknown text is the headline itself, with no advice',
  explain('stream ended without tokens').kind === 'other' &&
    explain('stream ended without tokens').headline === 'stream ended without tokens' &&
    explain('').headline === 'The run failed',
)
check(
  'failureStreak counts consecutive errors from the newest run; 0 once the latest succeeded',
  failureStreak([
    { at: 1, status: 'error' },
    { at: 3, status: 'error' },
    { at: 2, status: 'error' },
  ]) === 3 &&
    failureStreak([
      { at: 1, status: 'error' },
      { at: 3, status: 'ok' },
      { at: 2, status: 'error' },
    ]) === 0 &&
    failureStreak([]) === 0,
)

check(
  'a local server URL keeps host and path, drops the query',
  new HttpError(404, 'Not Found', { url: 'http://localhost:8000/chat/completions?x=1' }).message ===
    'HTTP 404 — Not Found · POST http://localhost:8000/chat/completions',
)

section('model picker (Bench a model): slug / Hub id / exact name select; anything else is a search or a Hub lookup')
const HF_ADDED = {
  id: 'qwen--qwen3-32b',
  name: 'Qwen3-32B',
  creator: 'Qwen',
  description: '',
  providerModelId: 'Qwen/Qwen3-32B',
  contextWindow: 40960,
  maxOutputTokens: null,
  tags: [],
  origin: 'huggingface',
  hfId: 'Qwen/Qwen3-32B',
}
const POOL = [...MODELS, HF_ADDED]
check(
  'findModel: site slug, Hub id in any case, exact name (any case); never a fragment',
  findModel(POOL, 'glm-5-2')?.id === 'glm-5-2' &&
    findModel(POOL, ' qwen/qwen3-32b ')?.id === 'qwen--qwen3-32b' &&
    findModel(POOL, 'qwen3-32b')?.id === 'qwen--qwen3-32b' &&
    findModel(POOL, 'glm') === undefined &&
    findModel(POOL, '   ') === undefined,
)
check(
  'suggestModels: name prefix first, then name substring, then creator / slug / Hub id; catalog order among equals',
  suggestModels(POOL, 'GLM')
    .map((m) => m.id)
    .join() === 'glm-5-2,glm-5-2-air,glm-5-2-flash' &&
    suggestModels(POOL, 'air')
      .map((m) => m.id)
      .join() === 'glm-5-2-air' &&
    suggestModels(POOL, 'z.ai').length === 3 &&
    suggestModels(POOL, 'qwen3-32b')
      .map((m) => m.id)
      .join() === 'qwen--qwen3-32b' &&
    suggestModels(POOL, 'zzz').length === 0 &&
    suggestModels(POOL, '').length === 0,
  suggestModels(POOL, 'GLM')
    .map((m) => m.id)
    .join(),
)
check('suggestModels honours the limit', suggestModels(POOL, 'glm', 2).length === 2)
check(
  'looksLikeHfId: org/name only',
  looksLikeHfId('Qwen/Qwen3-32B') &&
    looksLikeHfId(' Test/NoConfig ') &&
    !looksLikeHfId('Qwen3') &&
    !looksLikeHfId('a/b/c') &&
    !looksLikeHfId('') &&
    !looksLikeHfId('bad name/x'),
)

section('endpoints: one connection, many models — the id sent follows the model')
const LEGACY = {
  id: 'ep-legacy',
  label: 'Old',
  protocol: 'openai',
  baseUrl: 'https://api.ui-test.example/v1',
  apiKey: 'sk-x',
  modelId: 'zai-org/GLM-5.2',
  createdAt: 1,
}
const SHARED = withModelId({ ...LEGACY, id: 'ep-shared', modelId: 'Qwen/Qwen3-32B' }, 'qwen--qwen3-32b', 'Qwen/Qwen3-32B')
const GLM = MODELS.find((m) => m.id === 'glm-5-2')
const QWEN = { id: 'qwen--qwen3-32b', providerModelId: 'Qwen/Qwen3-32B' }
const AIR = MODELS.find((m) => m.id === 'glm-5-2-air')
check(
  'a new endpoint remembers the id it was entered with, per site model',
  SHARED.modelIds && Object.keys(SHARED.modelIds).length === 1 && SHARED.modelIds['qwen--qwen3-32b'] === 'Qwen/Qwen3-32B',
)
check(
  "providerModelIdFor: the remembered id for that model, else the model's default",
  providerModelIdFor(SHARED, QWEN) === 'Qwen/Qwen3-32B' && providerModelIdFor(SHARED, GLM) === GLM.providerModelId,
  `${providerModelIdFor(SHARED, QWEN)} / ${providerModelIdFor(SHARED, GLM)}`,
)
check(
  'a record from before reuse (no modelIds) keeps sending its single id for every model',
  providerModelIdFor(LEGACY, GLM) === 'zai-org/GLM-5.2' && providerModelIdFor(LEGACY, AIR) === 'zai-org/GLM-5.2',
)
const TAUGHT = withModelId(SHARED, 'glm-5-2', 'zai-org/GLM-5.2')
check(
  'withModelId adds a mapping without losing the others; the last run for a model wins',
  TAUGHT.modelIds['glm-5-2'] === 'zai-org/GLM-5.2' &&
    TAUGHT.modelIds['qwen--qwen3-32b'] === 'Qwen/Qwen3-32B' &&
    SHARED.modelIds['glm-5-2'] === undefined &&
    withModelId(TAUGHT, 'glm-5-2', 'other').modelIds['glm-5-2'] === 'other',
)
const FOR_GLM = endpointFor(TAUGHT, GLM)
check(
  'endpointFor: the record as run for a model — modelId = what this run sends, everything else untouched',
  FOR_GLM.modelId === 'zai-org/GLM-5.2' &&
    FOR_GLM.id === TAUGHT.id &&
    FOR_GLM.baseUrl === TAUGHT.baseUrl &&
    FOR_GLM.modelIds === TAUGHT.modelIds &&
    TAUGHT.modelId === 'Qwen/Qwen3-32B',
)
check('endpointFor returns the same object when nothing changes', endpointFor(LEGACY, GLM) === LEGACY)

section('dashboard: results from the browser and the server folded into one row per endpoint × model')
const { mergeResults, groupByEndpoint } = await tsImport('../../src/lib/dashboard.ts', import.meta.url)
const { mergeUsage, totalsOf, usageKeyOf } = await tsImport('../../src/lib/usage.ts', import.meta.url)
const { fmtTokens } = await tsImport('../../src/lib/format.ts', import.meta.url)
const EP1 = {
  id: 'ep-1',
  label: 'My vLLM',
  protocol: 'openai',
  baseUrl: 'https://vllm.example:8000/v1',
  apiKey: 'sk-1',
  modelId: 'x',
  createdAt: 1,
}
const EP2 = {
  id: 'ep-2',
  label: 'Together',
  protocol: 'openai',
  baseUrl: 'https://api.together.xyz/v1',
  apiKey: 'sk-2',
  modelId: 'x',
  createdAt: 2,
}
const localResult = (over) => ({
  id: 'r',
  endpointId: 'ep-1',
  modelId: 'glm-5-2',
  providerModelId: 'glm-5.2',
  ttftMs: 120,
  tokensPerSec: 80,
  latencyMs: 2000,
  reps: 3,
  createdAt: 1000,
  samples: [],
  remoteId: null,
  ...over,
})
const remoteResult = (over) => ({
  id: 's',
  modelId: 'glm-5-2',
  providerLabel: 'My vLLM',
  baseUrlHost: hostOf(EP1.baseUrl),
  providerModelId: 'glm-5.2',
  ttftMs: 100,
  tokensPerSec: 90,
  latencyMs: 1800,
  reps: 3,
  createdAt: 500,
  source: 'publish',
  visible: true,
  ...over,
})
const DASH = mergeResults([localResult({})], [EP1, EP2], null)
check(
  'signed out: the browser run, keyed by endpoint label + host + provider id + model',
  DASH.length === 1 &&
    DASH[0].origin === 'browser' &&
    DASH[0].providerLabel === 'My vLLM' &&
    DASH[0].baseUrlHost === hostOf(EP1.baseUrl) &&
    DASH[0].key === usageKeyOf(DASH[0]),
)
check(
  'a run whose endpoint was removed still shows (no host)',
  mergeResults([localResult({ endpointId: 'gone' })], [], null)[0].providerLabel === 'Removed endpoint',
)
const BOTH = mergeResults([localResult({ remoteId: 's' })], [EP1], [remoteResult({})])
check(
  'signed in: a browser run whose published copy is on the server is shown once, as the server has it',
  BOTH.length === 1 && BOTH[0].origin === 'published' && BOTH[0].tokensPerSec === 90,
)
const NEWER = mergeResults([localResult({ createdAt: 2000, tokensPerSec: 70 })], [EP1], [remoteResult({})])
check(
  'a newer browser re-run replaces the server row for that endpoint × model (not published yet)',
  NEWER.length === 1 && NEWER[0].origin === 'browser' && NEWER[0].tokensPerSec === 70,
)
const OLDER = mergeResults([localResult({ createdAt: 100 })], [EP1], [remoteResult({})])
check('an older browser run does not', OLDER.length === 1 && OLDER[0].origin === 'published')
check(
  'a browser run the server no longer has (deleted elsewhere) is back to being a browser row',
  mergeResults([localResult({ remoteId: 'deleted' })], [EP1], [])[0].origin === 'browser',
)
const MIXED = mergeResults(
  [localResult({})],
  [EP1, EP2],
  [
    remoteResult({ source: 'scheduled', modelId: 'glm-5-2-air', providerModelId: 'glm-5-2-air' }),
    remoteResult({
      id: 's2',
      providerLabel: 'Together',
      baseUrlHost: 'api.together.xyz',
      providerModelId: 'Qwen/Qwen3-32B',
      modelId: 'qwen--qwen3-32b',
      createdAt: 3000,
    }),
  ],
)
check(
  'scheduled rows are labelled; everything is newest first',
  MIXED.map((r) => r.origin).join() === 'published,browser,scheduled' && MIXED.map((r) => r.createdAt).join() === '3000,1000,500',
  MIXED.map((r) => `${r.origin}@${r.createdAt}`).join(' '),
)
const GROUPS = groupByEndpoint(MIXED, [EP1, EP2])
check(
  'grouped per endpoint (label + host), most recently used first, the saved endpoint attached when it matches',
  GROUPS.length === 2 &&
    GROUPS[0].label === 'Together' &&
    GROUPS[0].endpoint === EP2 &&
    GROUPS[1].rows.length === 2 &&
    GROUPS[1].endpoint === EP1,
)
check(
  'the same label on another host is another endpoint',
  groupByEndpoint([...MIXED, { ...MIXED[2], baseUrlHost: 'elsewhere.example' }], []).length === 3,
)

section('token ledger: browser rows + server rows, pending reports folded in')
const ZERO = { runs: 0, outputTokens: 0, promptTokens: 0, estimatedRuns: 0 }
const KEY = { providerLabel: 'My vLLM', baseUrlHost: hostOf(EP1.baseUrl), providerModelId: 'glm-5.2', modelId: 'glm-5-2' }
const serverRow = (over) => ({ ...KEY, runs: 5, outputTokens: 5000, promptTokens: 800, estimatedRuns: 1, lastAt: 500, ...over })
const localRow = (over) => ({
  ...KEY,
  runs: 3,
  outputTokens: 3000,
  promptTokens: 600,
  estimatedRuns: 0,
  lastAt: 1000,
  pending: null,
  ...over,
})
check(
  'signed out: the browser ledger as it stands, nothing pending',
  JSON.stringify(mergeUsage([localRow({})], null)) === JSON.stringify([{ ...localRow({}), pending: false }]),
)
const SIGNED_IN = mergeUsage([localRow({ pending: { runs: 1, outputTokens: 1000, promptTokens: 200, estimatedRuns: 0 } })], [serverRow({})])
check(
  'signed in: the server row, with the unsent report added on top and flagged pending',
  SIGNED_IN.length === 1 &&
    SIGNED_IN[0].runs === 6 &&
    SIGNED_IN[0].outputTokens === 6000 &&
    SIGNED_IN[0].promptTokens === 1000 &&
    SIGNED_IN[0].pending === true &&
    SIGNED_IN[0].lastAt === 1000,
)
check(
  'a browser row the server does not know yet (made before the first sync) is shown, pending',
  mergeUsage(
    [localRow({ modelId: 'qwen--qwen3-32b', pending: { runs: 3, outputTokens: 3000, promptTokens: 600, estimatedRuns: 0 } })],
    [serverRow({})],
  ).length === 2,
)
check(
  'a fully acknowledged browser row adds nothing to the server row',
  JSON.stringify(mergeUsage([localRow({ pending: null })], [serverRow({})])) === JSON.stringify([{ ...serverRow({}), pending: false }]),
)
const T = totalsOf(SIGNED_IN)
check(
  'totals',
  T.runs === 6 &&
    T.outputTokens === 6000 &&
    T.promptTokens === 1000 &&
    T.estimatedRuns === 1 &&
    JSON.stringify(totalsOf([])) === JSON.stringify(ZERO),
)
check(
  'fmtTokens: separators below 10K, then K / M',
  fmtTokens(0) === '0' &&
    fmtTokens(1234) === '1,234' &&
    fmtTokens(10_000) === '10K' &&
    fmtTokens(12_345) === '12.3K' &&
    fmtTokens(1_200_000) === '1.2M' &&
    fmtTokens(2_000_000) === '2M',
  [0, 1234, 10_000, 12_345, 1_200_000, 2_000_000].map(fmtTokens).join(' | '),
)

section('token ledger: recordUsage → syncUsage reports a run once; a failed report stays pending')
{
  const { recordUsage, syncUsage, loadLocalUsage, clearLocalUsage, USAGE_KEY } = await tsImport('../../src/lib/usage.ts', import.meta.url)
  const { estimateTokens, TASKS } = await tsImport('../../src/lib/benchmark.ts', import.meta.url)
  const store = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    configurable: true,
    writable: true,
  })
  const calls = []
  let fail = false
  const realFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (fail)
      return new Response(JSON.stringify({ error: { code: 'NETWORK', message: 'nope' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      })
    return new Response(JSON.stringify({ usage: { ...body, lastAt: 1 } }), { status: 201, headers: { 'content-type': 'application/json' } })
  }
  try {
    clearLocalUsage()
    const result = {
      modelId: 'glm-5-2',
      providerModelId: 'glm-5.2',
      samples: [
        { task: 'ttft', outputTokens: 5, promptTokens: 9 },
        { task: 'speed', outputTokens: 7, promptTokens: null },
      ],
    }
    const endpoint = { label: 'My vLLM', baseUrl: 'https://vllm.example:8000/v1' }
    const estimated = estimateTokens(TASKS.speed.prompt)
    await syncUsage()
    recordUsage(result, endpoint)
    await syncUsage()
    check(
      'a sync with nothing to send releases the lock: the next run is reported',
      calls.length === 1 &&
        calls[0].runs === 1 &&
        calls[0].outputTokens === 12 &&
        calls[0].promptTokens === 9 + estimated &&
        calls[0].estimatedRuns === 1 &&
        calls[0].baseUrlHost === 'vllm.example:8000',
      JSON.stringify(calls),
    )
    check(
      'acknowledged → the row keeps its totals, nothing pending',
      loadLocalUsage().length === 1 && loadLocalUsage()[0].runs === 1 && loadLocalUsage()[0].pending === null,
      store.get(USAGE_KEY),
    )
    await syncUsage()
    check('a second sync sends nothing new', calls.length === 1)
    recordUsage(result, endpoint)
    fail = true
    await syncUsage()
    check(
      'a failed report stays pending',
      calls.length === 2 && loadLocalUsage()[0].runs === 2 && loadLocalUsage()[0].pending?.runs === 1,
      store.get(USAGE_KEY),
    )
    recordUsage(result, endpoint)
    fail = false
    await syncUsage()
    check(
      'offline runs are re-sent together once the server is back',
      calls.length === 3 && calls[2].runs === 2 && loadLocalUsage()[0].runs === 3 && loadLocalUsage()[0].pending === null,
      JSON.stringify(calls[2]),
    )
    recordUsage(result, { ...endpoint, baseUrl: 'not a url' })
    check(
      'an unparsable base URL still records (no host)',
      loadLocalUsage().some((r) => r.baseUrlHost === null && r.pending?.runs === 1),
    )
  } finally {
    globalThis.fetch = realFetch
    clearLocalUsage()
  }
}

section('theme: the stored choice resolves to a theme; "system" follows the device; unknown values fall back to system')
const { THEME_MODES, isThemeMode, readThemeMode, resolveTheme } = await tsImport('../../src/lib/theme.ts', import.meta.url)
check('system resolves to whatever the device asks for', resolveTheme('system', true) === 'dark' && resolveTheme('system', false) === 'light')
check('light and dark are kept as asked, whatever the device says', resolveTheme('light', true) === 'light' && resolveTheme('dark', false) === 'dark')
const stored = (value) => ({ getItem: () => value })
check(
  'nothing stored, null storage, or an unknown value → system',
  readThemeMode(stored(null)) === 'system' && readThemeMode(null) === 'system' && readThemeMode(stored('blue')) === 'system',
)
check('each of the three modes is read back', THEME_MODES.length === 3 && THEME_MODES.every((m) => readThemeMode(stored(m)) === m && isThemeMode(m)))
check('only the three modes are modes', !isThemeMode('') && !isThemeMode(undefined) && !isThemeMode('System'))

section('rate limits: a 429 carries the provider’s Retry-After for the retry (header, or the delay its message names)')
{
  const { HttpError, rateLimitDelayMs, throwIfNotOk } = await tsImport('../../src/lib/http.ts', import.meta.url)
  const errOf = async (status, body, headers = {}) => {
    try {
      await throwIfNotOk(new Response(body, { status, headers }))
      return null
    } catch (e) {
      return e
    }
  }
  const viaHeader = await errOf(429, '{"error":{"message":"slow down"}}', { 'retry-after': '27' })
  check('Retry-After: 27 → 27 000 ms', viaHeader instanceof HttpError && viaHeader.retryAfterMs === 27_000, String(viaHeader?.retryAfterMs))
  const viaDate = await errOf(429, '', { 'retry-after': new Date(Date.now() + 40_000).toUTCString() })
  check('Retry-After as an HTTP date → the time until then (≈ 40 s)', viaDate.retryAfterMs > 30_000 && viaDate.retryAfterMs <= 40_000, String(viaDate.retryAfterMs))
  const viaMessage = await errOf(429, '{"error":{"message":"Rate limit of 15 requests per minute exceeded. Retry after 27 seconds."}}')
  check('no header → the delay named in the body ("Retry after 27 seconds")', viaMessage.retryAfterMs === 27_000, String(viaMessage?.retryAfterMs))
  check(
    'neither → no delay on the error, a 15 s default for the retry; capped at 2 min, floored at 250 ms',
    (await errOf(429, '{"error":{"message":"too many requests"}}')).retryAfterMs === undefined &&
      rateLimitDelayMs(new HttpError(429, '')) === 15_000 &&
      rateLimitDelayMs(new HttpError(429, '', undefined, 999_999)) === 120_000 &&
      rateLimitDelayMs(new HttpError(429, '', undefined, 10)) === 250,
  )
  const other = await errOf(500, 'boom', { 'retry-after': '5' })
  check('other statuses carry no retry delay', other.status === 500 && other.retryAfterMs === undefined)
}

console.log(`\n${passes} passed, ${failures} failed (unit)`)
process.exit(failures ? 1 : 0)
