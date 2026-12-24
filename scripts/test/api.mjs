// End-to-end test of the Worker (HTTP, cookies; no browser) against the mock Ada AI OAuth server.
// Normally run by `npm test`; standalone:  node scripts/test/api.mjs
//   (expects `wrangler dev` at BENCH_URL and the mock at MOCK_URL, with an empty D1)
const BASE = process.env.BENCH_URL ?? 'http://127.0.0.1:8787'
const MOCK = process.env.MOCK_URL ?? 'http://127.0.0.1:7070'
const RUN = Date.now().toString(36)
const ALICE = `alice-${RUN}@example.com`
const CAROL = `carol-${RUN}@example.com`
const DAVE = `dave-${RUN}@example.com`
const BOB = `bob-${RUN}@example.com`
const FRANK = `frank-${RUN}@example.com`

let failures = 0
let passes = 0
let acceptedBefore = 0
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

function makeJar() {
  const jar = new Map()
  const attrs = new Map()
  return {
    header: () => (jar.size ? [...jar].map(([k, v]) => `${k}=${v}`).join('; ') : undefined),
    store(res) {
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const [pair, ...rest] = c.split(';')
        const idx = pair.indexOf('=')
        const name = pair.slice(0, idx).trim()
        const value = pair.slice(idx + 1)
        attrs.set(name, new Set(rest.map((a) => a.trim().toLowerCase())))
        if (rest.some((a) => /^\s*max-age="?0"?\s*$/i.test(a))) jar.delete(name)
        else jar.set(name, value)
      }
    },
    attrs: (name) => attrs.get(name) ?? new Set(),
    names: () => [...jar.keys()],
    get: (name) => jar.get(name),
    set: (name, value) => jar.set(name, value),
  }
}

async function call(jar, method, path, body, headers = {}) {
  const h = {
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(jar?.header() ? { cookie: jar.header() } : {}),
    origin: BASE,
    ...headers,
  }
  if (h.origin === null) delete h.origin // CI/CLI requests carry no Origin header
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  })
  jar?.store(res)
  let json = null
  try {
    json = await res.clone().json()
  } catch {
    /* not json */
  }
  return { status: res.status, headers: res.headers, json, text: await res.text() }
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function samplePayload(modelId = 'glm-5-2', reps = 3) {
  const samples = []
  let seed = 7
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280
  for (let r = 1; r <= reps; r++)
    samples.push({
      task: 'ttft',
      rep: r,
      ttftMs: 180 + rnd() * 80,
      totalMs: 220 + rnd() * 80,
      outputTokens: 5 + Math.floor(rnd() * 4),
      promptTokens: 41,
      tokensPerSec: 20 + rnd() * 10,
    })
  for (let r = 1; r <= reps; r++)
    samples.push({
      task: 'speed',
      rep: r,
      ttftMs: 170 + rnd() * 60,
      totalMs: 2200 + rnd() * 600,
      outputTokens: 480 + Math.floor(rnd() * 40),
      promptTokens: 41,
      tokensPerSec: 210 + rnd() * 60,
    })
  return {
    modelId,
    providerLabel: 'Together (test)',
    protocol: 'openai',
    baseUrlHost: 'api.together.xyz',
    providerModelId: 'zai-org/GLM-5.2',
    reps,
    samples,
    client: 'Node · Linux',
  }
}
const aggOf = (p) => ({
  ttftMs: median(p.samples.filter((s) => s.task === 'ttft').map((s) => s.ttftMs)),
  tokensPerSec: median(p.samples.filter((s) => s.task === 'speed').map((s) => s.tokensPerSec)),
  latencyMs: median(p.samples.filter((s) => s.task === 'speed').map((s) => s.totalMs)),
})
const mockLog = async () => (await fetch(`${MOCK}/__log`)).json()
const mockReset = async () => fetch(`${MOCK}/__reset`, { method: 'POST' })
const mockNextUser = async (user) =>
  fetch(`${MOCK}/__next-user`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(user),
  })
const mockFail = async (path, status = 500) =>
  fetch(`${MOCK}/__fail`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path, status }),
  })

async function oauthSignIn(jar, { sub, email, name, returnTo = '/' }) {
  await mockNextUser({ sub, email, ...(name !== undefined ? { name } : {}), autoApprove: true })
  const loginRes = await fetch(`${BASE}/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`, {
    method: 'GET',
    redirect: 'manual',
    headers: jar?.header() ? { cookie: jar.header() } : {},
  })
  jar?.store(loginRes)
  const authorizeUrl = loginRes.headers.get('location')
  if (!authorizeUrl) throw new Error(`login did not redirect: ${loginRes.status}`)

  const authRes = await fetch(authorizeUrl, { method: 'GET', redirect: 'manual' })
  const callbackUrl = authRes.headers.get('location')
  if (!callbackUrl) throw new Error(`authorize did not redirect: ${authRes.status}`)

  const cbRes = await fetch(callbackUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: jar?.header() ? { cookie: jar.header() } : {},
  })
  jar?.store(cbRes)
  return { loginRes, authorizeUrl, authRes, callbackUrl, cbRes }
}

// ---------------------------------------------------------------------------
section('Static SPA + plumbing')
{
  const home = await call(null, 'GET', '/')
  check('GET / → 200 html', home.status === 200 && /text\/html/.test(home.headers.get('content-type') ?? ''), `${home.status}`)
  check('GET / serves the app shell', home.text.includes('<div id="root">') && home.text.includes('type="module"'))
  const deep = await call(null, 'GET', '/models/glm-5-2/providers')
  check('SPA fallback for deep links → 200 html', deep.status === 200 && deep.text.includes('<div id="root">'), `${deep.status}`)
  const missing = await call(null, 'GET', '/assets/nope.js')
  check('missing asset under /assets is not the SPA', !missing.text.includes('<div id="root">'), `${missing.status}`)
  const health = await call(null, 'GET', '/api/health')
  check(
    'GET /api/health → ok, authConfigured',
    health.json?.ok === true && health.json.authConfigured === true,
    JSON.stringify(health.json),
  )
  check('API responses are no-store', (health.headers.get('cache-control') ?? '') === 'no-store', health.headers.get('cache-control'))
  const nf = await call(null, 'GET', '/api/nope')
  check('GET /api/nope → 404 JSON', nf.status === 404 && nf.json?.error?.code === 'NOT_FOUND', `${nf.status} ${nf.text}`)
  const oauthNf = await call(null, 'GET', '/oauth/unknown')
  check('GET /oauth/unknown → 404 JSON', oauthNf.status === 404 && oauthNf.json?.error?.code === 'NOT_FOUND', `${oauthNf.status} ${oauthNf.text}`)
  const legacyIn = await call(null, 'POST', '/api/auth/sign-in/email', { email: 'a@b.c', password: 'x' })
  check('legacy Neon sign-in route → 404', legacyIn.status === 404, `${legacyIn.status}`)
  const legacyUp = await call(null, 'POST', '/api/auth/sign-up/email', { email: 'a@b.c', password: 'x' })
  check('legacy Neon sign-up route → 404', legacyUp.status === 404, `${legacyUp.status}`)
}

