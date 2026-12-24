// Schedules / automations test — three layers, normally run by `npm test` (standalone: node scripts/test/schedules.mjs,
// expects `wrangler dev` at BENCH_URL — started by run.mjs with BENCH_ENCRYPTION_KEY and the mock Neon Auth it runs — and
// FAKE_PROVIDER_URL for the live-run part):
//   1. src/lib/schedule.ts (cron parsing, planning, limits) and worker/secretbox.ts (encryption at rest) via tsx — no network
//   2. the HTTP API: consent, validation, ownership, the per-user limit, share ↔ private
//   3. the real scheduler tick through /cdn-cgi/local/scheduled: the stored key is decrypted and actually sent
//      to the provider, results land in D1 with the schedule's visibility, private rows stay invisible to others
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tsImport } from 'tsx/esm/api'

// tsImport (rather than a plain import) so Node resolves TypeScript with extension-less paths, like the CLI does.
const { parseCron, validateCron, nextCronRun, cronMatches, describeCron, maxRunsPerDay, presetCron, fmtInZone } = await tsImport(
  '../../src/lib/schedule.ts',
  import.meta.url,
)
const { openBox, keyMaterial, encryptionConfigured } = await tsImport('../../worker/secretbox.ts', import.meta.url)

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const STATE = resolve(ROOT, '.wrangler/test')
const WRANGLER = resolve(ROOT, 'node_modules/.bin/wrangler')
const BASE = process.env.BENCH_URL ?? 'http://127.0.0.1:8787'
const MOCK = process.env.MOCK_URL ?? 'http://127.0.0.1:7070'
const PROVIDER = process.env.FAKE_PROVIDER_URL ?? ''
const MODEL = 'glm-5-2'
const SCHEDULER_CRON = '*/15 * * * *'
const KEY = 'sk-schedules-test-1234'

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
const T = (s) => Date.parse(s)

// --- 1a. cron library (no network) -----------------------------------------------------------------
section('parseCron')
const ok = (raw) => parseCron(raw).ok
check(
  '5 fields with ranges, lists and steps parse',
  ['0 6 * * 1', '0 */6 * * *', '30 8-17/2 * * 1-5', '0 0 1,15 * *', '5/15 * * * *', '0 0 29 2 *'].every(ok),
)
check(
  'shorthand rejects: wrong field count, names, L/W/#, out of range, step 0',
  [
    '',
    '0 6 * * * extra',
    '0 6 * *',
    '0 6 * * mon',
    '0 6 * * L',
    '0 6 * * 1#2',
    '60 * * * *',
    '0 24 * * *',
    '0 0 0 * *',
    '*/0 * * * *',
    '5-1 * * * *',
  ].every((raw) => !ok(raw)),
)
check('error names the offending field', /hour/.test(parseCron('0 25 * * *').error) && /day of week/.test(parseCron('0 0 * * 9').error))
const sun = parseCron('0 6 * * 7')
check(
  '7 in day-of-week is Sunday (folded into 0)',
  sun.ok && sun.expr.dow[0] && sun.expr.dow[7] && sun.expr.dow.filter(Boolean).length === 2,
)
const steps = parseCron('5-20/6 * * * *')
check('a-b/n steps from a to b', steps.ok && [5, 11, 17].every((m) => steps.expr.minute[m]) && !steps.expr.minute[23])
const fromN = parseCron('5/15 * * * *')
check(
  'a/n runs from a to the end of the field',
  fromN.ok && [5, 20, 35, 50].every((m) => fromN.expr.minute[m]) && fromN.expr.minute.filter(Boolean).length === 4,
)
const normalised = parseCron('  0   6  *  *  1 ')
check('whitespace is normalised in .raw', normalised.ok && normalised.expr.raw === '0 6 * * 1')

