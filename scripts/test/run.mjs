// `npm test` — self-contained end-to-end verification, no Cloudflare or Ada AI account needed:
//
//   1. builds the React app
//   2. checks the bundle: no auth SDK or jose code anywhere in dist/assets (scripts/test/bundle.mjs)
//   3. starts the mock Ada AI OAuth server (scripts/mock-ada-oauth.mjs) on :7070
//   4. starts an isolated `wrangler dev` on :8787 from a scratch config in .wrangler/test/,
//      plus a fake OpenAI-compatible provider for the schedules and browser suites
//      (its own .dev.vars → can never reach real Ada AI or the real Hub; its own D1 state)
//   5. runs scripts/test/{bundle,unit,api,cli,schedules,ui,ui-run}.mjs, resetting state between suites
//
// The browser suites need Playwright:  npm i -D playwright && npx playwright install chromium
// Subset while iterating:  npm test -- --only=api,cli
import { execFileSync, spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const WRANGLER = resolve(ROOT, 'node_modules/.bin/wrangler')
const NODE = process.execPath
const PORT = 8787
const MOCK_PORT = 7070
const BENCH_URL = `http://127.0.0.1:${PORT}`
const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`
const STATE = resolve(ROOT, '.wrangler/test')
// The suites run against the fixture catalog (src/data/catalog.fixtures.ts): the build and the Worker compile it in.
process.env.BENCH_FIXTURES = '1'

const log = (msg) => console.log(`\n▶ ${msg}`)
/** `npm test -- --only=api,cli` — run a subset while iterating; the default is everything. */
const ONLY = (process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length) ?? '').split(',').filter(Boolean)
const children = []
let failed = false

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { cwd: ROOT, stdio: opts.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], encoding: 'utf8', ...opts })

async function waitFor(url, ms, what) {
  const until = Date.now() + ms
  let lastErr = ''
  while (Date.now() < until) {
    try {
      const res = await fetch(url, { headers: { connection: 'close' } })
      if (res.ok) return
      lastErr = `HTTP ${res.status}`
    } catch (err) {
      lastErr = err.cause?.code ?? err.message
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`${what} did not become ready at ${url} (${lastErr})`)
}

async function start(name, cmd, args, cwd) {
  const port = name === 'mock' ? MOCK_PORT : PORT
  if (await portInUse(port)) throw new Error(`port ${port} is already in use — stop that process (or run: ss -ltnp | grep :${port}) and retry`)
  const out = openSync(resolve(STATE, `${name}.log`), 'w')
  const child = spawn(cmd, args, { cwd, stdio: ['ignore', out, out], env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' } })
  children.push(child)
  return child
}

function stopChildren() {
  for (const c of children.reverse()) {
    try {
      c.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
}

function portInUse(port) {
  return new Promise((resolveUsed) => {
    const s = createConnection({ port, host: '127.0.0.1' })
    s.once('connect', () => {
      s.destroy()
      resolveUsed(true)
    })
    s.once('error', () => resolveUsed(false))
  })
}

process.on('SIGINT', () => {
  stopChildren()
  process.exit(130)
})

/** Fake OpenAI-compatible provider for the schedules + browser suites (scripts/test/fake-provider.mjs); resolves its port. */
function startFakeProvider() {
  return new Promise((resolveStarted, reject) => {
    const child = spawn(NODE, [resolve(ROOT, 'scripts/test/fake-provider.mjs'), '0'], { stdio: ['ignore', 'pipe', 'inherit'] })
    children.push(child)
    let buf = ''
    child.stdout.on('data', (d) => {
      buf += d
      const m = /listening (\d+)/.exec(buf)
      if (m) resolveStarted(Number(m[1]))
    })
    child.on('exit', (code) => reject(new Error(`fake provider exited (${code})`)))
    child.on('error', reject)
  })
}

function writeScratchConfig() {
  rmSync(STATE, { recursive: true, force: true })
  mkdirSync(STATE, { recursive: true })
  const prod = JSON.parse(readFileSync(resolve(ROOT, 'wrangler.json'), 'utf8'))
  // Same shape as production (incl. the custom domain, which changes how `wrangler dev` rewrites
  // Host/Origin) but with absolute paths and scratch D1 state, run from its own directory.
  const config = {
    name: `${prod.name}-test`,
    main: resolve(ROOT, prod.main),
    compatibility_date: prod.compatibility_date,
    assets: { ...prod.assets, directory: resolve(ROOT, prod.assets.directory) },
    d1_databases: prod.d1_databases.map((db) => ({ ...db, database_id: '00000000-0000-0000-0000-000000000000', migrations_dir: resolve(ROOT, db.migrations_dir) })),
    routes: prod.routes,
    // A fixed test key so scheduled endpoints can be stored (production gets its own from scripts/deploy.mjs).
    vars: { BENCH_ENCRYPTION_KEY: Buffer.from('0123456789abcdef0123456789abcdef').toString('base64') },
    dev: { port: PORT },
  }
  writeFileSync(resolve(STATE, 'wrangler.json'), JSON.stringify(config, null, 2))
  writeFileSync(
    resolve(STATE, '.dev.vars'),
    [
      'ADA_AI_CLIENT_ID=ada_test_client',
      'ADA_AI_CLIENT_SECRET=ada_test_secret_0123456789abcdef',
      `ADA_AI_CALLBACK=${BENCH_URL}/oauth/callback`,
      `ADA_AI_AUTHORIZE_URL=${MOCK_URL}/oauth/authorize`,
      `ADA_AI_API_BASE_URL=${MOCK_URL}`,
      'AUTH_SESSION_SECRET=test-only-session-secret-0123456789abcdef0123456789abcdef',
      `HF_API_BASE_URL=${MOCK_URL}/hf`,
      '',
    ].join('\n'),
  )
}

function wranglerLocal(args) {
  return run(WRANGLER, [...args, '--local', '--persist-to', resolve(STATE, 'd1')], { cwd: STATE })
}

async function resetState() {
  // Fresh connection each time: a pooled keep-alive socket can be closed by the server mid-idle
  // ("fetch failed"), which is harmless for housekeeping calls — so retry once too.
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${MOCK_URL}/__reset`, { method: 'POST', headers: { connection: 'close' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      break
    } catch (err) {
      if (attempt > 0) throw new Error(`mock auth server unreachable at ${MOCK_URL}: ${err.message}`)
      await new Promise((r) => setTimeout(r, 300))
    }
  }
  wranglerLocal(['d1', 'execute', 'bench-results', '--command', 'DELETE FROM schedule_runs; DELETE FROM schedules; DELETE FROM results; DELETE FROM publish_events; DELETE FROM publish_tokens; DELETE FROM models'])
}

