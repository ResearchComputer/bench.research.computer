// CLI test: `npx tsx scripts/benchmark.ts` against the fake provider, publishing to the Worker with a
// publish token. Needs the `wrangler dev` + mock auth (and mock Hub) that `npm test` starts (BENCH_URL),
// and creates its own user/token. Also exercises config mode, the skip-when-secret-missing rule,
// publishing under a Hugging Face repository id, publish failure → non-zero exit.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(import.meta.url).split('/scripts/test/')[0])
const BASE = process.env.BENCH_URL ?? 'http://127.0.0.1:8787'
const MOCK = process.env.MOCK_URL ?? 'http://127.0.0.1:7070'
const RUN = Date.now().toString(36)
const EMAIL = `cli-${RUN}@example.com`

async function oauthSignInCookie({ sub, email, name }) {
  await fetch(`${MOCK}/__next-user`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sub, email, name, autoApprove: true }),
  })
  const jar = new Map()
  const store = (res) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...rest] = c.split(';')
      const idx = pair.indexOf('=')
      const k = pair.slice(0, idx).trim()
      if (rest.some((a) => /^\s*max-age="?0"?\s*$/i.test(a))) jar.delete(k)
      else jar.set(k, pair.slice(idx + 1))
    }
  }
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const loginRes = await fetch(`${BASE}/api/auth/login?returnTo=/`, { redirect: 'manual' })
  store(loginRes)
  const authRes = await fetch(loginRes.headers.get('location'), { redirect: 'manual' })
  const cbRes = await fetch(authRes.headers.get('location'), { redirect: 'manual', headers: { cookie: cookieHeader() } })
  store(cbRes)
  return { status: cbRes.status, cookie: cookieHeader() }
}