section('Anonymous access')
{
  await mockReset()
  const anon = makeJar()
  const me = await call(anon, 'GET', '/api/me')
  check('GET /api/me → user null', me.status === 200 && me.json?.user === null, me.text)
  const log = await mockLog()
  check('signed-out /api/me does not call upstream', !log.some((l) => l.path === '/oauth/userinfo'), JSON.stringify(log))
  const post = await call(anon, 'POST', '/api/models/glm-5-2/results', samplePayload())
  check(
    'POST results without session → 401 UNAUTHORIZED',
    post.status === 401 && post.json?.error?.code === 'UNAUTHORIZED',
    `${post.status} ${post.text}`,
  )
  const del = await call(anon, 'DELETE', '/api/results/abc')
  check('DELETE without session → 401', del.status === 401, `${del.status}`)
  const list = await call(anon, 'GET', '/api/models/glm-5-2/results')
  check('public list is readable anonymously', list.status === 200 && Array.isArray(list.json?.results), `${list.status}`)
  const badModel = await call(anon, 'GET', '/api/models/nope/results')
  check('unknown model → 404', badModel.status === 404, `${badModel.status}`)
}

section('Ada AI OAuth 2.0 + PKCE: login redirect & error paths')
{
  await mockReset()
  const jar = makeJar()
  const evil = await call(jar, 'POST', '/api/auth/sign-out', {}, { origin: 'https://evil.example' })
  check(
    'cross-origin sign-out → 403 FORBIDDEN (worker guard)',
    evil.status === 403 && evil.json?.error?.code === 'FORBIDDEN',
    `${evil.status} ${evil.text}`,
  )

  const loginRes = await fetch(`${BASE}/api/auth/login?returnTo=${encodeURIComponent('/models/glm-5-2/providers#results')}`, {
    method: 'GET',
    redirect: 'manual',
  })
  jar.store(loginRes)
  const authLoc = loginRes.headers.get('location') ?? ''
  const authUrl = new URL(authLoc)
  check(
    'GET /api/auth/login → 302 to Ada AI authorize with PKCE S256 params',
    loginRes.status === 302 &&
      authUrl.pathname === '/oauth/authorize' &&
      authUrl.searchParams.get('response_type') === 'code' &&
      authUrl.searchParams.get('client_id') === 'ada_test_client' &&
      authUrl.searchParams.get('redirect_uri') === `${BASE}/oauth/callback` &&
      authUrl.searchParams.get('scope') === 'identity:read' &&
      Boolean(authUrl.searchParams.get('state')) &&
      Boolean(authUrl.searchParams.get('code_challenge')) &&
      authUrl.searchParams.get('code_challenge_method') === 'S256',
    authLoc,
  )
  const txAttrs = jar.attrs('__Secure-brc.oauth_tx')
  check(
    'oauth_tx cookie is HttpOnly + Secure + SameSite=Lax + Path=/, no Partitioned/Domain',
    jar.names().includes('__Secure-brc.oauth_tx') &&
      txAttrs.has('httponly') &&
      txAttrs.has('secure') &&
      txAttrs.has('samesite=lax') &&
      txAttrs.has('path=/') &&
      !txAttrs.has('partitioned') &&
      ![...txAttrs].some((a) => a.startsWith('domain=')),
    [...txAttrs].join('; '),
  )
  check('login response is no-store', (loginRes.headers.get('cache-control') ?? '') === 'no-store')

  // Open-redirect protection: external returnTo sanitized to /
  const openJar = makeJar()
  await oauthSignIn(openJar, { sub: 'open_1', email: `open-${RUN}@example.com`, name: 'Open', returnTo: 'https://evil.example/phish' })
  const openCb = (await oauthSignIn(makeJar(), { sub: 'open_2', email: `open2-${RUN}@example.com`, name: 'Open2', returnTo: '//evil.example/phish' })).cbRes
  check('open redirect returnTo is sanitized to /', openCb.headers.get('location') === '/', openCb.headers.get('location'))

  // Missing tx cookie → invalid_state
  const noTx = await fetch(`${BASE}/oauth/callback?code=abc&state=xyz`, { redirect: 'manual' })
  check('callback without tx cookie → auth_error=invalid_state', noTx.status === 302 && noTx.headers.get('location')?.includes('auth_error=invalid_state'), noTx.headers.get('location'))

  // State mismatch → invalid_state, tx cleared
  const badStateJar = makeJar()
  const bsLogin = await fetch(`${BASE}/api/auth/login?returnTo=/dashboard`, { redirect: 'manual' })
  badStateJar.store(bsLogin)
  const bsCb = await fetch(`${BASE}/oauth/callback?code=abc&state=wrong-state`, {
    redirect: 'manual',
    headers: { cookie: badStateJar.header() },
  })
  badStateJar.store(bsCb)
  check(
    'callback with state mismatch → auth_error=invalid_state, tx cleared, no session cookie',
    bsCb.status === 302 &&
      bsCb.headers.get('location') === '/dashboard?auth_error=invalid_state' &&
      !badStateJar.names().includes('__Secure-brc.oauth_tx') &&
      !badStateJar.names().includes('__Secure-brc.session'),
    `${bsCb.headers.get('location')} cookies=${badStateJar.names().join(',')}`,
  )

  // error=access_denied → auth_error=access_denied
  const denyJar = makeJar()
  const denyLogin = await fetch(`${BASE}/api/auth/login?returnTo=/automations`, { redirect: 'manual' })
  denyJar.store(denyLogin)
  const denyCb = await fetch(`${BASE}/oauth/callback?error=access_denied`, {
    redirect: 'manual',
    headers: { cookie: denyJar.header() },
  })
  denyJar.store(denyCb)
  check(
    'callback with error=access_denied → auth_error=access_denied, tx cleared',
    denyCb.status === 302 &&
      denyCb.headers.get('location') === '/automations?auth_error=access_denied' &&
      !denyJar.names().includes('__Secure-brc.session'),
    denyCb.headers.get('location'),
  )

  // Token exchange failure → auth_error=token_exchange_failed
  await mockFail('/oauth/token', 500)
  const tokFail = await oauthSignIn(makeJar(), { sub: 'fail_tok', email: 'ft@example.com', returnTo: '/dashboard' })
  check(
    'token exchange failure → auth_error=token_exchange_failed',
    tokFail.cbRes.status === 302 && tokFail.cbRes.headers.get('location') === '/dashboard?auth_error=token_exchange_failed',
    tokFail.cbRes.headers.get('location'),
  )

  // Userinfo failure → auth_error=userinfo_failed
  await mockFail('/oauth/userinfo', 500)
  const uiFail = await oauthSignIn(makeJar(), { sub: 'fail_ui', email: 'fu@example.com', returnTo: '/dashboard' })
  check(
    'userinfo failure → auth_error=userinfo_failed',
    uiFail.cbRes.status === 302 && uiFail.cbRes.headers.get('location') === '/dashboard?auth_error=userinfo_failed',
    uiFail.cbRes.headers.get('location'),
  )
}

