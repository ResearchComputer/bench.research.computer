// `npm run deploy` — idempotent deploy of bench.research.computer to Cloudflare:
//
//   preflight (auth)  →  create the D1 database if needed (patches wrangler.json)  →  remote migrations
//   →  build  →  wrangler deploy (Worker + static assets + custom domain)  →  secrets  →  health check
//
// Secrets: Ada AI OAuth values (ADA_AI_CLIENT_ID, ADA_AI_CLIENT_SECRET, optional ADA_AI_CALLBACK) come from
// .dev.vars / deploy.env / the process env (in increasing precedence). AUTH_SESSION_SECRET (signs session & OAuth
// state cookies) and BENCH_ENCRYPTION_KEY (encrypts the API keys of users' scheduled endpoints at rest) are
// generated here on first deploy when missing and never overwritten if already set (unless AUTH_SESSION_SECRET is
// explicitly provided locally).
//
// Prerequisites
//   • Cloudflare: `npm run cf:login` (interactive) or export CLOUDFLARE_API_TOKEN (with Workers Scripts:Edit,
//     D1:Edit, Workers Routes:Edit / Zone:Edit for research.computer). The zone must be in your account.
//   • Ada AI OAuth: an OAuth app registered at https://docs.ada.ai/docs/oauth-apps with callback
//     https://bench.research.computer/oauth/callback. Put ADA_AI_CLIENT_ID, ADA_AI_CLIENT_SECRET and
//     (optionally) ADA_AI_CALLBACK in deploy.env (or .dev.vars / process.env).
//     If they are absent the site still deploys; sign-in is disabled until you add them and re-run deploy.
//
// Flags:  --dry-run   print the plan without changing anything      --no-secrets   do not touch Worker secrets
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WRANGLER = process.env.WRANGLER_BIN ?? resolve(ROOT, 'node_modules/.bin/wrangler')  // override for testing
const CONFIG_PATH = resolve(ROOT, 'wrangler.json')
const DRY = process.argv.includes('--dry-run')
const NO_SECRETS = process.argv.includes('--no-secrets')
const PLACEHOLDER_ID = '00000000-0000-0000-0000-000000000000'
const OAUTH_SECRETS = ['ADA_AI_CLIENT_ID', 'ADA_AI_CLIENT_SECRET']
const OPTIONAL_OAUTH_SECRETS = ['ADA_AI_CALLBACK']
const SESSION_SECRET = 'AUTH_SESSION_SECRET'
/** Set once, never rotated by this script (see worker/secretbox.ts). */
const ENCRYPTION_KEY_SECRET = 'BENCH_ENCRYPTION_KEY'

