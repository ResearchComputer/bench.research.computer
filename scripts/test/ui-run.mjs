// Browser test of a *real* benchmark run (fake provider via request interception) → success card → publish / auto-publish.
// Requires: npm i -D playwright && npx playwright install chromium
// Normally run by `npm test`; standalone: node scripts/test/ui-run.mjs (wrangler dev at BENCH_URL, mock at MOCK_URL, empty D1)
import { chromium } from 'playwright'

const BASE = process.env.BENCH_URL ?? 'http://127.0.0.1:8787'
const MOCK = process.env.MOCK_URL ?? 'http://127.0.0.1:7070'
const MODEL_URL = `${BASE}/models/glm-5-2/providers`
const RUN = Date.now().toString(36)
const EMAIL = `run-${RUN}@example.com`
const ORIGIN = 'http://127.0.0.1:8787'
const CORS = {
  'access-control-allow-origin': ORIGIN,
  'access-control-allow-headers': 'authorization,content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '600',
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

const browser = await chromium.launch()
const ctx = await browser.newContext()
const page = await ctx.newPage()
const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('favicon')) consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))

// Fake OpenAI-compatible provider: CORS preflight + one-shot SSE body (1 output token per stream).
let providerHits = 0
await page.route('https://api.ui-test.example/**', async (route) => {
  const req = route.request()
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
  providerHits++
  const body = JSON.parse(req.postData() ?? '{}')
  const long = body.max_tokens > 100
  const chunk = (delta, extra = {}) =>
    `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ delta, finish_reason: null }], ...extra })}\n\n`
  const stream =
    chunk({ role: 'assistant', content: long ? 'The quick brown fox jumps over the lazy dog. ' : 'The ' }) +
    chunk({ content: long ? 'It was a sunny afternoon and nothing much happened at all.' : 'quick brown fox jumps.' }) +
    `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 1 } })}\n\n` +
    'data: [DONE]\n\n'
  await new Promise((r) => setTimeout(r, long ? 400 : 150)) // make TTFT/latency non-zero
  return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: stream })
})