section('Ada AI OAuth sign-in → first-party session cookie → revoke → /api/me')
{
  await mockReset()
  const jar = makeJar()
  const { cbRes } = await oauthSignIn(jar, {
    sub: 'user_alice',
    email: ALICE,
    name: 'Alice',
    returnTo: '/models/glm-5-2/providers#results',
  })
  check(
    'callback redirects back to returnTo',
    cbRes.status === 302 && cbRes.headers.get('location') === '/models/glm-5-2/providers#results',
    `${cbRes.status} ${cbRes.headers.get('location')}`,
  )
  check('oauth_tx cookie cleared after callback', !jar.names().includes('__Secure-brc.oauth_tx'), jar.names().join(','))
  const tok = jar.attrs('__Secure-brc.session')
  check(
    'session cookie is HttpOnly + Secure + SameSite=Lax + Path=/, no Partitioned/Domain',
    jar.names().includes('__Secure-brc.session') &&
      tok.has('httponly') &&
      tok.has('secure') &&
      tok.has('samesite=lax') &&
      tok.has('path=/') &&
      !tok.has('partitioned') &&
      ![...tok].some((a) => a.startsWith('domain=')),
    [...tok].join('; '),
  )

  // Allow waitUntil revoke to flush.
  await new Promise((r) => setTimeout(r, 150))
  const log = await mockLog()
  check('callback revoked the one-time SSO token at /oauth/revoke', log.some((l) => l.method === 'REVOKE' && l.path === '/oauth/revoke' && l.revoked))

  await mockReset()
  const me = await call(jar, 'GET', '/api/me')
  check(
    'GET /api/me → ada:user_alice, email, name',
    me.status === 200 &&
      me.json?.user?.id === 'ada:user_alice' &&
      me.json?.user?.email === ALICE &&
      me.json?.user?.name === 'Alice',
    me.text,
  )
  const logAfterMe = await mockLog()
  check('/api/me makes zero upstream calls', !logAfterMe.some((l) => l.path === '/oauth/userinfo'), JSON.stringify(logAfterMe))

  // Tampered session cookie → signed out
  const badJar = makeJar()
  badJar.set('__Secure-brc.session', jar.get('__Secure-brc.session').slice(0, -4) + 'XXXX')
  const badMe = await call(badJar, 'GET', '/api/me')
  check('tampered session cookie → user null', badMe.status === 200 && badMe.json?.user === null, badMe.text)

  // Missing name in userinfo falls back to email prefix
  const noNameJar = makeJar()
  await oauthSignIn(noNameJar, { sub: 'user_noname', email: `prefix-${RUN}@example.com`, name: undefined })
  const noNameMe = await call(noNameJar, 'GET', '/api/me')
  check(
    'missing userinfo name falls back to email prefix',
    noNameMe.json?.user?.name === `prefix-${RUN}`,
    noNameMe.text,
  )
}