section('nextCronRun / cronMatches')
const FROM = T('2026-01-15T10:17:30Z') // a Thursday
const next = (raw, from = FROM) => {
  const p = parseCron(raw)
  return p.ok ? nextCronRun(p.expr, from) : null
}
check('hourly → the next full hour', next('0 * * * *') === T('2026-01-15T11:00:00Z'))
check('every 6 h → 12:00', next('0 */6 * * *') === T('2026-01-15T12:00:00Z'))
check('daily 06:00 → tomorrow', next('0 6 * * *') === T('2026-01-16T06:00:00Z'))
check('weekly Monday → the 19th', next('0 6 * * 1') === T('2026-01-19T06:00:00Z'))
check(
  'strictly after "from" (a slot that has just started is not returned)',
  next('17 * * * *', T('2026-01-15T10:17:00Z')) === T('2026-01-15T11:17:00Z'),
)
check('day 1 of the month', next('0 0 1 * *') === T('2026-02-01T00:00:00Z'))
check('Feb 29 only exists in leap years', next('0 0 29 2 *') === T('2028-02-29T00:00:00Z'))
check('Feb 30 never matches → null', next('0 0 30 2 *') === null)
check('dom OR dow when both are restricted (1st or Monday)', next('0 0 1 * 1') === T('2026-01-19T00:00:00Z'))
check(
  'cronMatches',
  cronMatches(parseCron('*/17 * * * *').expr, FROM) &&
    !cronMatches(parseCron('0 * * * *').expr, FROM) &&
    cronMatches(parseCron('0 6 * * 1').expr, T('2026-01-19T06:00:00Z')),
)

section('site rules: validateCron')
check('every 30 minutes is the finest allowed', validateCron('*/30 * * * *').ok && maxRunsPerDay(parseCron('*/30 * * * *').expr) === 48)
check(
  'every 15 minutes is refused with the limit in the message',
  !validateCron('*/15 * * * *').ok && /48 runs per day/.test(validateCron('*/15 * * * *').error),
)
check(
  'runs per day: hourly 24, twice a month 2, weekdays 5, "0 0 1,15 * *" 2',
  [24, 5, 2].every((n, i) => maxRunsPerDay(parseCron(['0 * * * *', '0 6 * * 1-5', '0 0 1,15 * *'][i]).expr) === n),
)
check('a never-matching expression is refused', !validateCron('0 0 30 2 *').ok && /never matches/.test(validateCron('0 0 30 2 *').error))
check(
  'too long / empty / garbage → errors, not throws',
  ['', 'x'.repeat(200), 'nope'].every((raw) => !validateCron(raw).ok),
)

section('describeCron / presets / local time')
check(
  'descriptions',
  [
    ['0 * * * *', 'Hourly at :00'],
    ['0 */6 * * *', 'Every 6 hours (at 00 past)'],
    ['0 6 * * *', 'Daily at 06:00 UTC'],
    ['0 6 * * 1', 'Mondays at 06:00 UTC'],
    ['0 6 * * 7', 'Sundays at 06:00 UTC'],
    ['*/30 * * * *', 'Every 30 minutes'],
    ['0 0 1 * *', 'Monthly on day 1 at 00:00 UTC'],
  ].every(([raw, text]) => describeCron(raw) === text),
  describeCron('0 6 * * 7'),
)
check(
  'falls back to the raw expression for anything else',
  describeCron('30 8-17/2 * * 1-5') === 'Cron “30 8-17/2 * * 1-5” (UTC)' && describeCron('garbage') === 'garbage',
)
check(
  'presetCron',
  presetCron('hourly') === '0 * * * *' &&
    presetCron('every6h') === '0 */6 * * *' &&
    presetCron('daily', { hour: 9 }) === '0 9 * * *' &&
    presetCron('weekly', { hour: 6, weekday: 0 }) === '0 6 * * 0',
)
check(
  'presetCron clamps out-of-range values',
  presetCron('daily', { hour: 99 }) === '0 23 * * *' && presetCron('weekly', { weekday: 9 }) === '0 6 * * 6',
)
check(
  'fmtInZone renders a wall time in a zone and falls back to UTC',
  fmtInZone(T('2026-01-15T06:00:00Z'), 'Europe/Berlin') === '07:00' &&
    fmtInZone(T('2026-01-15T06:00:00Z'), 'Mars/Olympus') === '06:00' &&
    fmtInZone(T('2026-01-15T06:00:00Z'), null, { weekday: true }) === 'Thu 06:00',
)