const ENV = { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' }
// Production never carries the suites' fixture catalog (src/data/catalog.fixtures.ts): Vite compiles it in only
// when BENCH_FIXTURES=1, wrangler only when its `define` is true (wrangler.json says false). Both checked below.
delete ENV.BENCH_FIXTURES
/** Strings that exist only in the fixtures; their presence in a bundle means the flag was on. */
const FIXTURE_MARKERS = ['GLM-5.2-Air', 'ref-glm52-zai']
function assertNoFixtures(where, files) {
  const leaked = files.filter((f) => FIXTURE_MARKERS.some((marker) => readFileSync(f, 'utf8').includes(marker)))
  if (leaked.length > 0) {
    die(
      `the test fixtures (src/data/catalog.fixtures.ts) are compiled into ${where}:\n  ${leaked.map((f) => f.replace(ROOT + '/', '')).join('\n  ')}\n` +
        'A production build must keep the flag off: BENCH_FIXTURES unset (Vite) and "__BENCH_FIXTURES__": "false" (wrangler.json).',
    )
  }
  console.log(`  test fixtures absent from ${where} (${files.length} file${files.length === 1 ? '' : 's'} checked)`)
}
const step = (msg) => console.log(`\n▶ ${msg}`)
const die = (msg) => {
  console.error(`\n✗ ${msg}`)
  process.exit(1)
}

function wrangler(args, opts = {}) {
  return execFileSync(WRANGLER, args, { cwd: ROOT, env: ENV, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts })
}

/** KEY=VALUE lines from an env file (comments and blanks ignored). */
function readEnvFile(filename) {
  const file = resolve(ROOT, filename)
  const out = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
  return out
}

/** Names of the Worker's secrets; [] when the Worker does not exist yet (first deploy / dry run). */
function listSecrets() {
  try {
    return JSON.parse(wrangler(['secret', 'list'])).map((s) => s.name)
  } catch (err) {
    if (/not found/i.test(`${err.stdout ?? ''}${err.stderr ?? ''}`)) return []
    throw err
  }
}

function localSecrets() {
  // Precedence: .dev.vars < deploy.env < process.env
  const merged = { ...readEnvFile('.dev.vars'), ...readEnvFile('deploy.env') }
  const keys = [...OAUTH_SECRETS, ...OPTIONAL_OAUTH_SECRETS, SESSION_SECRET, 'ADA_AI_AUTHORIZE_URL', 'ADA_AI_API_BASE_URL']
  return Object.fromEntries(keys.map((k) => [k, process.env[k] ?? merged[k]]))
}

function isLocalUrl(url) {
  return /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(url ?? '')
}

function validateSecrets(secrets) {
  const problems = []
  const clientId = secrets.ADA_AI_CLIENT_ID
  if (clientId && /your-ada-ai|REPLACE/i.test(clientId)) problems.push('ADA_AI_CLIENT_ID is still the example value')
  const clientSecret = secrets.ADA_AI_CLIENT_SECRET
  if (clientSecret && /your-ada-ai|REPLACE/i.test(clientSecret)) problems.push('ADA_AI_CLIENT_SECRET is still the example value')
  const callback = secrets.ADA_AI_CALLBACK
  if (callback && !/^https:\/\/[^\s]+/.test(callback)) problems.push('ADA_AI_CALLBACK should be an https:// URL (e.g. https://bench.research.computer/oauth/callback)')
  const sessionSecret = secrets[SESSION_SECRET]
  if (sessionSecret && sessionSecret.length < 32) problems.push(`${SESSION_SECRET} must be at least 32 characters (openssl rand -base64 32)`)
  if (sessionSecret && /replace-with/i.test(sessionSecret)) problems.push(`${SESSION_SECRET} is still the example value`)
  return problems
}

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
const d1 = config.d1_databases?.[0]
if (!d1) die('wrangler.json has no d1_databases entry')
const customDomain = config.routes?.find((r) => r.custom_domain)?.pattern
if (!customDomain) die('wrangler.json has no custom_domain route')

// 1. Preflight ------------------------------------------------------------------------
step('preflight: Cloudflare authentication')
try {
  const who = wrangler(['whoami'])
  const account = /│\s*([^│]+?)\s*│\s*[0-9a-f]{32}\s*│/i.exec(who)?.[1] ?? /logged in as (\S+)/.exec(who)?.[1]
  console.log(`  logged in${account ? ` as ${account}` : ''}`)
} catch {
  die('not logged in to Cloudflare. Run `npm run cf:login` in an interactive terminal, or export CLOUDFLARE_API_TOKEN.')
}

// --no-secrets: the local values are not used, so they are not validated either. Values pointing at a local mock
// are the normal dev setup, not an error: nothing is uploaded and the Worker keeps whatever it has.
const secrets = NO_SECRETS ? {} : localSecrets()
const localMock =
  isLocalUrl(secrets.ADA_AI_AUTHORIZE_URL) || isLocalUrl(secrets.ADA_AI_API_BASE_URL) || isLocalUrl(secrets.ADA_AI_CALLBACK)
const problems = validateSecrets(secrets)
if (problems.length && !localMock) die(`invalid auth values (from env, deploy.env, or .dev.vars):\n  - ${problems.join('\n  - ')}`)
if (localMock) console.log('  local Ada AI OAuth mock detected — not uploaded; the Worker keeps whatever OAuth secrets it has')
const haveAllOAuthSecrets = OAUTH_SECRETS.every((k) => secrets[k])
if (!haveAllOAuthSecrets && !NO_SECRETS && !localMock) {
  console.log('  no local Ada AI OAuth values — deploying without them (sign-in stays disabled until you add them and re-run)')
}

// 2. D1 database -----------------------------------------------------------------------
step(`D1 database "${d1.database_name}"`)
if (d1.database_id === PLACEHOLDER_ID) {
  if (DRY) {
    console.log('  would create the database and write its id into wrangler.json')
  } else {
    let out
    try {
      out = wrangler(['d1', 'create', d1.database_name])
    } catch (err) {
      if (/already exists/i.test(`${err.stdout}${err.stderr}`)) die('a D1 database with this name already exists but is not referenced in wrangler.json. Run `wrangler d1 list`, then put its uuid under d1_databases[0].database_id.')
      throw err
    }
    const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(out)?.[0]
    if (!id) die(`could not read the new database id from:\n${out}`)
    const text = readFileSync(CONFIG_PATH, 'utf8')
    writeFileSync(CONFIG_PATH, text.replace(PLACEHOLDER_ID, id))
    console.log(`  created ${id} → written to wrangler.json`)
  }
} else {
  console.log(`  exists (${d1.database_id})`)
}

// 3. Migrations -------------------------------------------------------------------------
step('apply D1 migrations (remote)')
if (DRY) console.log('  skipped')
else console.log(wrangler(['d1', 'migrations', 'apply', d1.database_name, '--remote']).trim())

// 4. Build + deploy ---------------------------------------------------------------------
step('build the React app')
if (!DRY) console.log(execFileSync('npm', ['run', 'build'], { cwd: ROOT, env: ENV, encoding: 'utf8', shell: process.platform === 'win32' }).trim().split('\n').slice(-2).join('\n'))
// The fixtures must not have reached the client bundle either (see assertNoFixtures above).
if (!DRY) assertNoFixtures('the React bundle (dist/assets)', readdirSync(resolve(ROOT, 'dist/assets')).filter((f) => f.endsWith('.js')).map((f) => resolve(ROOT, 'dist/assets', f)))

step(`deploy Worker + assets + custom domain ${customDomain}`)
if (DRY) console.log('  skipped')
else {
  // The Worker bundle first, written to a scratch directory by a dry run: the fixtures must not be in it either.
  const outdir = mkdtempSync(resolve(tmpdir(), 'bench-worker-'))
  try {
    wrangler(['deploy', '--dry-run', '--outdir', outdir], { stdio: ['ignore', 'pipe', 'pipe'] })
    assertNoFixtures('the Worker bundle', readdirSync(outdir).filter((f) => f.endsWith('.js')).map((f) => resolve(outdir, f)))
  } finally {
    rmSync(outdir, { recursive: true, force: true })
  }
  try {
    console.log(wrangler(['deploy'], { stdio: ['ignore', 'pipe', 'pipe'] }).trim())
  } catch (err) {
    const text = `${err.stdout ?? ''}${err.stderr ?? ''}`
    if (/custom domain|zone|not found|1003|9109|5100/i.test(text)) {
      die(`deploy failed while wiring the custom domain. Make sure the zone "${customDomain.split('.').slice(-2).join('.')}" is in this Cloudflare account.\n\n${text.trim()}`)
    }
    die(`deploy failed:\n${text.trim()}`)
  }
}

// 5. Secrets ----------------------------------------------------------------------------
if (NO_SECRETS) {
  step('secrets: skipped (--no-secrets)')
} else if (!haveAllOAuthSecrets || localMock) {
  step(
    localMock
      ? 'secrets: local mock detected — leaving Worker OAuth secrets as they are'
      : 'secrets: none provided locally — leaving Worker OAuth secrets as they are',
  )
} else {
  step('secrets')
  const listed = listSecrets()
  const toSet = [...OAUTH_SECRETS, ...OPTIONAL_OAUTH_SECRETS.filter((k) => secrets[k])]
  for (const name of toSet) {
    if (DRY) {
      console.log(`  would set ${name}${listed.includes(name) ? ' (overwrite)' : ''}`)
      continue
    }
    const put = spawnSync(WRANGLER, ['secret', 'put', name], { cwd: ROOT, env: ENV, input: secrets[name], encoding: 'utf8' })
    if (put.status !== 0) die(`could not set ${name}:\n${put.stdout}${put.stderr}`)
    console.log(`  ${name} ${listed.includes(name) ? 'updated' : 'set'}`)
  }
}

// 5a. Session signing secret (JWT cookies + HMAC user tags) ------------------------------
if (NO_SECRETS) {
  step(`${SESSION_SECRET}: skipped (--no-secrets)`)
} else {
  step(SESSION_SECRET)
  const listed = listSecrets()
  if (secrets[SESSION_SECRET] && !localMock) {
    if (DRY) {
      console.log(`  would set ${SESSION_SECRET}${listed.includes(SESSION_SECRET) ? ' (overwrite)' : ''}`)
    } else {
      const put = spawnSync(WRANGLER, ['secret', 'put', SESSION_SECRET], { cwd: ROOT, env: ENV, input: secrets[SESSION_SECRET], encoding: 'utf8' })
      if (put.status !== 0) die(`could not set ${SESSION_SECRET}:\n${put.stdout}${put.stderr}`)
      console.log(`  ${SESSION_SECRET} ${listed.includes(SESSION_SECRET) ? 'updated' : 'set'}`)
    }
  } else if (listed.includes(SESSION_SECRET)) {
    console.log('  already set on the Worker — kept')
  } else if (DRY) {
    console.log('  would generate 32 random bytes and set it (signs session and OAuth state cookies)')
  } else {
    const key = randomBytes(32).toString('base64')
    const put = spawnSync(WRANGLER, ['secret', 'put', SESSION_SECRET], { cwd: ROOT, env: ENV, input: key, encoding: 'utf8' })
    if (put.status !== 0) die(`could not set ${SESSION_SECRET}:\n${put.stdout}${put.stderr}`)
    console.log('  generated and set — session signing is now configured')
  }
}

// 5b. Encryption key for stored endpoint keys (user schedules) ---------------------------
if (NO_SECRETS) {
  step(`${ENCRYPTION_KEY_SECRET}: skipped (--no-secrets)`)
} else {
  step(ENCRYPTION_KEY_SECRET)
  const listed = listSecrets()
  if (listed.includes(ENCRYPTION_KEY_SECRET)) {
    console.log('  already set on the Worker — kept')
  } else if (DRY) {
    console.log('  would generate 32 random bytes and set it (enables scheduled runs that store endpoint keys)')
  } else {
    const key = randomBytes(32).toString('base64')
    const put = spawnSync(WRANGLER, ['secret', 'put', ENCRYPTION_KEY_SECRET], { cwd: ROOT, env: ENV, input: key, encoding: 'utf8' })
    if (put.status !== 0) die(`could not set ${ENCRYPTION_KEY_SECRET}:\n${put.stdout}${put.stderr}`)
    console.log('  generated and set — scheduled runs can now store endpoint keys')
  }
}

// 6. Verify -----------------------------------------------------------------------------
step('verify')
const url = `https://${customDomain}/api/health`
if (DRY) {
  console.log(`  would fetch ${url}`)
} else {
  try {
    const res = await fetch(url, { headers: { 'cache-control': 'no-cache' } })
    const health = await res.json()
    console.log(`  ${url} → HTTP ${res.status} ${JSON.stringify(health)}`)
    if (!health.ok) die('the Worker answered but reported a problem (see above)')
    if (health.schedulesConfigured === false) {
      console.log(`  ⚠ schedulesConfigured=false — ${ENCRYPTION_KEY_SECRET} is missing on the Worker; run \`npm run deploy\` to set it.`)
    }
    if (!health.authConfigured) {
      console.log(`
  ⚠ authConfigured=false — ADA_AI_CLIENT_ID / ADA_AI_CLIENT_SECRET / ${SESSION_SECRET} are not set on the Worker.
    Add them to deploy.env or .dev.vars (see .dev.vars.example) and run \`npm run deploy\` again.`)
    }
  } catch (err) {
    console.log(`  could not reach ${url} yet (${err.message}). A new custom domain can take a minute to issue its certificate; check https://${customDomain}/api/health in a moment.`)
  }
}

if (DRY) {
  console.log('\n✓ dry run complete — nothing was changed. Run `npm run deploy` to apply.')
  process.exit(0)
}

console.log(`
✓ deployed → https://${customDomain}

Next, confirm in your Ada AI OAuth app settings:
  • Allowed redirect URI: https://${customDomain}/oauth/callback
  • Scope: identity:read
`)