section('Publish → stored aggregates recomputed → listed')
{
  const jar = makeJar()
  await oauthSignIn(jar, { sub: 'user_alice', email: ALICE, name: 'Alice' })
  check('sign-in (Ada AI OAuth) → session cookie set', jar.names().includes('__Secure-brc.session'), jar.names().join(','))

  const payload = samplePayload()
  // A browser publish cannot claim to be a Worker-executed run, whatever it sends.
  const expected = aggOf(payload)
  const pub = await call(jar, 'POST', '/api/models/glm-5-2/results', { ...payload, source: 'scheduled' })
  const r = pub.json?.result
  check('publish → 201 with result', pub.status === 201 && r?.id, `${pub.status} ${pub.text.slice(0, 200)}`)
  check(
    'source is server-set: a publish body claiming source=scheduled is stored as publish',
    r?.source === 'publish',
    JSON.stringify(r && { source: r.source }),
  )
  check(
    'ttftMs recomputed as median of ttft samples',
    r && Math.abs(r.ttftMs - expected.ttftMs) < 1e-9,
    `${r?.ttftMs} vs ${expected.ttftMs}`,
  )
  check(
    'tokensPerSec recomputed as median of speed samples',
    r && Math.abs(r.tokensPerSec - expected.tokensPerSec) < 1e-9,
    `${r?.tokensPerSec} vs ${expected.tokensPerSec}`,
  )
  check(
    'latencyMs recomputed as median of speed totalMs',
    r && Math.abs(r.latencyMs - expected.latencyMs) < 1e-9,
    `${r?.latencyMs} vs ${expected.latencyMs}`,
  )
  const totalTokens = payload.samples.reduce((n, s) => n + s.outputTokens + s.promptTokens, 0)
  check('totalTokens summed from samples', r?.totalTokens === totalTokens, `${r?.totalTokens} vs ${totalTokens}`)
  check(
    'result has 8-hex userTag, no userId, mine=true',
    r && /^[0-9a-f]{8}$/.test(r.userTag) && !('userId' in r) && r.mine === true,
    JSON.stringify(r && { tag: r.userTag, mine: r.mine }),
  )
  check('samples round-trip', JSON.stringify(r?.samples) === JSON.stringify(payload.samples))
  check('region is null or ISO country', r && (r.region === null || /^[A-Z]{2}$/.test(r.region)), String(r?.region))

  const again = await call(jar, 'POST', '/api/models/glm-5-2/results', {
    ...payload,
    samples: payload.samples.map((s, i) => ({ ...s, ttftMs: s.ttftMs + 5 + i })),
  })
  const r2 = again.json?.result
  if (pub.status === 201) acceptedBefore++
  if (again.status === 201) acceptedBefore++
  check(
    're-publishing the same endpoint identity → 201 and replaces the old id',
    again.status === 201 && again.json?.replaced?.length === 1 && again.json.replaced[0] === r.id && r2?.id !== r.id,
    again.text.slice(0, 160),
  )
  const other = await call(jar, 'POST', '/api/models/glm-5-2/results', { ...payload, providerLabel: 'Another box' })
  if (other.status === 201) acceptedBefore++
  check(
    'a different label is a different endpoint → nothing replaced',
    other.status === 201 && other.json?.replaced?.length === 0,
    other.text.slice(0, 160),
  )
  // History: the superseded run stays in the table — it only left the listings.
  const hist = await call(jar, 'GET', `/api/results/${r.id}/history`)
  check(
    'the superseded run stays as history: /history lists the endpoint’s series oldest first, samples included',
    hist.status === 200 &&
      hist.json?.results?.length === 2 &&
      hist.json.results[0].id === r.id &&
      hist.json.results[1].id === r2?.id &&
      Array.isArray(hist.json.results[0].samples) &&
      hist.json.results.every((x) => x.mine === true),
    hist.text.slice(0, 120),
  )
  const histAnon = await call(makeJar(), 'GET', `/api/results/${r.id}/history`)
  check('…anonymously the same series, mine=false', histAnon.status === 200 && histAnon.json?.results?.length === 2 && histAnon.json.results.every((x) => x.mine === false), `${histAnon.status}`)
  const histNone = await call(makeJar(), 'GET', '/api/results/no-such-id/history')
  check('history of an unknown result → 404', histNone.status === 404, `${histNone.status}`)

  const mine = await call(jar, 'GET', '/api/models/glm-5-2/results')
  check(
    'owner listing marks result mine=true',
    mine.json?.results?.length === 2 && mine.json.results.every((x) => x.mine === true),
    mine.text.slice(0, 120),
  )
  const anon = makeJar()
  const pubList = await call(anon, 'GET', '/api/models/glm-5-2/results')
  const pr = pubList.json?.results?.[0]
  check(
    'anonymous listing: mine=false, no userId',
    pubList.json?.results?.length === 2 && pr.mine === false && !('userId' in pr),
    JSON.stringify(pr && { mine: pr.mine }),
  )
  const summary = await call(anon, 'GET', '/api/results/summary')
  check(
    'summary has the model with count 2',
    summary.json?.models?.['glm-5-2']?.count === 2 && summary.json.models['glm-5-2'].bestTokensPerSecond === expected.tokensPerSec,
    summary.text,
  )
  const all = await call(anon, 'GET', '/api/results')
  check(
    'GET /api/results: every public row across models, anonymously — no userId, mine=false',
    all.status === 200 &&
      Array.isArray(all.json?.results) &&
      all.json.results.filter((r) => r.modelId === 'glm-5-2').length === 2 &&
      all.json.results.every((r) => r.visibility === 'public' && r.mine === false && !('userId' in r)),
    `${all.status} ${all.text.slice(0, 100)}`,
  )
  const allMine = await call(jar, 'GET', '/api/results')
  check(
    '…and for their publisher the same rows say mine=true',
    allMine.status === 200 && allMine.json?.results?.filter((r) => r.modelId === 'glm-5-2').every((r) => r.mine === true),
    allMine.text.slice(0, 100),
  )
}

section('Validation & limits')
{
  const jar = makeJar()
  await oauthSignIn(jar, { sub: 'user_alice', email: ALICE, name: 'Alice' })
  const post = (b, h) => call(jar, 'POST', '/api/models/glm-5-2/results', b, h)
  const expect400 = async (name, b, field) => {
    const res = await post(b)
    check(
      name,
      res.status === 400 && res.json?.error?.code === 'VALIDATION' && (!field || res.json.error.field === field),
      `${res.status} ${res.text.slice(0, 100)}`,
    )
  }
  const notJson = await post('{nope')
  check('not JSON → 400 INVALID_JSON', notJson.status === 400 && notJson.json?.error?.code === 'INVALID_JSON', notJson.text.slice(0, 100))
  await expect400('sample count must equal 2×reps', { ...samplePayload(), reps: 2 })
  await expect400('unknown model in body → 400', samplePayload('not-a-model'), 'modelId')
  await expect400('bad protocol', { ...samplePayload(), protocol: 'grpc' }, 'protocol')
  await expect400(
    'the scheduled-run client label is reserved for the Worker',
    { ...samplePayload(), client: 'Cloudflare Workers (scheduled)' },
    'client',
  )
  await expect400('host must not include scheme/path', { ...samplePayload(), baseUrlHost: 'https://api.x.com/v1' }, 'baseUrlHost')
  await expect400(
    'ttft out of bounds',
    (() => {
      const p = samplePayload()
      p.samples[0].ttftMs = 1e9
      return p
    })(),
    'sample.ttftMs',
  )
  await expect400(
    'non-finite number (1e999 → Infinity)',
    JSON.parse(
      '{"modelId":"glm-5-2","protocol":"openai","providerLabel":"x","providerModelId":"y","reps":1,"samples":[{"task":"ttft","rep":1,"ttftMs":1e999,"totalMs":1,"outputTokens":1,"promptTokens":1,"tokensPerSec":1},{"task":"speed","rep":1,"ttftMs":1,"totalMs":1,"outputTokens":1,"promptTokens":1,"tokensPerSec":1}]}',
    ),
    'sample.ttftMs',
  )
  await expect400(
    'totalMs < ttftMs rejected',
    (() => {
      const p = samplePayload()
      p.samples[0].totalMs = p.samples[0].ttftMs - 5
      return p
    })(),
  )
  await expect400('label too long', { ...samplePayload(), providerLabel: 'x'.repeat(65) }, 'providerLabel')
  await expect400(
    'duplicate rep rejected',
    (() => {
      const p = samplePayload()
      p.samples[1].rep = 1
      return p
    })(),
  )
  const mismatch = await post({ ...samplePayload('glm-5-2-air') })
  check('path/body model mismatch → 400', mismatch.status === 400 && mismatch.json?.error?.field === 'modelId', mismatch.text.slice(0, 100))
  const big = await post(JSON.stringify({ ...samplePayload(), providerLabel: 'x'.repeat(70_000) }).slice(0, 70_000))
  check(
    'oversized body → 413',
    big.status === 413 && big.json?.error?.code === 'PAYLOAD_TOO_LARGE',
    `${big.status} ${big.text.slice(0, 80)}`,
  )
  const xs = await post(samplePayload(), { origin: 'https://evil.example' })
  check('cross-origin publish → 403', xs.status === 403, `${xs.status}`)
}