let failures = 0
let passes = 0
const check = (name, cond, detail = '') => {
  if (cond) {
    passes++
    console.log(`  ✓ ${name}`)
  } else {
    failures++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const section = (t) => console.log(`\n## ${t}`)

async function call(method, path, body, headers = {}, cookie = '') {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      origin: BASE,
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const setCookie = res.headers.getSetCookie?.() ?? []
  let json = null
  try {
    json = await res.json()
  } catch {
    /* not json */
  }
  return { status: res.status, json, cookie: setCookie.map((c) => c.split(';')[0]).join('; ') }
}

// --- fake provider ----------------------------------------------------------------------------------
const provider = spawn(process.execPath, [resolve(ROOT, 'scripts/test/fake-provider.mjs'), '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
const providerPort = await new Promise((resolvePort, reject) => {
  let buf = ''
  provider.stdout.on('data', (d) => {
    buf += d
    const m = /listening (\d+)/.exec(buf)
    if (m) resolvePort(Number(m[1]))
  })
  provider.on('exit', (code) => reject(new Error(`fake provider exited (${code})`)))
})
const PROVIDER = `http://127.0.0.1:${providerPort}/v1`

/** Runs the CLI; resolves { code, stdout, stderr }. */
function cli(args, env = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [resolve(ROOT, 'node_modules/.bin/tsx'), resolve(ROOT, 'scripts/benchmark.ts'), ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('exit', (code) => resolveRun({ code, stdout, stderr }))
  })
}

try {
  section('Setup: user + publish token via the API')
  const up = await oauthSignInCookie({ sub: `cli_${RUN}`, email: EMAIL, name: 'CLI Tester' })
  check('Ada AI OAuth sign-in → 302 with session cookie', up.status === 302 && up.cookie.includes('__Secure-brc.session='), `${up.status}`)
  const tok = await call('POST', '/api/tokens', { name: 'cli-test' }, {}, up.cookie)
  const token = tok.json?.secret ?? ''
  check('token created', tok.status === 201 && token.startsWith('brc_pub_'), `${tok.status}`)

  section('Single endpoint: measure → publish (the publish-token path)')
  const tmp = mkdtempSync(resolve(tmpdir(), 'brc-cli-'))
  const r1 = await cli(
    [
      '--endpoint',
      PROVIDER,
      '--model',
      'fake-glm',
      '--catalog-model',
      'glm-5-2',
      '--label',
      'CLI Test Provider',
      '--protocol',
      'openai',
      '--api-key-env',
      'none',
      '--reps',
      '2',
      '--publish',
      BASE,
      '--token-env',
      'CLI_TOKEN',
      '--json',
    ],
    { CLI_TOKEN: token },
  )
  let out = null
  try {
    out = JSON.parse(r1.stdout)
  } catch {
    /* leave null */
  }
  const ep = out?.endpoints?.[0]
  check('exit 0 and JSON on stdout', r1.code === 0 && out !== null, `${r1.code} ${r1.stderr.slice(0, 200)}`)
  check('client label names the CLI, platform and node', /^CLI · \w+ [\w()]+ · node \d+/.test(out?.client ?? ''), out?.client)
  check(
    'outcome ok with 4 samples (2 reps × 2 tasks)',
    ep?.status === 'ok' && ep?.result?.samples?.length === 4,
    JSON.stringify(ep?.result?.samples?.length),
  )
  check(
    'warm-up not recorded (rep 0 absent)',
    ep?.result?.samples?.every((s) => s.rep >= 1),
  )
  check(
    'TTFT and speed are positive and finite',
    ep?.result?.ttftMs > 0 && ep?.result?.tokensPerSec > 0 && Number.isFinite(ep?.result?.latencyMs),
    `${ep?.result?.ttftMs} / ${ep?.result?.tokensPerSec}`,
  )
  check(
    'output tokens from provider usage (not estimated)',
    ep?.result?.samples?.every((s) => s.outputTokens === (s.task === 'speed' ? 12 : 5)),
    JSON.stringify(ep?.result?.samples?.map((s) => s.outputTokens)),
  )
  check(
    'published: id returned, nothing replaced on first publish',
    typeof ep?.published?.id === 'string' && ep.published.id.length > 0 && ep.published.replaced.length === 0,
    JSON.stringify(ep?.published),
  )
  const hits = await (await fetch(`http://127.0.0.1:${providerPort}/__hits`)).json()
  check(
    'provider saw 5 requests (1 warm-up + 4 recorded), with an empty bearer key',
    hits.length === 5 && hits.every((h) => (h.authorization ?? '').trim() === 'Bearer'),
    `${hits.length} ${JSON.stringify(hits[0]?.authorization)}`,
  )
  const list = await call('GET', '/api/models/glm-5-2/results')
  const row = list.json?.results?.find((x) => x.id === ep?.published?.id)
  check(
    'row is public: label, host, provider model id, client label',
    row &&
      row.providerLabel === 'CLI Test Provider' &&
      row.baseUrlHost === `127.0.0.1:${providerPort}` &&
      row.providerModelId === 'fake-glm' &&
      row.client === out?.client,
    JSON.stringify(row && { l: row.providerLabel, h: row.baseUrlHost, m: row.providerModelId, c: row.client }),
  )
  check('anonymous visitor sees it as not theirs', row?.mine === false)
  section('Hugging Face repository id as --model → its page, no --catalog-model needed')
  // The CLI reads the site's registry (GET /api/models) when publishing; the model must have been added there.
  const rHf = await cli(
    [
      '--endpoint',
      PROVIDER,
      '--model',
      'Qwen/Qwen3-32B',
      '--label',
      'CLI Hub Publisher',
      '--protocol',
      'openai',
      '--api-key-env',
      'none',
      '--reps',
      '1',
      '--publish',
      BASE,
      '--token-env',
      'CLI_TOKEN',
      '--json',
    ],
    { CLI_TOKEN: token },
  )
  // Not on the site yet: with a token the CLI creates the page on the way (the Worker verifies the repository), then publishes.
  const epHf1 = JSON.parse(rHf.stdout)?.endpoints?.[0]
  const hfList1 = rHf.stdout ? await call('GET', '/api/models/qwen--qwen3-32b/results') : { json: null }
  check(
    'publishing to a public Hub id that is not on the site yet → the CLI creates its page with the token, then publishes',
    rHf.code === 0 &&
      epHf1?.catalogModelId === 'qwen--qwen3-32b' &&
      epHf1?.pageCreated === true &&
      hfList1.json?.results?.some((x) => x.id === epHf1?.published?.id && x.providerModelId === 'Qwen/Qwen3-32B') &&
      /model page qwen--qwen3-32b created/.test(rHf.stderr),
    `${rHf.code} ${JSON.stringify(epHf1?.published)} ${rHf.stderr.slice(0, 120)}`,
  )
  const added = await call('POST', '/api/models', { hfId: 'Qwen/Qwen3-32B' }, {}, up.cookie)
  check(
    'adding it again over the session API is idempotent → 200, created: false',
    added.status === 200 && added.json?.created === false && added.json?.model?.id === 'qwen--qwen3-32b',
    `${added.status} ${JSON.stringify(added.json?.model?.id)}`,
  )
  const rHf2 = await cli(
    [
      '--endpoint',
      PROVIDER,
      '--model',
      'Qwen/Qwen3-32B',
      '--label',
      'CLI Hub Publisher',
      '--protocol',
      'openai',
      '--api-key-env',
      'none',
      '--reps',
      '1',
      '--publish',
      BASE,
      '--token-env',
      'CLI_TOKEN',
      '--json',
    ],
    { CLI_TOKEN: token },
  )
  const epHf = JSON.parse(rHf2.stdout)?.endpoints?.[0]
  const hfList = rHf2.stdout ? await call('GET', '/api/models/qwen--qwen3-32b/results') : { json: null }
  check(
    'the same command again publishes to the same page without creating anything',
    rHf2.code === 0 &&
      epHf?.pageCreated !== true &&
      epHf?.catalogModelId === 'qwen--qwen3-32b' &&
      hfList.json?.results?.some((x) => x.id === epHf?.published?.id && x.providerModelId === 'Qwen/Qwen3-32B'),
    JSON.stringify(epHf?.published),
  )

  // What cannot be given a page from here: an id that is not on the site and not a Hub repository id, and a Hub id with no public repository.
  const rNoPage = await cli(
    ['--endpoint', PROVIDER, '--model', 'fake-glm', '--catalog-model', 'no-such-page', '--label', 'No page', '--protocol', 'openai', '--api-key-env', 'none', '--reps', '1', '--publish', BASE, '--token-env', 'CLI_TOKEN', '--json'],
    { CLI_TOKEN: token },
  )
  check(
    'a catalog id that is neither on the site nor a Hub repository id → exit 2 before anything runs, with the way out',
    rNoPage.code === 2 && /not on the site/.test(rNoPage.stderr) && /Hugging Face repository id/.test(rNoPage.stderr),
    `${rNoPage.code} ${rNoPage.stderr.slice(0, 160)}`,
  )
  const rGhost = await cli(
    ['--endpoint', PROVIDER, '--model', 'Test/DoesNotExist', '--label', 'CLI Ghost', '--protocol', 'openai', '--api-key-env', 'none', '--reps', '1', '--publish', BASE, '--token-env', 'CLI_TOKEN', '--json'],
    { CLI_TOKEN: token },
  )
  const epGhost = JSON.parse(rGhost.stdout)?.endpoints?.[0]
  check(
    'a Hub id with no public repository → the page is refused, that endpoint does not run, the reason is the site\'s',
    rGhost.code === 1 && epGhost?.status === 'error' && /model page not created: .*No public model named/.test(epGhost?.detail ?? '') && !epGhost?.published,
    `${rGhost.code} ${JSON.stringify(epGhost?.detail)}`,
  )

  section('Re-run replaces the earlier result for the same endpoint')
  const r2 = await cli(
    [
      '--endpoint',
      PROVIDER,
      '--model',
      'fake-glm',
      '--catalog-model',
      'glm-5-2',
      '--label',
      'CLI Test Provider',
      '--protocol',
      'openai',
      '--api-key-env',
      'none',
      '--reps',
      '1',
      '--publish',
      BASE,
      '--token-env',
      'CLI_TOKEN',
      '--json',
    ],
    { CLI_TOKEN: token },
  )
  const ep2 = JSON.parse(r2.stdout)?.endpoints?.[0]
  check(
    'second publish reports the first as replaced',
    r2.code === 0 && ep2?.published?.replaced?.includes(ep?.published?.id),
    JSON.stringify(ep2?.published),
  )
  const list2 = await call('GET', '/api/models/glm-5-2/results')
  check('exactly one CLI row remains', list2.json?.results?.filter((x) => x.providerLabel === 'CLI Test Provider').length === 1)
  const usage = await call('GET', '/api/me/usage', undefined, {}, up.cookie)
  const rows = usage.json?.usage ?? []
  const cliRow = rows.find((r) => r.providerLabel === 'CLI Test Provider' && r.modelId === 'glm-5-2')
  const pubRow = list2.json.results.find((x) => x.providerLabel === 'CLI Test Provider')
  check(
    'the token ledger counts CLI publishes: 2 runs (reps 2, then reps 1), output tokens = the published samples',
    cliRow?.runs === 2 &&
      cliRow.outputTokens > pubRow.samples.reduce((a, x) => a + x.outputTokens, 0) &&
      cliRow.promptTokens > 0 &&
      cliRow.providerModelId === 'fake-glm' &&
      cliRow.baseUrlHost === `127.0.0.1:${providerPort}`,
    JSON.stringify(cliRow),
  )
  check(
    'the Hub-id publish sits under its own row (two publishes: the one that created the page, then the re-run)',
    rows.some((r) => r.modelId === 'qwen--qwen3-32b' && r.runs === 2 && r.providerModelId === 'Qwen/Qwen3-32B'),
    JSON.stringify(rows),
  )
  const dash = await call('GET', '/api/me/results', undefined, {}, up.cookie)
  check(
    'dashboard results: both CLI publishes, marked mine',
    dash.json?.results?.filter((r) => r.providerLabel.startsWith('CLI ') && r.mine).length === 2,
    JSON.stringify(dash.json).slice(0, 200),
  )

  section('Human-readable mode')
  const r3 = await cli([
    '--endpoint',
    PROVIDER,
    '--model',
    'fake-glm',
    '--catalog-model',
    'glm-5-2',
    '--label',
    'CLI Test Provider',
    '--protocol',
    'openai',
    '--api-key-env',
    'none',
    '--reps',
    '1',
    '--no-warmup',
  ])
  check(
    'without --publish: measure only, exit 0, prints TTFT line',
    r3.code === 0 && /TTFT \d+ ms · [\d.]+ tok\/s · latency [\d.]+ s/.test(r3.stdout) && r3.stdout.includes('measure only'),
    r3.stdout.slice(0, 200),
  )

  section('Config mode: many endpoints, skip when a secret is missing')
  const cfg = resolve(tmp, 'bench.config.json')
  writeFileSync(
    cfg,
    JSON.stringify({
      reps: 1,
      endpoints: [
        {
          label: 'No secret set',
          protocol: 'openai',
          baseUrl: PROVIDER,
          modelId: 'fake-glm',
          catalogModelId: 'glm-5-2',
          apiKeyEnv: 'BRC_DEFINITELY_UNSET',
        },
        { label: 'CLI Test Provider', protocol: 'openai', baseUrl: PROVIDER, modelId: 'fake-glm', apiKeyEnv: 'none' }, // no catalogModelId and modelId is not a slug
      ],
    }),
  )
  const r4 = await cli(['--config', cfg, '--json'])
  check(
    'config with a non-slug modelId and no catalogModelId → exit 2 with a clear error',
    r4.code === 2 && /catalogModelId/.test(r4.stderr),
    `${r4.code} ${r4.stderr.slice(0, 120)}`,
  )
  writeFileSync(
    cfg,
    JSON.stringify({
      reps: 1,
      endpoints: [
        {
          label: 'No secret set',
          protocol: 'openai',
          baseUrl: PROVIDER,
          modelId: 'fake-glm',
          catalogModelId: 'glm-5-2',
          apiKeyEnv: 'BRC_DEFINITELY_UNSET',
        },
        {
          label: 'CLI Test Provider',
          protocol: 'openai',
          baseUrl: PROVIDER,
          modelId: 'fake-glm',
          catalogModelId: 'glm-5-2',
          apiKeyEnv: 'none',
        },
      ],
    }),
  )
  const r5 = await cli(['--config', cfg, '--json'])
  const eps = JSON.parse(r5.stdout)?.endpoints ?? []
  check(
    'missing secret → skipped, not a failure; exit 0',
    r5.code === 0 && eps[0]?.status === 'skipped' && eps[1]?.status === 'ok',
    `${r5.code} ${JSON.stringify(eps.map((e) => e.status))}`,
  )

  section('Failure paths → non-zero exit')
  const r6 = await cli(
    [
      '--endpoint',
      PROVIDER,
      '--model',
      'fake-glm',
      '--catalog-model',
      'glm-5-2',
      '--protocol',
      'openai',
      '--api-key-env',
      'none',
      '--reps',
      '1',
      '--publish',
      BASE,
      '--token-env',
      'CLI_TOKEN',
      '--json',
    ],
    { CLI_TOKEN: 'brc_pub_' + 'x'.repeat(43) },
  )
  const ep6 = JSON.parse(r6.stdout)?.endpoints?.[0]
  check(
    'invalid token → measured ok, publish error, exit 1',
    r6.code === 1 && ep6?.status === 'error' && /publish token invalid or revoked/.test(ep6?.detail ?? ''),
    JSON.stringify(ep6?.detail),
  )
  const r7 = await cli([
    '--endpoint',
    PROVIDER,
    '--model',
    'fake-glm',
    '--catalog-model',
    'glm-5-2',
    '--protocol',
    'openai',
    '--api-key-env',
    'none',
    '--reps',
    '1',
    '--publish',
    BASE,
  ])
  check('--publish without --token-env → exit 2', r7.code === 2 && /--token-env/.test(r7.stderr), `${r7.code}`)
  // A port that was bound a moment ago and is now closed → ECONNREFUSED (the fetch spec refuses several low "bad ports").
  const closedPort = await new Promise((r) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => r(p))
    })
  })
  const r8 = await cli([
    '--endpoint',
    `http://127.0.0.1:${closedPort}/v1`,
    '--model',
    'fake-glm',
    '--catalog-model',
    'glm-5-2',
    '--protocol',
    'openai',
    '--api-key-env',
    'none',
    '--reps',
    '1',
    '--no-warmup',
  ])
  check('unreachable endpoint → exit 1, error mentions the cause', r8.code === 1 && /ECONNREFUSED/.test(r8.stdout), r8.stdout.slice(0, 160))
  const r9 = await cli([
    '--endpoint',
    PROVIDER,
    '--model',
    'fake-glm',
    '--protocol',
    'openai',
    '--api-key-env',
    'none',
    '--reps',
    '1',
    '--no-warmup',
  ])
  check(
    'measure-only: a provider model id that is neither a site model nor a Hub id still needs --catalog-model',
    r9.code === 2 && /catalogModelId/.test(r9.stderr),
    `${r9.code} ${r9.stderr.slice(0, 120)}`,
  )
  const r10 = await cli([
    '--endpoint',
    PROVIDER,
    '--model',
    'Qwen/Qwen3-32B',
    '--protocol',
    'openai',
    '--api-key-env',
    'none',
    '--reps',
    '1',
    '--no-warmup',
  ])
  check('measure-only: a Hub id works without the site', r10.code === 0 && /TTFT \d+ ms/.test(r10.stdout), r10.stdout.slice(0, 120))
  rmSync(tmp, { recursive: true, force: true })

  section('A renamed Hub repository: the page is keyed by the canonical id, and the result follows it')
  const rRenamed = await cli(
    ['--endpoint', PROVIDER, '--model', 'fake-glm', '--label', 'CLI Renamed', '--protocol', 'openai', '--api-key-env', 'none', '--reps', '1', '--catalog-model', 'test--renamed', '--publish', BASE, '--token-env', 'CLI_TOKEN', '--json'],
    { CLI_TOKEN: token },
  )
  const epRenamed = JSON.parse(rRenamed.stdout)?.endpoints?.[0]
  const canonList = rRenamed.stdout ? await call('GET', '/api/models/test--canonical/results') : { json: null }
  check(
    'publishing to test--renamed → the site creates test--canonical (the Hub\'s id for it); the result lands there',
    rRenamed.code === 0 &&
      epRenamed?.pageCreated === true &&
      epRenamed?.catalogModelId === 'test--canonical' &&
      canonList.json?.results?.some((x) => x.id === epRenamed?.published?.id) &&
      /the Hub knows test\/renamed as Test\/Canonical/.test(rRenamed.stderr),
    `${rRenamed.code} ${JSON.stringify(epRenamed?.published)} ${rRenamed.stderr.slice(0, 120)}`,
  )

  section('Rate limits: a 429 is retried after Retry-After; --rpm paces the run')