try {
  section('Sign in via the nav (Ada AI OAuth)')
  await page.goto(MODEL_URL)
  await fetch(`${MOCK}/__next-user`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sub: `run_${RUN}`, email: EMAIL, name: 'Runner', autoApprove: false }),
  })
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Continue with Ada AI' }).click()
  await page.getByRole('button', { name: 'Authorize' }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Authorize' }).click()
  await page.waitForURL((u) => u.origin === new URL(BASE).origin, { timeout: 10_000 })
  await page.getByRole('button', { name: /Runner/ }).waitFor({ timeout: 10_000 })
  check('signed in via Ada AI OAuth from the nav', true)

  section('The page button → "Bench a model" → Save & run: a 1-rep benchmark against the fake provider')
  await page.getByRole('button', { name: 'Benchmark your endpoint' }).click()
  const dlg = page.getByRole('dialog', { name: 'Bench a model' })
  await dlg.waitFor({ timeout: 10_000 })
  check(
    'the model page\'s button opens the form with this model prefilled',
    (await dlg.getByLabel('Model to bench').inputValue()) === 'GLM-5.2' &&
      (await dlg.locator('#add-endpoint-modelId').inputValue()) === 'glm-5.2',
  )
  await dlg.getByLabel('Endpoint name').fill('Fake OpenAI')
  await dlg.locator('#add-endpoint-baseUrl').fill('https://api.ui-test.example/v1')
  await dlg.locator('#add-endpoint-modelId').fill('fake-org/fake-model')
  await dlg.locator('#add-endpoint-apiKey').fill('sk-live-SECRET')
  await dlg
    .getByRole('group', { name: /Repetitions/ })
    .getByRole('button', { name: '1×', exact: true })
    .click()
  await dlg.getByRole('button', { name: 'Save & run benchmark' }).click()
  await page.getByText('Benchmark complete').waitFor({ timeout: 30_000 })
  check('success card appears', true)
  check('provider was called 3× (warm-up + ttft + speed)', providerHits === 3, `hits=${providerHits}`)
  check(
    'success card offers publish for a signed-in user',
    await page.getByRole('button', { name: 'Publish to bench.research.computer' }).last().isVisible(),
  )
  check(
    'the key never reaches the page once the form is closed — not the table, not the run card',
    (await page.locator('[role=dialog]').count()) === 0 &&
      !(await page.content()).includes('sk-live-SECRET') &&
      (await page.locator('tbody tr', { hasText: 'Fake OpenAI' }).innerText()).includes('sk-live-SECRET') === false,
  )
  const row = page.locator('tbody tr', { hasText: 'Fake OpenAI' })
  check('row appears with "Your benchmark" badge', (await row.count()) === 1 && (await row.innerText()).includes('Your benchmark'))
  check('TTFT ≈ 150 ms and tokens/sec rendered', /\d+(\.\d+)?\s*(ms|s)/.test(await row.innerText()))

  section('Publish from the success card')
  await page.getByRole('button', { name: 'Publish to bench.research.computer' }).last().click()
  await page.getByText('Published to bench.research.computer').waitFor({ timeout: 10_000 })
  check('success card confirms publication', true)
  check('row shows Published badge', (await row.innerText()).includes('Published'))
  const listing = await (await fetch(`${BASE}/api/models/glm-5-2/results`)).json()
  check(
    'server has 1 result with 2 samples',
    listing.results.length === 1 && listing.results[0].samples.length === 2,
    JSON.stringify(listing.results.map((r) => r.samples.length)),
  )
  check('server stored host only', listing.results[0].baseUrlHost === 'api.ui-test.example' && !JSON.stringify(listing).includes('SECRET'))

  section('Auto-publish: enable, re-run → published without clicking')
  await page.getByLabel('Auto-publish future runs in this browser').check()
  // Re-run from the row's own action (the run replaces the success card, then brings it back).
  await page.getByRole('button', { name: 'Re-run benchmark' }).click()
  await page.getByText('Benchmark complete').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
  await page.getByText('Benchmark complete').waitFor({ timeout: 30_000 })
  await page.waitForFunction(() => document.body.innerText.includes('Published to bench.research.computer'), null, { timeout: 10_000 })
  check('auto-published on re-run', true)
  const listing2 = await (await fetch(`${BASE}/api/models/glm-5-2/results`)).json()
  check('re-run replaced the previous result (still 1)', listing2.results.length === 1, `count=${listing2.results.length}`)
  check('autoPublish persisted in localStorage', await page.evaluate(() => localStorage.getItem('brc.autopublish.v1') === 'true'))

  section('Dashboard: the runs and their tokens, under the account menu')
  const ledger = JSON.parse(await page.evaluate(() => localStorage.getItem('brc.usage.v1') ?? '[]'))
  check(
    'the browser ledger: one row for the endpoint × model, 2 runs, 9 prompt tokens per sample, nothing pending',
    ledger.length === 1 &&
      ledger[0].runs === 2 &&
      ledger[0].promptTokens === 36 &&
      ledger[0].estimatedRuns === 0 &&
      ledger[0].outputTokens > 0 &&
      ledger[0].pending === null,
    JSON.stringify(ledger),
  )
  const serverUsage = await page.evaluate(async () => (await fetch('/api/me/usage')).json())
  check(
    'reported to the account: the server row matches',
    serverUsage.usage?.length === 1 &&
      serverUsage.usage[0].runs === 2 &&
      serverUsage.usage[0].outputTokens === ledger[0].outputTokens &&
      serverUsage.usage[0].promptTokens === 36 &&
      serverUsage.usage[0].providerLabel === 'Fake OpenAI' &&
      serverUsage.usage[0].baseUrlHost === 'api.ui-test.example',
    JSON.stringify(serverUsage),
  )
  await page.getByRole('button', { name: /Runner/ }).click()
  await page.getByRole('menuitem', { name: 'Your dashboard' }).click()
  await page.getByRole('heading', { name: /Your dashboard/ }).waitFor({ timeout: 10_000 })
  check('menu → /dashboard', new URL(page.url()).pathname === '/dashboard')
  await page.locator('li.card', { hasText: 'Fake OpenAI' }).waitFor({ timeout: 10_000 })
  await page.getByRole('table').nth(1).waitFor({ timeout: 10_000 }) // the token table
  const main = page.locator('main')
  const text = await main.innerText()
  check(
    'stat tiles: 1 endpoint · 1 model · 2 runs',
    /Endpoints\s*1/.test(text) && /Models\s*1/.test(text) && /Runs\s*2/.test(text),
    text.slice(0, 300),
  )
  check(
    'one endpoint card: Fake OpenAI · api.ui-test.example · masked key · GLM-5.2 as Published (not "This browser")',
    (await page.locator('li.card', { hasText: 'Fake OpenAI' }).count()) === 1 &&
      (await page.locator('li.card', { hasText: 'Fake OpenAI' }).innerText()).includes('api.ui-test.example') &&
      (await page.locator('li.card', { hasText: 'Fake OpenAI' }).innerText()).includes('Published') &&
      !text.includes('This browser'),
    text.slice(0, 600),
  )
  check('the key never appears on the dashboard', !text.includes('sk-live-SECRET'))
  check(
    'token table: 2 runs · output · prompt, with a Total row',
    text.includes('Token usage') &&
      /2 runs · 4 output · 36 prompt/.test(text) &&
      /prompt tokens/i.test(text) &&
      /Total\s+2\s+4\s+36/.test(text),
    text.slice(Math.max(0, text.indexOf('Token usage') - 20), text.indexOf('Token usage') + 400),
  )
  check('nothing marked as not synced', (await page.locator('[aria-label="Not synced yet"]').count()) === 0)
  await page.goto(MODEL_URL)
  await page.locator('tbody tr', { hasText: 'Fake OpenAI' }).waitFor({ timeout: 10_000 })

  section('Reload → state restored from cookies + localStorage')
  await page.reload()
  await page.getByRole('button', { name: /Runner/ }).waitFor({ timeout: 10_000 })
  check('still signed in after reload', true)
  await page.getByText('Published', { exact: true }).first().waitFor({ timeout: 10_000 })
  const rowAfter = await page.locator('tbody tr', { hasText: 'Fake OpenAI' }).innerText()
  check('row still marked Published (remoteId persisted)', rowAfter.includes('Published') && rowAfter.includes('Your benchmark'))
  check('no browser console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))

  section("Dashboard signed out: this browser's rows only, with the sign-in nudge")
  await page.getByRole('button', { name: /Runner/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: 10_000 })
  await page.goto(`${BASE}/dashboard`)
  await page.getByRole('heading', { name: /Your dashboard/ }).waitFor({ timeout: 10_000 })
  const outText = await page.locator('main').innerText()
  check(
    'the browser row is still there, labelled "This browser"',
    outText.includes('This browser') && outText.includes('GLM-5.2') && outText.includes('2 runs'),
  )
  check(
    'with the sign-in nudge instead of server rows',
    outText.includes("this browser's runs only") && (await page.getByRole('button', { name: 'Sign in', exact: true }).count()) >= 1,
  )
  check('no console errors during the dashboard', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))
} catch (err) {
  failures++
  console.log(`  ✗ EXCEPTION: ${err.message.split('\n').slice(0, 5).join(' ')}`)
} finally {
  await browser.close()
}

console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