section('Rate limit (counts publish events, not stored rows)')
{
  const jar = makeJar()
  await oauthSignIn(jar, { sub: 'user_alice', email: ALICE, name: 'Alice' })
  let last = null
  let accepted = 0
  for (let i = 0; i < 40; i++) {
    last = await call(jar, 'POST', '/api/models/glm-5-2/results', samplePayload())
    if (last.status === 201) accepted++
    else break
  }
  // Every publish here has the same endpoint identity, so each one *replaces* the previous row.
  check(
    'replacing publishes still hit the hourly limit → 429 RATE_LIMITED with Retry-After',
    last.status === 429 && last.json?.error?.code === 'RATE_LIMITED' && /\d+/.test(last.headers.get('retry-after') ?? ''),
    `${last.status} ${last.text.slice(0, 80)} retry-after=${last.headers.get('retry-after')}`,
  )
  check(
    'exactly 30 publish events accepted within the hour (3 earlier + this loop)',
    acceptedBefore + accepted === 30,
    `earlier=${acceptedBefore} loop=${accepted}`,
  )
  const list = await call(jar, 'GET', '/api/models/glm-5-2/results')
  check('but only one row per endpoint identity is stored', list.json?.results?.length === 2, String(list.json?.results?.length))
}

section('Publish tokens (the CLI)')
{
  const cli = makeJar() // no cookies — the CLI with a bearer token
  const anon = await call(cli, 'POST', '/api/tokens', { name: 'x' }, { authorization: 'Bearer nope' })
  check('creating a token needs a session (a bearer that is not ours is ignored) → 401', anon.status === 401, `${anon.status}`)

  const carol = makeJar() // fresh user → a fresh publish budget (the rate-limit section above spent Alice's)
  await oauthSignIn(carol, { sub: 'user_carol', email: CAROL, name: 'Carol' })
  const bad = await call(carol, 'POST', '/api/tokens', { name: '   ' })
  check(
    'empty name → 400 VALIDATION on field "name"',
    bad.status === 400 && bad.json?.error?.field === 'name',
    `${bad.status} ${bad.text.slice(0, 80)}`,
  )
  const created = await call(carol, 'POST', '/api/tokens', { name: 'gha-nightly' })
  const secret = created.json?.secret ?? ''
  check(
    'create → 201 with a brc_pub_ plaintext secret',
    created.status === 201 && /^brc_pub_[A-Za-z0-9_-]{43}$/.test(secret),
    created.text.slice(0, 100),
  )
  const list = await call(carol, 'GET', '/api/tokens')
  const listed = (list.json?.tokens ?? []).find((t) => t.id === created.json?.token?.id)
  check(
    'list shows name/dates only — no hash, no secret',
    listed?.name === 'gha-nightly' &&
      listed.lastUsedAt === null &&
      !('secret' in (listed ?? {})) &&
      !('tokenHash' in (listed ?? {})) &&
      !list.text.includes(secret),
  )

  const pub = await call(
    cli,
    'POST',
    '/api/models/glm-5-2/results',
    { ...samplePayload('glm-5-2', 2), providerLabel: 'Z.ai (CLI)' },
    { authorization: `Bearer ${secret}`, origin: null },
  )
  check(
    'publish with only a Bearer token, no cookies, no Origin → 201',
    pub.status === 201 && pub.json?.result?.mine === true,
    `${pub.status} ${pub.text.slice(0, 120)}`,
  )
  const seenByAlice = await call(carol, 'GET', '/api/models/glm-5-2/results')
  check(
    'the CLI result is attributed to the token owner (mine: true for Carol)',
    seenByAlice.json.results.some((r) => r.id === pub.json?.result?.id && r.mine === true),
  )
  const list2 = await call(carol, 'GET', '/api/tokens')
  check('lastUsedAt stamped after use', (list2.json?.tokens ?? []).find((t) => t.id === created.json?.token?.id)?.lastUsedAt !== null)

  const wrong = await call(cli, 'POST', '/api/models/glm-5-2/results', samplePayload('glm-5-2', 2), {
    authorization: `Bearer ${secret.slice(0, -2)}xx`,
    origin: null,
  })
  check('unknown token → 401 INVALID_TOKEN', wrong.status === 401 && wrong.json?.error?.code === 'INVALID_TOKEN', `${wrong.status}`)
  const del = await call(cli, 'DELETE', `/api/results/${pub.json?.result?.id}`, undefined, {
    authorization: `Bearer ${secret}`,
    origin: null,
  })
  check('a token cannot delete results (publish-only) → 401', del.status === 401, `${del.status}`)

  const dave = makeJar()
  await oauthSignIn(dave, { sub: 'user_dave', email: DAVE, name: 'Dave' })
  const notMine = await call(dave, 'DELETE', `/api/tokens/${created.json?.token?.id}`)
  check("Dave cannot revoke Carol's token → 404", notMine.status === 404, `${notMine.status}`)
  const rev = await call(carol, 'DELETE', `/api/tokens/${created.json?.token?.id}`)
  check('revoke → 200', rev.status === 200 && rev.json?.ok === true, `${rev.status}`)
  const again = await call(carol, 'DELETE', `/api/tokens/${created.json?.token?.id}`)
  check('revoking twice → 404', again.status === 404, `${again.status}`)
  const afterRevoke = await call(cli, 'POST', '/api/models/glm-5-2/results', samplePayload('glm-5-2', 2), {
    authorization: `Bearer ${secret}`,
    origin: null,
  })
  check(
    'revoked token → 401 INVALID_TOKEN',
    afterRevoke.status === 401 && afterRevoke.json?.error?.code === 'INVALID_TOKEN',
    `${afterRevoke.status}`,
  )
  const list3 = await call(carol, 'GET', '/api/tokens')
  check(
    'revoked token still listed with revokedAt (so the UI can say so)',
    (list3.json?.tokens ?? []).find((t) => t.id === created.json?.token?.id)?.revokedAt !== null,
  )
}