// --- 1b. encryption at rest (no network) -----------------------------------------------------------
section('secretbox')
// keyMaterial normalises the secret to bytes; openBox then hashes those bytes into the AES-256 key.
const B64 = (bytes) => Buffer.from(bytes).toString('base64')
check(
  'keyMaterial: base64 (std or url-safe) and hex decode to their bytes',
  keyMaterial(B64(Buffer.alloc(32, 7)))?.length === 32 &&
    keyMaterial(B64(Buffer.alloc(32, 7)).replace(/\+/g, '-').replace(/\//g, '_'))?.length === 32 &&
    keyMaterial('ab'.repeat(32))?.length === 32,
)
check(
  'keyMaterial: raw text of ≥ 32 characters is used as-is; shorter text → null',
  keyMaterial('correct-horse-battery-staple-uuid-4711')?.length === 38 && keyMaterial('short') === null,
)
check(
  'keyMaterial: empty, whitespace and base64 decoding to < 16 bytes → null',
  [undefined, null, '', '  ', B64(Buffer.alloc(15))].every((k) => keyMaterial(k) === null),
)
check(
  'encryptionConfigured follows the key',
  encryptionConfigured({}) === false &&
    encryptionConfigured({ BENCH_ENCRYPTION_KEY: 'nope' }) === false &&
    encryptionConfigured({ BENCH_ENCRYPTION_KEY: 'y'.repeat(40) }) === true,
)
const KEY_A = B64(Buffer.from('fbfffbfffbfffbfffbfffbfffbfffbff', 'hex')) // contains '+' and '/'
const KEY_B = B64(Buffer.alloc(32, 'b'.charCodeAt(0)))
check('test key A really exercises the base64 normalisation', /[+/]/.test(KEY_A))
const boxA = await openBox({ BENCH_ENCRYPTION_KEY: KEY_A })
const plain = JSON.stringify({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY })
const sealed1 = await boxA.encrypt(plain, 'schedule:1:alice')
const sealed2 = await boxA.encrypt(plain, 'schedule:1:alice')
const attempt = async (box, sealed, aad) =>
  box.decrypt(sealed, aad).then(
    () => true,
    (e) => `threw ${e.name}: ${e.message}`,
  )
check('round-trips under the same key and aad', (await attempt(boxA, sealed1, 'schedule:1:alice')) === true)
check(
  'ciphertext hides the plaintext and uses a fresh IV every time',
  // Long substrings only: a short one like 'v1' turns up in random base64 ~2% of the time.
  !sealed1.includes(KEY) &&
    !sealed1.includes('127.0.0.1') &&
    sealed1 !== sealed2 &&
    Buffer.from(sealed1, 'base64').length === 12 + plain.length + 16,
)
check('another row/user (aad) cannot read it', (await attempt(boxA, sealed1, 'schedule:2:alice')) !== true)
check('another key cannot read it', (await attempt(await openBox({ BENCH_ENCRYPTION_KEY: KEY_B }), sealed1, 'schedule:1:alice')) !== true)
check(
  'the same key pasted url-safe, or with surrounding whitespace, opens the same box',
  (await attempt(
    await openBox({ BENCH_ENCRYPTION_KEY: `  ${KEY_A.replace(/\+/g, '-').replace(/\//g, '_')}  ` }),
    sealed1,
    'schedule:1:alice',
  )) === true,
)
check(
  'the same bytes pasted as hex open the same box',
  (await attempt(await openBox({ BENCH_ENCRYPTION_KEY: 'fbfffbfffbfffbfffbfffbfffbfffbff' }), sealed1, 'schedule:1:alice')) === true,
)
check('truncated input fails cleanly', (await attempt(boxA, 'AAAA', 'schedule:1:alice')) !== true)
check(
  'openBox is null without a usable secret',
  (await openBox({})) === null && (await openBox({ BENCH_ENCRYPTION_KEY: 'short' })) === null,
)

// --- 2 + 3. HTTP API and the scheduler tick ------------------------------------------------------------
let health = null
try {
  health = await (await fetch(`${BASE}/api/health`, { headers: { connection: 'close' } })).json()
} catch {
  /* not running */
}
if (!health) {
  console.log('\nno Worker at BENCH_URL — skipping the API/tick part')
} else {
  const canBackdate = existsSync(resolve(STATE, 'wrangler.json'))
  if (!canBackdate) console.log('\n(not started by scripts/test/run.mjs — skipping the checks that need D1 access to backdate a schedule)')

  function makeJar() {
    const jar = new Map()
    return {
      header: () => (jar.size ? [...jar].map(([k, v]) => `${k}=${v}`).join('; ') : undefined),
      store(res) {
        for (const c of res.headers.getSetCookie?.() ?? []) {
          const [pair, ...rest] = c.split(';')
          const idx = pair.indexOf('=')
          if (rest.some((a) => /^\s*max-age="?0"?\s*$/i.test(a))) jar.delete(pair.slice(0, idx).trim())
          else jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1))
        }
      },
    }
  }
  async function call(jar, method, path, body, headers = {}) {
    const h = {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(jar?.header() ? { cookie: jar.header() } : {}),
      origin: BASE,
      ...headers,
    }
    if (h.origin === null) delete h.origin
    const res = await fetch(BASE + path, {
      method,
      headers: h,
      body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    })
    jar?.store(res)
    let json = null
    try {
      json = await res.json()
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text: JSON.stringify(json) }
  }
  async function signUp(name) {
    const jar = makeJar()
    const email = `${name}-${Date.now().toString(36)}@example.com`
    await fetch(`${MOCK}/__next-user`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sub: `sched_${name}_${Date.now().toString(36)}`, email, name, autoApprove: true }),
    })
    const loginRes = await fetch(`${BASE}/api/auth/login?returnTo=/`, { redirect: 'manual' })
    jar.store(loginRes)
    const authRes = await fetch(loginRes.headers.get('location'), { redirect: 'manual' })
    const cbRes = await fetch(authRes.headers.get('location'), { redirect: 'manual', headers: jar.header() ? { cookie: jar.header() } : {} })
    jar.store(cbRes)
    if (cbRes.status !== 302) throw new Error(`OAuth sign-in failed: ${cbRes.status}`)
    return jar
  }

  /** Puts a schedule's next slot in the past so the tick picks it up (needs the scratch config from run.mjs). */
  function backdate(id) {
    execFileSync(
      WRANGLER,
      [
        'd1',
        'execute',
        'bench-results',
        '--local',
        '--persist-to',
        resolve(STATE, 'd1'),
        '--command',
        `UPDATE schedules SET next_run_at = 1 WHERE id = '${id}'`,
      ],
      {
        cwd: STATE,
        env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  }
  // wrangler dev answers the local scheduled endpoint with {"outcome":"ok"}; the tick's own headline goes to its log.
  async function tick() {
    const before = (await readFile(resolve(STATE, 'wrangler.log'), 'utf8').catch(() => '')).length
    const res = await fetch(`${BASE}/cdn-cgi/local/scheduled?format=json&cron=${encodeURIComponent(SCHEDULER_CRON)}`, {
      headers: { connection: 'close' },
    })
    const text = await res.text()
    let head = ''
    for (let i = 0; i < 50 && !head; i++) {
      const log = await readFile(resolve(STATE, 'wrangler.log'), 'utf8').catch(() => '')
      head =
        log
          .slice(before)
          .split('\n')
          .find((l) => l.includes('bench scheduler:')) ?? ''
      if (!head) await new Promise((r) => setTimeout(r, 100))
    }
    return { status: res.status, text, head }
  }
  const hits = async () => (PROVIDER ? (await fetch(`${PROVIDER}/__hits`, { headers: { connection: 'close' } })).json() : [])
  const modelResults = async (jar) => (await call(jar, 'GET', `/api/models/${MODEL}/results`)).json?.results ?? []
  const summaryCount = async () => (await call(null, 'GET', '/api/results/summary')).json?.models?.[MODEL]?.count ?? 0

  const RUN = Date.now().toString(36)
  const alice = await signUp('alice')
  const bob = await signUp('bob')
  const HOST = PROVIDER ? new URL(PROVIDER).host : 'scheduler-test.invalid'
  const draft = (extra = {}) => ({
    label: `Cron box ${RUN}`,
    protocol: 'openai',
    baseUrl: PROVIDER ? `${PROVIDER}/v1` : 'https://scheduler-test.invalid/v1',
    modelId: 'glm-5.2',
    catalogModelId: MODEL,
    apiKey: KEY,
    reps: 2,
    cron: '0 6 * * *',
    timezone: 'Europe/Berlin',
    share: false,
    consent: true,
    ...extra,
  })

  section('API: configuration, auth, validation')
  check('health reports whether schedules are configured', typeof health.schedulesConfigured === 'boolean', JSON.stringify(health))
  if (!health.schedulesConfigured) {
    const res = await call(alice, 'POST', '/api/schedules', draft())
    check(
      'without BENCH_ENCRYPTION_KEY creating is refused with 503',
      res.status === 503 && res.json?.error?.code === 'SCHEDULES_UNAVAILABLE',
      `${res.status} ${res.text}`,
    )
  } else {
    check('anonymous list → 401', (await call(null, 'GET', '/api/schedules')).status === 401)
    const empty = await call(alice, 'GET', '/api/schedules')
    check(
      'fresh account → no schedules, configured=true',
      empty.status === 200 && empty.json?.schedules?.length === 0 && empty.json?.configured === true,
      empty.text,
    )

    const bad = [
      ['without consent', draft({ consent: false }), 400, 'consent'],
      ['with consent as a string', draft({ consent: 'yes' }), 400, 'consent'],
      ['with a too-frequent cron', draft({ cron: '*/15 * * * *' }), 400, 'cron'],
      ['with a never-matching cron', draft({ cron: '0 0 30 2 *' }), 400, 'cron'],
      ['with an unknown catalog model', draft({ catalogModelId: 'nope' }), 400, 'catalogModelId'],
      ['with a non-URL base URL', draft({ baseUrl: 'not a url' }), 400, 'baseUrl'],
      ['with an ftp base URL', draft({ baseUrl: 'ftp://x.example/v1' }), 400, 'baseUrl'],
      ['without share', (({ share: _share, ...d }) => d)(draft()), 400, 'share'],
      ['with reps out of range', draft({ reps: 99 }), 400, 'reps'],
      ['with an unsupported protocol', draft({ protocol: 'grpc' }), 400, 'protocol'],
      ['with a bogus time zone', draft({ timezone: 'Mars/Olympus' }), 400, 'timezone'],
      ['with an empty label', draft({ label: '  ' }), 400, 'label'],
      ['with a 7-field cron', draft({ cron: '0 6 * * * * 2026' }), 400, 'cron'],
    ]
    for (const [name, body, status, field] of bad) {
      const res = await call(alice, 'POST', '/api/schedules', body)
      check(
        `${name} → ${status} (${field})`,
        res.status === status && res.json?.error?.code === 'VALIDATION' && res.json?.error?.field === field,
        `${res.status} ${res.text}`,
      )
    }
    const noJson = await call(alice, 'POST', '/api/schedules', '{nope')
    check(
      'invalid JSON → 400 INVALID_JSON',
      noJson.status === 400 && noJson.json?.error?.code === 'INVALID_JSON',
      `${noJson.status} ${noJson.text}`,
    )
    const cross = await call(alice, 'POST', '/api/schedules', draft(), { origin: 'https://evil.example' })
    check('cross-origin create → 403', cross.status === 403, `${cross.status}`)

    section('create: preflight from the edge (the schedule runs from Cloudflare, not from this browser)')
    // .invalid never resolves (RFC 2606) — the VPN-only / internal-hostname case that used to pass here and
    // then fail every tick with "HTTP 530 — error code: 1016".
    const vpnOnly = await call(
      alice,
      'POST',
      '/api/schedules',
      draft({ label: `VPN only ${RUN}`, baseUrl: 'https://scheduler-test.invalid/v1' }),
    )
    const vpnMsg = vpnOnly.json?.error?.message ?? ''
    check(
      'unresolvable host → 422 ENDPOINT_UNREACHABLE on baseUrl, nothing stored',
      vpnOnly.status === 422 &&
        vpnOnly.json?.error?.code === 'ENDPOINT_UNREACHABLE' &&
        vpnOnly.json?.error?.field === 'baseUrl' &&
        !vpnOnly.json?.schedule,
      `${vpnOnly.status} ${vpnOnly.text}`,
    )
    check(
      '…and the message names the host, Cloudflare’s edge and the public internet',
      /scheduler-test\.invalid/.test(vpnMsg) && /Cloudflare/.test(vpnMsg) && /public internet/.test(vpnMsg) && /Browser runs/.test(vpnMsg),
      vpnMsg,
    )
    const wrongPath = await call(
      alice,
      'POST',
      '/api/schedules',
      draft({ label: `Wrong path ${RUN}`, baseUrl: `${PROVIDER}/no-such-path/v1` }),
    )
    check(
      'a reachable host that 404s on /models is still accepted (any HTTP status = reachable)',
      wrongPath.status === 201,
      `${wrongPath.status} ${wrongPath.text}`,
    )
    if (wrongPath.json?.schedule?.id) await call(alice, 'DELETE', `/api/schedules/${wrongPath.json.schedule.id}`)

    section('API: create (private)')
    const hitsBefore = (await hits()).length
    const summaryBefore = await summaryCount()
    // Browsers whose zone is plain "UTC" (containers, headless Chrome) used to be rejected by a Region/City regex.
    const utc = await call(alice, 'POST', '/api/schedules', draft({ timezone: 'UTC', label: `UTC box ${RUN}` }))
    check(
      'a browser time zone of "UTC" is accepted',
      utc.status === 201 && utc.json?.schedule?.timezone === 'UTC',
      `${utc.status} ${utc.text}`,
    )
    if (utc.json?.schedule?.id) await call(alice, 'DELETE', `/api/schedules/${utc.json.schedule.id}`)
    const created = await call(alice, 'POST', '/api/schedules', draft())
    const s = created.json?.schedule
    check('valid draft → 201', created.status === 201 && s?.id, `${created.status} ${created.text}`)
    if (s) {
      check(
        'view has the derived fields (description, next slot, key hint, host, timezone)',
        s.cronDescription === 'Daily at 06:00 UTC' &&
          s.nextRunAt > Date.now() &&
          s.keyHint === `…${KEY.slice(-4)}` &&
          s.baseUrlHost === HOST &&
          s.timezone === 'Europe/Berlin' &&
          s.share === false &&
          s.enabled === true &&
          s.modelId === MODEL &&
          s.providerModelId === 'glm-5.2',
        created.text,
      )
      check(
        'view never carries the key or the full base URL',
        !created.text.includes(KEY) && !created.text.includes('/v1') && !/encrypted/i.test(created.text),
        created.text,
      )
      check('view has no runs yet', s.runs.length === 0 && s.lastRunAt === null && s.lastStatus === null)
    }
    const listed = await call(alice, 'GET', '/api/schedules')
    check('list shows it', listed.json?.schedules?.length === 1 && listed.json.schedules[0].id === s?.id, listed.text.slice(0, 300))

    if (canBackdate && s && PROVIDER) {
      section('tick: a due private schedule runs with the stored key')
      backdate(s.id)
      const t1 = await tick()
      check(
        '/cdn-cgi/local/scheduled → 200 ok',
        t1.status === 200 && /"outcome":"ok"/.test(t1.text),
        `${t1.status} ${t1.text.slice(0, 200)}`,
      )
      const after = (await call(alice, 'GET', '/api/schedules')).json.schedules.find((x) => x.id === s.id)
      check(
        'schedule: last run ok, one history row, next slot advanced to tomorrow',
        after?.lastStatus === 'ok' &&
          typeof after.lastRunAt === 'number' &&
          after.runs.length === 1 &&
          after.runs[0].status === 'ok' &&
          after.runs[0].ttftMs > 0 &&
          after.nextRunAt > Date.now(),
        JSON.stringify(after),
      )
      check(
        'schedule: lastResultId set, runs carry ttft / tok/s / latency',
        typeof after.lastResultId === 'string' && after.runs[0].tokensPerSec > 0 && after.runs[0].latencyMs > after.runs[0].ttftMs,
        JSON.stringify(after.runs[0]),
      )
      const sent = (await hits()).slice(hitsBefore)
      check(
        'the decrypted key was sent to the provider (warm-up + 2 reps × 2 tasks = 5 requests)',
        sent.length === 5 && sent.every((h) => h.authorization === `Bearer ${KEY}`),
        `${sent.length} requests: ${sent.map((h) => h.authorization).join(', ')}`,
      )
      check('every request asked for the provider model id', sent.length > 0 && sent.every((h) => h.body.model === 'glm-5.2'))
      const anon = await modelResults(null)
      const mine = await modelResults(alice)
      const mineRow = mine.find((r) => r.baseUrlHost === HOST)
      check('private row: invisible to anonymous visitors', !anon.some((r) => r.baseUrlHost === HOST), `${anon.length} anonymous rows`)
      check(
        'private row: visible to its owner with visibility=private, mine=true, scheduled client',
        mineRow?.visibility === 'private' &&
          mineRow?.mine === true &&
          mineRow?.client === 'Cloudflare Workers (scheduled)' &&
          mineRow?.reps === 2 &&
          mineRow?.samples?.length === 4,
        JSON.stringify(mineRow),
      )
      check(
        'private row: attributed to the owner (not the cron bot) with an anonymous tag',
        /^[0-9a-f]{8}$/.test(mineRow?.userTag ?? '') && mineRow?.region === null,
        JSON.stringify(mineRow),
      )
      check(
        'scheduled row carries source=scheduled (what the provider directory keys on)',
        mineRow?.source === 'scheduled',
        String(mineRow?.source),
      )
      check(
        'private rows are not counted in the public summary',
        (await summaryCount()) === summaryBefore,
        `${await summaryCount()} vs ${summaryBefore} before`,
      )
      check('private row is linked from the schedule', mineRow?.id === after.lastResultId)
      const usage = (await call(alice, 'GET', '/api/me/usage')).json?.usage ?? []
      const u = usage.find((r) => r.baseUrlHost === HOST && r.modelId === MODEL)
      check(
        'the token ledger counts the scheduled run for its owner: one run, output tokens = the samples',
        u?.runs === 1 &&
          u.outputTokens === mineRow.samples.reduce((a, x) => a + x.outputTokens, 0) &&
          u.promptTokens > 0 &&
          u.providerLabel === `Cron box ${RUN}` &&
          u.providerModelId === 'glm-5.2',
        JSON.stringify(u),
      )
      check(
        "another user's ledger does not see it",
        !(await call(bob, 'GET', '/api/me/usage')).json?.usage?.some((r) => r.baseUrlHost === HOST),
      )
      const dash = await call(alice, 'GET', '/api/me/results')
      check(
        'dashboard results: the private scheduled row is there, marked mine',
        dash.status === 200 &&
          dash.json.results.some(
            (r) => r.id === after.lastResultId && r.mine === true && r.source === 'scheduled' && r.visibility === 'private',
          ),
        dash.text.slice(0, 200),
      )
      check(
        'and only its owner is told about it',
        (await call(bob, 'GET', '/api/me/results')).json.results.every((r) => r.baseUrlHost !== HOST),
      )
      if (existsSync(resolve(STATE, 'wrangler.log'))) {
        const log = (await readFile(resolve(STATE, 'wrangler.log'), 'utf8'))
          .split('\n')
          .filter((l) => l.includes('[scheduler]'))
          .join('\n')
        check(
          'wrangler log has the tick headline and a (private) run line',
          /bench scheduler: 1 run \(1 ok, 0 failed\), 0 deferred of 1 due/.test(log) && /\(private\)/.test(log),
          log.slice(-400),
        )
      }
      const idle = await tick()
      check(
        'an idle tick runs nothing',
        /0 run \(0 ok, 0 failed\), 0 deferred of 0 due/.test(idle.head) && (await hits()).length === hitsBefore + 5,
        `${idle.head} · hits ${(await hits()).length} vs ${hitsBefore}+5`,
      )

      section('tick: switching to shared publishes the next run')
      const shared = await call(alice, 'PATCH', `/api/schedules/${s.id}`, { share: true })
      check('PATCH share → true', shared.status === 200 && shared.json?.schedule?.share === true, shared.text)
      backdate(s.id)
      check('tick → ok', /"outcome":"ok"/.test((await tick()).text))
      const pubAnon = (await modelResults(null)).filter((r) => r.baseUrlHost === HOST)
      const pubMine = (await modelResults(alice)).filter((r) => r.baseUrlHost === HOST)
      check(
        'public now: anonymous visitors see exactly one row (replaced, not piled up)',
        pubAnon.length === 1 && pubAnon[0].visibility === 'public' && pubMine.length === 1 && pubMine[0].id === pubAnon[0].id,
        `${pubAnon.length} anon / ${pubMine.length} mine`,
      )
      check('summary counts it now', (await summaryCount()) === summaryBefore + 1, `${await summaryCount()} vs ${summaryBefore}`)
      check(
        'public scheduled row is public + source=scheduled for anonymous visitors',
        pubAnon[0]?.source === 'scheduled' && pubAnon[0]?.visibility === 'public',
        JSON.stringify(pubAnon[0] && { source: pubAnon[0].source, visibility: pubAnon[0].visibility }),
      )
      const after2 = (await call(alice, 'GET', '/api/schedules')).json.schedules.find((x) => x.id === s.id)
      check(
        'two history rows, lastResultId → the public row',
        after2.runs.length === 2 && after2.lastResultId === pubAnon[0].id,
        JSON.stringify(after2),
      )
      const u2 = ((await call(alice, 'GET', '/api/me/usage')).json?.usage ?? []).find((r) => r.baseUrlHost === HOST && r.modelId === MODEL)
      check(
        'ledger: the second scheduled run added to the same endpoint × model row',
        u2?.runs === 2 && u2.outputTokens >= 2 * u.outputTokens,
        JSON.stringify(u2),
      )

      section('API: update, pause/resume, run now')
      const badCron = await call(alice, 'PATCH', `/api/schedules/${s.id}`, { cron: '*/15 * * * *' })
      check('PATCH with a too-frequent cron → 400', badCron.status === 400 && badCron.json?.error?.field === 'cron', badCron.text)
      const weekly = await call(alice, 'PATCH', `/api/schedules/${s.id}`, { cron: '0 9 * * 1', reps: 1, label: 'Renamed' })
      check(
        'PATCH cron/reps/label → applied, next slot re-planned from now',
        weekly.status === 200 &&
          weekly.json.schedule.cronDescription === 'Mondays at 09:00 UTC' &&
          weekly.json.schedule.reps === 1 &&
          weekly.json.schedule.label === 'Renamed' &&
          weekly.json.schedule.nextRunAt > Date.now(),
        weekly.text,
      )
      const paused = await call(alice, 'PATCH', `/api/schedules/${s.id}`, { enabled: false })
      check('pause → enabled=false', paused.status === 200 && paused.json.schedule.enabled === false)
      const hitsPaused = (await hits()).length
      backdate(s.id)
      await tick()
      const stillPaused = (await call(alice, 'GET', '/api/schedules')).json.schedules.find((x) => x.id === s.id)
      const pausedTick = await tick()
      check(
        'a paused schedule is not run by the tick even when due',
        (await hits()).length === hitsPaused && stillPaused.runs.length === 2 && /0 deferred of 0 due/.test(pausedTick.head),
        `hits ${(await hits()).length} vs ${hitsPaused} · runs ${stillPaused.runs?.length} · ${pausedTick.head}`,
      )
      const resumed = await call(alice, 'PATCH', `/api/schedules/${s.id}`, { enabled: true })
      check(
        'resume → enabled=true and the next slot is in the future (no catch-up burst)',
        resumed.status === 200 && resumed.json.schedule.enabled === true && resumed.json.schedule.nextRunAt > Date.now(),
        resumed.text,
      )
      const beforeNow = resumed.json.schedule
      const runNow = await call(alice, 'POST', `/api/schedules/${s.id}/run`)
      check('run now → 202 accepted', runNow.status === 202 && runNow.json?.started === true, `${runNow.status} ${runNow.text}`)
      let ranNow = null
      for (let i = 0; i < 40 && !ranNow; i++) {
        await new Promise((r) => setTimeout(r, 500))
        const cur = (await call(alice, 'GET', '/api/schedules')).json.schedules.find((x) => x.id === s.id)
        if (cur.lastRunAt !== beforeNow.lastRunAt) ranNow = cur
      }
      check(
        'manual run recorded a third ok run and left the planned slot untouched',
        Boolean(ranNow) && ranNow.runs.length === 3 && ranNow.runs[2].status === 'ok' && ranNow.nextRunAt === beforeNow.nextRunAt,
        JSON.stringify(ranNow),
      )
      check(
        'manual run used the new reps=1 (warm-up + 1 × 2 = 3 requests) with the key',
        (await hits()).slice(hitsPaused).length === 3 && (await hits()).slice(hitsPaused).every((h) => h.authorization === `Bearer ${KEY}`),
        `${(await hits()).length - hitsPaused} requests`,
      )
    }

    section('API: ownership and limits')
    const asBob = await call(bob, 'GET', '/api/schedules')
    check('another account sees none of them', asBob.status === 200 && asBob.json.schedules.length === 0)
    if (s) {
      check(
        'another account cannot edit / delete / run it',
        [
          await call(bob, 'PATCH', `/api/schedules/${s.id}`, { share: true }),
          await call(bob, 'DELETE', `/api/schedules/${s.id}`),
          await call(bob, 'POST', `/api/schedules/${s.id}/run`),
        ].every((r) => r.status === 404),
      )
    }
    let limitHit = null
    for (let i = 1; i <= 11; i++) {
      const r = await call(
        alice,
        'POST',
        '/api/schedules',
        draft({ label: `Filler ${RUN} ${i}` }), // the default base URL: creation preflights the host, .invalid would be refused
      )
      if (r.status !== 201) {
        limitHit = r
        break
      }
    }
    check(
      'at most 10 schedules per account → the 11th is 409 SCHEDULE_LIMIT',
      limitHit?.status === 409 && limitHit.json?.error?.code === 'SCHEDULE_LIMIT',
      `${limitHit?.status} ${limitHit?.text ?? 'no limit hit'}`,
    )
    const all = (await call(alice, 'GET', '/api/schedules')).json.schedules
    check('list caps at 10', all.length === 10, `${all.length}`)
    const gone = await call(alice, 'DELETE', `/api/schedules/${all[0].id}`)
    const fewer = await call(alice, 'GET', '/api/schedules')
    check(
      'delete → 200 and the schedule (with its key and history) is gone',
      gone.status === 200 && fewer.json.schedules.length === 9 && !fewer.json.schedules.some((x) => x.id === all[0].id),
      `${gone.status} ${gone.text.slice(0, 120)} · now ${fewer.json?.schedules?.length}`,
    )
    check('deleting again → 404', (await call(alice, 'DELETE', `/api/schedules/${all[0].id}`)).status === 404)
  }
}

console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