// The fake provider answers the first two requests for "rate-limited" with 429 + Retry-After: 1, then serves.
const rRl = await cli([
  '--endpoint', PROVIDER, '--model', 'rate-limited', '--label', 'Rate limited', '--protocol', 'openai', '--api-key-env', 'none', '--reps', '1', '--catalog-model', 'glm-5-2',
])
check(
  'two 429s (Retry-After: 1) → each retried after 1 s, the retried request measured, run succeeds',
  rRl.code === 0 &&
    /rate limited \(429\) — retrying in 1 s \(attempt 1\/3\)/.test(rRl.stdout) &&
    /rate limited \(429\) — retrying in 1 s \(attempt 2\/3\)/.test(rRl.stdout) &&
    /TTFT \d+ ms/.test(rRl.stdout),
  `${rRl.code} ${rRl.stdout.slice(-220)}`,
)
const t0 = Date.now()
const rPace = await cli([
  '--endpoint', PROVIDER, '--model', 'fake-glm', '--label', 'Paced', '--protocol', 'openai', '--api-key-env', 'none', '--reps', '1', '--no-warmup', '--rpm', '30', '--catalog-model', 'glm-5-2',
])
const elapsed = Date.now() - t0
check(
  '--rpm 30 → request starts ≥ 2 s apart (two requests take ≥ 1.9 s), announced in the header',
  rPace.code === 0 && elapsed >= 1_900 && /paced to ≤ 30 requests\/min/.test(rPace.stdout),
  `${rPace.code} ${elapsed} ms`,
)
const rBadRpm = await cli(['--endpoint', PROVIDER, '--model', 'fake-glm', '--protocol', 'openai', '--api-key-env', 'none', '--catalog-model', 'glm-5-2', '--rpm', '0'])
check('--rpm outside 1–600 → exit 2 before anything runs', rBadRpm.code === 2 && /--rpm must be between/.test(rBadRpm.stderr), `${rBadRpm.code}`)

  const tmpPause = mkdtempSync(resolve(tmpdir(), 'brc-cli-pause-'))
  const cfgPause = resolve(tmpPause, 'pause.json')
  writeFileSync(
    cfgPause,
    JSON.stringify({
      reps: 1,
      warmup: false,
      pause: 2,
      endpoints: [
        { label: 'One', protocol: 'openai', baseUrl: PROVIDER, modelId: 'fake-glm', catalogModelId: 'glm-5-2', apiKeyEnv: 'none' },
        { label: 'Two', protocol: 'openai', baseUrl: PROVIDER, modelId: 'fake-glm', catalogModelId: 'glm-5-2', apiKeyEnv: 'none' },
      ],
    }),
  )
  const tPause = Date.now()
  const rPause = await cli(['--config', cfgPause, '--json'])
  const pauseElapsed = Date.now() - tPause
  check(
    '"pause" in a config → the second endpoint starts ≥ 2 s after the first finished, noted on stderr in --json mode',
    rPause.code === 0 && pauseElapsed >= 2_000 && /pausing 2 s before the next endpoint/.test(rPause.stderr) && JSON.parse(rPause.stdout).endpoints.length === 2,
    `${rPause.code} ${pauseElapsed} ms`,
  )
  const rBadPause = await cli(['--endpoint', PROVIDER, '--model', 'fake-glm', '--protocol', 'openai', '--api-key-env', 'none', '--catalog-model', 'glm-5-2', '--pause', '-1'])
  check('--pause outside 0–3600 → exit 2 before anything runs', rBadPause.code === 2 && /--pause must be between/.test(rBadPause.stderr), `${rBadPause.code}`)
  rmSync(tmpPause, { recursive: true, force: true })

} finally {
  provider.kill()
}


console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