section('Models from Hugging Face: lookup, add, publish under the new page')
{
  const anonLookup = await call(makeJar(), 'POST', '/api/models/lookup', { hfId: 'Qwen/Qwen3-32B' })
  check('lookup needs a session → 401', anonLookup.status === 401, `${anonLookup.status}`)
  const anonAdd = await call(makeJar(), 'POST', '/api/models', { hfId: 'Qwen/Qwen3-32B' })
  check('add needs a session → 401', anonAdd.status === 401, `${anonAdd.status}`)
  const before = await call(undefined, 'GET', '/api/models')
  check(
    'GET /api/models is public; Qwen/Qwen3-32B is not there yet',
    before.status === 200 && Array.isArray(before.json?.models) && !before.json.models.some((m) => m.id === 'qwen--qwen3-32b'),
    `${before.status} ${before.text.slice(0, 80)}`,
  )
  const unknown = await call(undefined, 'GET', '/api/models/qwen--qwen3-32b/results')
  check(
    'its results endpoint is 404 before it is added',
    unknown.status === 404 && unknown.json?.error?.code === 'NOT_FOUND',
    `${unknown.status}`,
  )

  const alice = makeJar()
  await oauthSignIn(alice, { sub: 'user_alice', email: ALICE, name: 'Alice' })
  const malformed = await call(alice, 'POST', '/api/models/lookup', { hfId: 'not an id!' })
  check(
    'malformed id → 400 VALIDATION',
    malformed.status === 400 && malformed.json?.error?.code === 'VALIDATION' && malformed.json?.error?.field === 'hfId',
    `${malformed.status} ${malformed.text.slice(0, 100)}`,
  )
  const missing = await call(alice, 'POST', '/api/models/lookup', { hfId: 'Test/DoesNotExist' })
  check(
    'unknown repository → 404 MODEL_NOT_FOUND (the Hub 401s for private and unknown alike)',
    missing.status === 404 && missing.json?.error?.code === 'MODEL_NOT_FOUND' && /private/.test(missing.json?.error?.message ?? ''),
    `${missing.status} ${missing.text.slice(0, 120)}`,
  )
  const image = await call(alice, 'POST', '/api/models/lookup', { hfId: 'Test/Image-Model' })
  check(
    'text-to-image → 422 UNSUPPORTED_PIPELINE',
    image.status === 422 && image.json?.error?.code === 'UNSUPPORTED_PIPELINE' && /text to image/.test(image.json?.error?.message ?? ''),
    `${image.status} ${image.text.slice(0, 120)}`,
  )
  const notJson = await call(alice, 'POST', '/api/models/lookup', 'nope')
  check('non-JSON body → 400 INVALID_JSON', notJson.status === 400 && notJson.json?.error?.code === 'INVALID_JSON', `${notJson.status}`)
  const noId = await call(alice, 'POST', '/api/models/lookup', { id: 'Qwen/Qwen3-32B' })
  check('missing hfId → 400 VALIDATION', noId.status === 400 && noId.json?.error?.code === 'VALIDATION', `${noId.status}`)

  // A publish token counts as well: the CLI gives a model its page on the way to publishing (no cookies, no Origin).
  const tok = await call(alice, 'POST', '/api/tokens', { name: 'cli-adds-pages' })
  const viaToken = await call(makeJar(), 'POST', '/api/models', { hfId: 'Test/Gated' }, { authorization: `Bearer ${tok.json?.secret ?? ''}`, origin: null })
  check(
    'add with only a publish token → 201, the page exists',
    viaToken.status === 201 && viaToken.json?.model?.id === 'test--gated' && viaToken.json?.created === true,
    `${viaToken.status} ${viaToken.text.slice(0, 100)}`,
  )
  const viaTokenAgain = await call(makeJar(), 'POST', '/api/models', { hfId: 'Test/Gated' }, { authorization: `Bearer ${tok.json?.secret ?? ''}`, origin: null })
  check('…and again → 200, created: false (idempotent)', viaTokenAgain.status === 200 && viaTokenAgain.json?.created === false, `${viaTokenAgain.status}`)
  // Well-formed but unknown: a malformed one is not even recognised as a token (→ requireUser → 401 UNAUTHORIZED).
  const badTok = await call(makeJar(), 'POST', '/api/models', { hfId: 'Test/NoConfig' }, { authorization: `Bearer ${tok.json.secret.slice(0, -2)}xx`, origin: null })
  check(
    'an invalid token → 401 INVALID_TOKEN, nothing added',
    badTok.status === 401 && badTok.json?.error?.code === 'INVALID_TOKEN' && !(await call(undefined, 'GET', '/api/models')).json.models.some((m) => m.id === 'test--noconfig'),
    `${badTok.status} ${badTok.text.slice(0, 80)}`,
  )

  // Lowercase on purpose: the Hub resolves ids case-insensitively and answers with the canonical id.
  const look = await call(alice, 'POST', '/api/models/lookup', { hfId: 'qwen/qwen3-32b' })
  const l = look.json?.lookup
  check(
    'lookup → canonical id, name, creator, pipeline, context window 40 960, licence tag, slug; not existing yet',
    look.status === 200 &&
      l?.hfId === 'Qwen/Qwen3-32B' &&
      l?.name === 'Qwen3-32B' &&
      l?.creator === 'Qwen' &&
      l?.pipelineTag === 'text-generation' &&
      l?.contextWindow === 40960 &&
      l?.slug === 'qwen--qwen3-32b' &&
      Array.isArray(l?.tags) &&
      l.tags.includes('Apache-2.0') &&
      l.tags.includes('Conversational') &&
      l?.gated === false &&
      l?.existing === undefined,
    JSON.stringify(l),
  )
  check('lookup: downloads and likes from the Hub', l?.downloads === 2345678 && l?.likes === 321, `${l?.downloads} ${l?.likes}`)
  const gated = (await call(alice, 'POST', '/api/models/lookup', { hfId: 'Test/Gated' })).json?.lookup
  check(
    'gated repository → gated: true, context window unknown, licence tag shown',
    gated?.gated === true && gated?.contextWindow === null && gated?.slug === 'test--gated' && gated?.tags?.includes('Custom licence'),
    JSON.stringify(gated),
  )
  const noConfig = (await call(alice, 'POST', '/api/models/lookup', { hfId: 'Test/NoConfig' })).json?.lookup
  check(
    'repository without config.json → context window unknown, pipeline still known',
    noConfig?.contextWindow === null && noConfig?.pipelineTag === 'text-generation',
    JSON.stringify(noConfig),
  )
  const multimodal = (await call(alice, 'POST', '/api/models/lookup', { hfId: 'Test/Multimodal' })).json?.lookup
  check(
    'image-text-to-text is accepted; context window read from text_config',
    multimodal?.pipelineTag === 'image-text-to-text' &&
      multimodal?.contextWindow === 32768 &&
      multimodal?.tags?.includes('Image · Text → Text'),
    JSON.stringify(multimodal),
  )

  const added = await call(alice, 'POST', '/api/models', { hfId: 'Qwen/Qwen3-32B' })
  const m = added.json?.model
  check(
    'add → 201, created: true, origin huggingface, providerModelId = Hub id, context window 40 960',
    added.status === 201 &&
      added.json?.created === true &&
      m?.id === 'qwen--qwen3-32b' &&
      m?.hfId === 'Qwen/Qwen3-32B' &&
      m?.origin === 'huggingface' &&
      m?.providerModelId === 'Qwen/Qwen3-32B' &&
      m?.contextWindow === 40960 &&
      m?.creator === 'Qwen' &&
      m?.name === 'Qwen3-32B',
    JSON.stringify(m),
  )
  check(
    'added model: maxOutputTokens and prices unknown, text tag, description names the Hub',
    m?.maxOutputTokens === null &&
      m?.priceInPerM == null &&
      m?.priceOutPerM == null &&
      m?.tags?.[0] === 'Text Generation' &&
      /Hugging Face Hub/.test(m?.description ?? ''),
    JSON.stringify(m?.tags),
  )
  const again = await call(alice, 'POST', '/api/models', { hfId: 'Qwen/Qwen3-32B' })
  check(
    'adding the same repository again → 200, created: false, same id',
    again.status === 200 && again.json?.created === false && again.json?.model?.id === 'qwen--qwen3-32b',
    `${again.status}`,
  )
  const lower = await call(alice, 'POST', '/api/models', { hfId: 'qwen/qwen3-32b' })
  check(
    'adding it under another casing is the same model',
    lower.status === 200 && lower.json?.created === false && lower.json?.model?.id === 'qwen--qwen3-32b',
    `${lower.status}`,
  )
  const after = await call(undefined, 'GET', '/api/models')
  const listed = (after.json?.models ?? []).map((x) => x.id)
  check(
    'GET /api/models lists every model on the site — built-in ones first (fixtures here), the added ones after, nothing repeated',
    JSON.stringify(listed.slice(0, 3)) === JSON.stringify(['glm-5-2', 'glm-5-2-air', 'glm-5-2-flash']) &&
      listed.includes('qwen--qwen3-32b') &&
      new Set(listed).size === listed.length,
    JSON.stringify(listed),
  )
  const existing = (await call(alice, 'POST', '/api/models/lookup', { hfId: 'Qwen/Qwen3-32B' })).json?.lookup
  check('lookup now reports existing = the model', existing?.existing?.id === 'qwen--qwen3-32b', JSON.stringify(existing?.existing?.id))
  const addImage = await call(alice, 'POST', '/api/models', { hfId: 'Test/Image-Model' })
  check(
    'adding an image model → 422, nothing stored',
    addImage.status === 422 && !(await call(undefined, 'GET', '/api/models')).json.models.some((x) => x.id === 'test--image-model'),
    `${addImage.status}`,
  )

  // A fresh account: Alice has long since hit the per-hour publish limit in the sections above.
  const frank = makeJar()
  await oauthSignIn(frank, { sub: 'user_frank', email: FRANK, name: 'Frank' })
  const payload = {
    ...samplePayload('qwen--qwen3-32b', 2),
    providerLabel: 'OpenRouter',
    baseUrlHost: 'openrouter.ai',
    providerModelId: 'qwen/qwen3-32b',
    client: 'Chrome · macOS',
  }
  const pub = await call(frank, 'POST', '/api/models/qwen--qwen3-32b/results', payload)
  const r = pub.json?.result
  check(
    'publishing under the new model → 201',
    pub.status === 201 && r?.modelId === 'qwen--qwen3-32b' && r?.providerModelId === 'qwen/qwen3-32b',
    `${pub.status} ${pub.text.slice(0, 120)}`,
  )
  const list = await call(undefined, 'GET', '/api/models/qwen--qwen3-32b/results')
  check(
    'its public results list shows the row (not mine for a stranger)',
    list.status === 200 && list.json?.results?.some((x) => x.id === r?.id && x.mine === false),
    JSON.stringify(list.json?.results?.map((x) => x.id)),
  )
  const wrongModel = await call(frank, 'POST', '/api/models/qwen--qwen3-32b/results', samplePayload('glm-5-2', 2))
  check('a payload for another model id is rejected', wrongModel.status === 400, `${wrongModel.status}`)
  const summary = await call(undefined, 'GET', '/api/results/summary')
  check('summary includes the new model', summary.json?.models?.['qwen--qwen3-32b']?.count >= 1, JSON.stringify(summary.json))
  const stillUnknown = await call(frank, 'POST', '/api/models/test--never-added/results', samplePayload('test--never-added', 2))
  check(
    'a Hub-shaped id that was never added → 404 NOT_FOUND',
    stillUnknown.status === 404 && stillUnknown.json?.error?.code === 'NOT_FOUND',
    `${stillUnknown.status}`,
  )
}