async function runSuite(name, { reset = true } = {}) {
  if (ONLY.length && !ONLY.includes(name)) {
    log(`suite: ${name} — skipped (--only=${ONLY.join(',')})`)
    return true
  }
  if (reset) await resetState()
  log(`suite: ${name}`)
  try {
    run(NODE, [resolve(ROOT, 'scripts/test', `${name}.mjs`)], {
      inherit: true,
      env: { ...process.env, BENCH_URL, MOCK_URL, FAKE_PROVIDER_URL: fakeProviderUrl },
    })
    return true
  } catch {
    failed = true
    return false
  }
}

/** Base URL of the shared fake provider (set when the schedules / browser suites are going to run). */
let fakeProviderUrl = ''

let hasPlaywright = true
try {
  await import('playwright')
} catch {
  hasPlaywright = false
}

try {
  log('build')
  run('npm', ['run', 'build'], { inherit: true, shell: process.platform === 'win32' })
  await runSuite('bundle', { reset: false })
  await runSuite('unit', { reset: false })

  const runsSchedules = !ONLY.length || ONLY.includes('schedules')
  const runsBrowser = !ONLY.length || ONLY.includes('ui') || ONLY.includes('ui-run')
  if (runsSchedules || runsBrowser) {
    const port = await startFakeProvider()
    fakeProviderUrl = `http://127.0.0.1:${port}`
  }
  writeScratchConfig()
  log('apply D1 migrations to the scratch database')
  wranglerLocal(['d1', 'migrations', 'apply', 'bench-results'])

  log(`start mock Ada AI OAuth on :${MOCK_PORT}`)
  await start('mock', NODE, [resolve(ROOT, 'scripts/mock-ada-oauth.mjs')], ROOT)
  await waitFor(`${MOCK_URL}/__log`, 10_000, 'mock auth server')

  log(`start wrangler dev on :${PORT}`)
  await start(
    'wrangler',
    WRANGLER,
    ['dev', '--config', resolve(STATE, 'wrangler.json'), '--port', String(PORT), '--persist-to', resolve(STATE, 'd1'), '--define', '__BENCH_FIXTURES__:true'],
    STATE,
  )
  await waitFor(`${BENCH_URL}/api/health`, 60_000, 'wrangler dev')
  const health = await (await fetch(`${BENCH_URL}/api/health`, { headers: { connection: 'close' } })).json()
  if (!health.authConfigured) throw new Error('Worker started without auth configuration (check .dev.vars in .wrangler/test)')

  await runSuite('api')
  await runSuite('cli')
  if (runsSchedules) await runSuite('schedules')
  if (hasPlaywright) {
    await runSuite('ui')
    await runSuite('ui-run')
  } else {
    log('Playwright not installed — skipping browser suites (npm i -D playwright && npx playwright install chromium)')
  }
} catch (err) {
  failed = true
  console.error(`\n✗ ${err.message}`)
  for (const f of ['wrangler.log', 'mock.log']) {
    const p = resolve(STATE, f)
    if (existsSync(p)) console.error(`\n--- tail of ${p} ---\n${readFileSync(p, 'utf8').split('\n').slice(-25).join('\n')}`)
  }
} finally {
  stopChildren()
}

console.log(failed ? '\n✗ tests failed (logs in .wrangler/test/)' : '\n✓ all suites passed')
process.exit(failed ? 1 : 0)