section('Dashboard: my results across models + the token ledger')
{
  const alice = makeJar()
  await oauthSignIn(alice, { sub: 'user_alice', email: ALICE, name: 'Alice' })
  check('signed out: /api/me/results → 401', (await call(null, 'GET', '/api/me/results')).status === 401)
  check('signed out: /api/me/usage → 401', (await call(null, 'GET', '/api/me/usage')).status === 401)
  const mine = await call(alice, 'GET', '/api/me/results')
  check(
    'my results: everything Alice stored across models, marked mine, newest first',
    mine.status === 200 &&
      mine.json.results.length >= 2 &&
      mine.json.results.every((r) => r.mine === true && !('userId' in r)) &&
      new Set(mine.json.results.map((r) => r.modelId)).size >= 1 &&
      mine.json.results.every((r, i, a) => i === 0 || a[i - 1].createdAt >= r.createdAt),
    `${mine.status} ${mine.text.slice(0, 200)}`,
  )
  const page = makeJar()
  await oauthSignIn(page, { sub: 'user_alice', email: ALICE, name: 'Alice' })
  const pageMine = (await call(page, 'GET', '/api/models/glm-5-2/results')).json.results.filter((r) => r.mine)
  const dashIds = new Set(mine.json.results.map((r) => r.id))
  check(
    'every row the model page marks as hers is on her dashboard',
    pageMine.length > 0 && pageMine.every((r) => dashIds.has(r.id)),
    `${pageMine.length} rows`,
  )

  const empty = await call(alice, 'GET', '/api/me/usage')
  check('the ledger starts empty', empty.status === 200 && JSON.stringify(empty.json.usage) === '[]', empty.text)
  const report = {
    providerLabel: 'My vLLM',
    baseUrlHost: 'vllm.example:8000',
    providerModelId: 'glm-5.2',
    modelId: 'glm-5-2',
    runs: 2,
    outputTokens: 4000,
    promptTokens: 600,
    estimatedRuns: 1,
  }
  const r1 = await call(alice, 'POST', '/api/me/usage', report)
  check(
    'report a run → 201 with the accumulated row',
    r1.status === 201 &&
      r1.json.usage.runs === 2 &&
      r1.json.usage.outputTokens === 4000 &&
      r1.json.usage.promptTokens === 600 &&
      r1.json.usage.estimatedRuns === 1 &&
      r1.json.usage.baseUrlHost === 'vllm.example:8000',
    r1.text,
  )
  const r2 = await call(alice, 'POST', '/api/me/usage', { ...report, runs: 1, outputTokens: 2000, promptTokens: 300, estimatedRuns: 0 })
  check(
    'a second report for the same endpoint × model adds to the row',
    r2.status === 201 &&
      r2.json.usage.runs === 3 &&
      r2.json.usage.outputTokens === 6000 &&
      r2.json.usage.promptTokens === 900 &&
      r2.json.usage.estimatedRuns === 1,
    r2.text,
  )
  const r3 = await call(alice, 'POST', '/api/me/usage', { ...report, providerModelId: 'glm-5-2-air', modelId: 'glm-5-2-air' })
  check('another model on the same endpoint is another row', r3.status === 201 && r3.json.usage.modelId === 'glm-5-2-air')
  const list = await call(alice, 'GET', '/api/me/usage')
  check(
    'GET lists both rows, most recent first',
    list.json.usage.length === 2 &&
      list.json.usage[0].modelId === 'glm-5-2-air' &&
      list.json.usage[1].runs === 3 &&
      typeof list.json.usage[1].lastAt === 'number',
    list.text,
  )

  const bob = makeJar()
  await oauthSignIn(bob, { sub: 'user_gina', email: `gina-${RUN}@example.com`, name: 'Gina' })
  check("another user's ledger is separate", (await call(bob, 'GET', '/api/me/usage')).json.usage.length === 0)

  const unknownModel = await call(alice, 'POST', '/api/me/usage', { ...report, modelId: 'nope' })
  check('unknown model → 404 NOT_FOUND', unknownModel.status === 404 && unknownModel.json.error.code === 'NOT_FOUND', unknownModel.text)
  const zero = await call(alice, 'POST', '/api/me/usage', { ...report, runs: 0 })
  check(
    'runs must be ≥ 1 → 400 VALIDATION on `runs`',
    zero.status === 400 && zero.json.error.code === 'VALIDATION' && zero.json.error.field === 'runs',
    zero.text,
  )
  const fractional = await call(alice, 'POST', '/api/me/usage', { ...report, outputTokens: 1.5 })
  check('token counts are integers → 400', fractional.status === 400 && fractional.json.error.field === 'outputTokens', fractional.text)
  const noHost = await call(alice, 'POST', '/api/me/usage', { ...report, baseUrlHost: 'https://vllm.example/v1' })
  check('baseUrlHost is a host, not a URL → 400', noHost.status === 400 && noHost.json.error.field === 'baseUrlHost', noHost.text)
  const missingLabel = await call(alice, 'POST', '/api/me/usage', { ...report, providerLabel: '' })
  check('a label is required → 400', missingLabel.status === 400 && missingLabel.json.error.field === 'providerLabel', missingLabel.text)
  const tooBig = await call(alice, 'POST', '/api/me/usage', 'x'.repeat(5000), { 'content-type': 'text/plain' })
  check(
    'body over 4 KB → 413 PAYLOAD_TOO_LARGE',
    tooBig.status === 413 && tooBig.json.error.code === 'PAYLOAD_TOO_LARGE',
    `${tooBig.status}`,
  )
  const notJson = await call(alice, 'POST', '/api/me/usage', '{nope', { 'content-type': 'text/plain' })
  check('invalid JSON → 400 INVALID_JSON', notJson.status === 400 && notJson.json.error.code === 'INVALID_JSON', notJson.text)
  check('nothing invalid reached the ledger', (await call(alice, 'GET', '/api/me/usage')).json.usage.length === 2)

  const cleared = await call(alice, 'DELETE', '/api/me/usage')
  check(
    'clear → 200 with the number of rows',
    cleared.status === 200 && cleared.json.ok === true && cleared.json.cleared === 2,
    cleared.text,
  )
  check('ledger empty afterwards', JSON.stringify((await call(alice, 'GET', '/api/me/usage')).json.usage) === '[]')
  check('clearing again → 0', (await call(alice, 'DELETE', '/api/me/usage')).json.cleared === 0)
}

section('Delete (owner only) & sign-out')
{
  const alice = makeJar()
  await oauthSignIn(alice, { sub: 'user_alice', email: ALICE, name: 'Alice' })
  const bob = makeJar()
  await oauthSignIn(bob, { sub: 'user_bob', email: BOB, name: 'Bob' })
  const list = await call(alice, 'GET', '/api/models/glm-5-2/results')
  const target = list.json.results.find((r) => r.mine).id
  const notMine = await call(bob, 'DELETE', `/api/results/${target}`)
  check("Bob cannot delete Alice's result → 404", notMine.status === 404, `${notMine.status}`)
  const mine = await call(alice, 'DELETE', `/api/results/${target}`)
  check('Alice deletes her result → 200', mine.status === 200 && mine.json?.ok === true, `${mine.status}`)
  const histGone = await call(alice, 'GET', `/api/results/${target}/history`)
  check('…and the endpoint’s whole history goes with it (history → 404)', histGone.status === 404, `${histGone.status}`)
  // A series addressed by an older run: deleting that run removes the series all the same.
  const h1 = await call(bob, 'POST', '/api/models/glm-5-2/results', { ...samplePayload('glm-5-2', 1), providerLabel: 'History box' })
  const h2 = await call(bob, 'POST', '/api/models/glm-5-2/results', { ...samplePayload('glm-5-2', 1), providerLabel: 'History box' })
  const viaOld = await call(bob, 'DELETE', `/api/results/${h1.json?.result?.id}`)
  const histAfter = await call(bob, 'GET', `/api/results/${h2.json?.result?.id}/history`)
  check(
    'deleting a superseded run removes its whole series — the newest run included',
    h1.status === 201 && h2.status === 201 && h2.json?.replaced?.[0] === h1.json?.result?.id && viaOld.status === 200 && histAfter.status === 404,
    `${h1.status} ${h2.status} ${viaOld.status} ${histAfter.status}`,
  )
  const after = await call(alice, 'GET', '/api/models/glm-5-2/results')
  check('deleted id is gone', !after.json.results.some((r) => r.id === target))
  check(
    'Bob sees the remaining rows as not his',
    (await call(bob, 'GET', '/api/models/glm-5-2/results')).json.results.every((r) => r.mine === false),
  )

  const out = await call(alice, 'POST', '/api/auth/sign-out', {})
  check('sign-out → 200', out.status === 200, `${out.status}`)
  check('session cookies cleared', !alice.header()?.includes('__Secure-brc.session='), alice.header())
  const me = await call(alice, 'GET', '/api/me')
  check('after sign-out /api/me → null', me.json?.user === null, me.text)
}

console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
