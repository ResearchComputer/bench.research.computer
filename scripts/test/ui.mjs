// Browser test of the React UI (Ada AI OAuth sign-in modal, consent Deny/Authorize, publish/unpublish/delete,
// privacy, add a model from Hugging Face, account menu → Bench a model → Save & run, schedule dialog)
// against the Worker + mock Ada AI OAuth (+ mock Hub).
// Requires: npm i -D playwright && npx playwright install chromium
// Normally run by `npm test`; standalone: node scripts/test/ui.mjs (wrangler dev at BENCH_URL, mock at MOCK_URL, empty D1)
import { chromium } from 'playwright'

const BASE = process.env.BENCH_URL ?? 'http://127.0.0.1:8787'
const MOCK = process.env.MOCK_URL ?? 'http://127.0.0.1:7070'
const RUN = Date.now().toString(36)
const EMAIL = `ui-${RUN}@example.com`
const SUB = `ui_${RUN}`
const NAME = 'UI Tester'
const MODEL_URL = `${BASE}/models/glm-5-2/providers`

async function setNextUser({ sub = SUB, email = EMAIL, name = NAME, autoApprove = false } = {}) {
  await fetch(`${MOCK}/__next-user`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sub, email, name, autoApprove }),
  })
}

async function signInWithAda(page, user = {}) {
  await setNextUser({ ...user, autoApprove: false })
  await page.getByRole('button', { name: 'Continue with Ada AI' }).click()
  await page.getByRole('button', { name: 'Authorize' }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Authorize' }).click()
  await page.waitForURL((u) => u.origin === new URL(BASE).origin, { timeout: 10_000 })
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

// A measured result for a fake endpoint, as `useBenchmark` would have stored it.
const NOW = Date.now()
const samples = []
for (let rep = 1; rep <= 3; rep++)
  samples.push({ task: 'ttft', rep, ttftMs: 200 + rep, totalMs: 240 + rep, outputTokens: 6, promptTokens: 41, tokensPerSec: 25 })
for (let rep = 1; rep <= 3; rep++)
  samples.push({
    task: 'speed',
    rep,
    ttftMs: 190 + rep,
    totalMs: 2500 + rep * 10,
    outputTokens: 500,
    promptTokens: 41,
    tokensPerSec: 220 + rep,
  })
const ENDPOINT = {
  id: 'ep-ui-1',
  label: 'UI Test Provider',
  protocol: 'openai',
  baseUrl: 'https://api.ui-test.example/v1',
  apiKey: 'sk-test-SECRETKEY',
  modelId: 'zai-org/GLM-5.2',
  createdAt: NOW,
}
const RESULT = {
  id: 'res-ui-1',
  endpointId: ENDPOINT.id,
  modelId: 'glm-5-2',
  providerModelId: ENDPOINT.modelId,
  createdAt: NOW,
  ttftMs: 201,
  tokensPerSec: 221,
  latencyMs: 2510,
  samples,
  reps: 3,
  client: 'Node · Test',
}
const seed = async (page) =>
  page.addInitScript(
    ({ endpoint, result }) => {
      if (!localStorage.getItem('brc.results.v1')) {
        localStorage.setItem('brc.endpoints.v1', JSON.stringify([endpoint]))
        localStorage.setItem('brc.results.v1', JSON.stringify([result]))
      }
    },
    { endpoint: ENDPOINT, result: RESULT },
  )

const browser = await chromium.launch()
const ctx = await browser.newContext()
const page = await ctx.newPage()
const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))

try {
  await seed(page)

  section('Index page, signed out')
  // The homepage promise must be literally true: schedules run in the Worker with the user's key
  // (opt-in, sealed), and a signed-in browser reports its usage ledger without publishing.
  await page.goto(BASE)
  await page.waitForSelector('dl dt')
  const assurances = await page.locator('dl dt').allTextContents()
  check(
    'assurance names the schedule exception, no absolute "keys never leave your browser"',
    assurances.includes('Keys never leave your browser — unless you schedule'),
    assurances.join(' | '),
  )
  check(
    'assurance says "Nothing public unless you publish" (usage ledger uploads without publishing)',
    assurances.includes('Nothing public unless you publish'),
    assurances.join(' | '),
  )
  check(
    'footer does not claim keys never leave the device',
    !(await page.locator('footer').innerText()).includes('never leave your device;'),
  )

  section('Model page, signed out')
  // Every JS chunk the browser requests. The auth client (~170 KB) must not be among them until
  // the sign-in modal opens — it is a dynamic import, prefetched on modal open (scripts/test/bundle.mjs
  // guards the build; this guards the behaviour).
  const jsRequests = []
  page.on('request', (r) => {
    const { pathname } = new URL(r.url())
    if (pathname.startsWith('/assets/') && pathname.endsWith('.js')) jsRequests.push(pathname)
  })
  const authChunkRequested = () => jsRequests.some((p) => /better-auth|vanilla/.test(p))
  await page.goto(MODEL_URL)
  await page.waitForSelector('table')
  check('table renders the seeded "Your benchmark" row', (await page.getByText('UI Test Provider').count()) > 0)
  check('privacy: API key never rendered in full', !(await page.content()).includes('sk-test-SECRETKEY'))
  // The nav shows a skeleton until GET /api/me settles (the session cookie is HttpOnly, so the
  // browser cannot know without asking) — then "Sign in" for an anonymous visitor.
  await page.getByLabel('Checking session').waitFor({ state: 'detached', timeout: 10_000 })
  check('nav shows "Sign in" once the session lookup settles', await page.getByRole('button', { name: 'Sign in', exact: true }).isVisible())
  check('session lookup is one same-origin request (GET /api/me), no auth client fetched', !authChunkRequested(), jsRequests.join(', '))
  check('empty community state is quiet (no error)', (await page.getByText('Could not load published results').count()) === 0)
  const publishBtn = page.getByRole('button', { name: 'Sign in to publish this result' })
  check('row action offers "Sign in to publish this result"', (await publishBtn.count()) === 1)

  section('Listed providers, signed out (a directory row carries no numbers until somebody schedules one)')
  // A throwaway profile: clicking "Schedule" here is a pending action that would otherwise resume after the sign-up below.
  const dirCtx = await browser.newContext()
  const dirPage = await dirCtx.newPage()
  dirPage.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  dirPage.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  await dirPage.goto(MODEL_URL)
  await dirPage.waitForSelector('table')
  const listedRows = dirPage.getByText('no scheduled run yet')
  check(
    'six listed providers, each "no scheduled run yet"; no Sample badges anywhere',
    (await listedRows.count()) === 6 && (await dirPage.getByText('Sample', { exact: true }).count()) === 0,
    `${await listedRows.count()} rows`,
  )
  const zaiRow = dirPage.locator('tr').filter({ has: dirPage.getByRole('button', { name: 'Schedule Z.ai' }) })
  check(
    'Z.ai row: em dashes for TTFT / speed / latency, an Official endpoint badge, a site link',
    (await zaiRow.getByText('—').count()) === 3 &&
      (await zaiRow.getByText('Official endpoint').count()) === 1 &&
      (await zaiRow.getByRole('link', { name: /site/ }).count()) === 1,
  )
  check(
    'hero highlights show no provider while nothing is measured',
    (await dirPage.getByText('Fastest first token').locator('..').getByText('—').count()) === 1 &&
      (await dirPage.getByText('Highest output speed').locator('..').getByText('—').count()) === 1,
  )
  check(
    'providers stat says "6 listed"',
    (await dirPage.getByText('6 listed', { exact: true }).count()) === 1,
    (await dirPage.getByText(/listed/).allTextContents()).join(' | '),
  )
  check(
    'the table\'s own count line says "6 providers · 6 listed"',
    (await dirPage.getByText(/6 providers · 6 listed/).count()) === 1,
    (await dirPage.getByText(/providers ·/).allTextContents()).join(' | '),
  )
  await zaiRow.getByRole('button', { name: 'Schedule Z.ai' }).click()
  await dirPage.waitForSelector('[role=dialog]')
  check(
    '"Schedule Z.ai" while signed out opens the sign-in modal with its intent',
    await dirPage.getByRole('heading', { name: 'Sign in to schedule recurring runs' }).isVisible(),
  )
  await dirCtx.close()

  section('Publish while signed out → Ada AI OAuth modal → Deny → Authorize → resumed publish')
  await publishBtn.click()
  await page.waitForSelector('[role=dialog]')
  check('modal headline is the intent', await page.getByRole('heading', { name: 'Sign in to publish your result' }).isVisible())
  check(
    'modal offers only Ada AI OAuth (no email/password or Create account tab)',
    (await page.getByRole('button', { name: 'Continue with Ada AI' }).isVisible()) &&
      (await page.locator('[role=dialog] input[type="email"], [role=dialog] input[type="password"]').count()) === 0 &&
      (await page.getByRole('button', { name: 'Create account' }).count()) === 0,
  )
  check('opening the modal never fetches a third-party auth SDK chunk', !authChunkRequested(), jsRequests.join(', '))
  await page.waitForTimeout(150)
  check(
    'modal autofocuses the "Continue with Ada AI" button',
    await page.evaluate(() => document.activeElement?.textContent?.includes('Continue with Ada AI') === true),
  )

  // Consent Deny path → redirects back with error alert in modal
  await setNextUser({ autoApprove: false })
  await page.getByRole('button', { name: 'Continue with Ada AI' }).click()
  await page.getByRole('link', { name: 'Deny' }).waitFor({ timeout: 10_000 })
  await page.getByRole('link', { name: 'Deny' }).click()
  await page.waitForURL((u) => u.origin === new URL(BASE).origin, { timeout: 10_000 })
  await page.getByRole('alert').filter({ hasText: /canceled/i }).waitFor({ timeout: 10_000 })
  check('denying consent returns to the page with the sign-in modal showing an error', await page.locator('[role=dialog]').isVisible())
  check('auth_error query parameter is stripped from the address bar', !new URL(page.url()).searchParams.has('auth_error'))

  // Retry → Authorize → resumes the pending publish across the full-page redirect
  await signInWithAda(page)
  const seededRow = page.locator('tbody tr', { hasText: 'UI Test Provider' })
  await seededRow.getByText('Published', { exact: true }).waitFor({ timeout: 10_000 })
  check('pending publish completed after OAuth redirect: row shows "Published"', await seededRow.getByText('Published', { exact: true }).isVisible())
  await page.getByRole('button', { name: /UI Tester/ }).waitFor({ timeout: 10_000 })
  check('nav shows the display name', await page.getByRole('button', { name: /UI Tester/ }).isVisible())
  check('email is not rendered in the page while menu is closed', !(await page.content()).includes(EMAIL))
  const cookies = await ctx.cookies()
  const token = cookies.find((c) => c.name === '__Secure-brc.session')
  check(
    'session cookie is first-party, HttpOnly, Secure, Lax',
    Boolean(token) && token.httpOnly && token.secure && token.sameSite === 'Lax' && token.domain === '127.0.0.1',
    JSON.stringify(token && { d: token.domain, h: token.httpOnly, s: token.secure, ss: token.sameSite }),
  )

  section('Details panel reflects published state')
  await page.locator('tbody tr', { hasText: 'UI Test Provider' }).first().locator('td').first().click()
  await page.waitForSelector('text=Yes — visible to everyone')
  check('details: Published → "Yes — visible to everyone"', await page.getByText('Yes — visible to everyone').isVisible())
  check(
    'details: key is masked',
    (await page.getByText(/sk-…|sk-\.\.\.|…/).count()) > 0 && !(await page.content()).includes('sk-test-SECRETKEY'),
  )

  section('Published row is visible to a different (anonymous) visitor')
  const other = await browser.newContext()
  const otherPage = await other.newPage()
  await otherPage.goto(MODEL_URL)
  await otherPage.locator('tbody tr', { hasText: 'UI Test Provider' }).waitFor({ timeout: 10_000 })
  const row = otherPage.locator('tbody tr', { hasText: 'UI Test Provider' })
  check('anonymous visitor sees the published row', (await row.count()) === 1)
  check('row shows publisher tag u/xxxxxxxx', /u\/[0-9a-f]{8}/.test(await row.innerText()), await row.innerText())
  check('row shows the endpoint host', (await row.innerText()).includes('api.ui-test.example'))
  check(
    'anonymous visitor cannot delete it',
    (await row.getByRole('button', { name: 'Remove from bench.research.computer' }).count()) === 0,
  )
  await row.click()
  await otherPage.waitForSelector('text=Endpoint host')
  check('details show samples', (await otherPage.locator('table').last().locator('tbody tr').count()) === 6)
  const html = await otherPage.content()
  check(
    'no API key or full URL leaked to other visitors',
    !html.includes('sk-test-SECRETKEY') && !html.includes('https://api.ui-test.example/v1'),
  )
  await other.close()

  section('"Benchmark your endpoint" while signed out → sign-in modal → the form follows, prefilled')
  const gateCtx = await browser.newContext()
  const gatePage = await gateCtx.newPage()
  gatePage.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  gatePage.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  await gatePage.goto(MODEL_URL)
  await gatePage.getByLabel('Checking session').waitFor({ state: 'detached', timeout: 10_000 })
  check('no endpoint form on the page itself, signed in or not', (await gatePage.locator('#add-endpoint, #apiKey').count()) === 0)
  await gatePage.getByRole('button', { name: 'Benchmark your endpoint' }).click()
  await gatePage.waitForSelector('[role=dialog]')
  check(
    'signed out: the sign-in modal opens with its intent, and no form',
    await gatePage.getByRole('heading', { name: 'Sign in to bench a model' }).isVisible() &&
      (await gatePage.getByLabel('Endpoint name').count()) === 0,
  )
  await signInWithAda(gatePage)
  const gateDlg = gatePage.getByRole('dialog', { name: 'Bench a model' })
  await gateDlg.waitFor({ timeout: 10_000 })
  check(
    'after signing in the "Bench a model" form opens with the model page\'s model prefilled',
    (await gateDlg.getByLabel('Model to bench').inputValue()) === 'GLM-5.2' &&
      (await gateDlg.locator('#add-endpoint-modelId').inputValue()) === 'glm-5.2',
  )
  await gatePage.keyboard.press('Escape')
  await gateCtx.close()

  section('Color theme: follows the device until the visitor chooses; the choice persists; themed before the first paint')
  const themeCtx = await browser.newContext({ colorScheme: 'dark' })
  const themePage = await themeCtx.newPage()
  // Records whether <html> got its theme before <body> existed, i.e. from the inline snippet rather than the app.
  // (Init scripts run before <html> exists, so the observer watches the document.)
  await themeCtx.addInitScript(() => {
    new MutationObserver((_, obs) => {
      if (!document.documentElement?.dataset.theme) return
      window.__themeSetBeforeBody = document.body === null
      obs.disconnect()
    }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-theme'] })
  })
  themePage.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  await themePage.goto(MODEL_URL)
  await themePage.waitForSelector('table')
  check(
    'a device asking for dark gets the dark theme — set while <head> was still parsing (no flash)',
    (await themePage.evaluate(() => document.documentElement.dataset.theme)) === 'dark' &&
      (await themePage.evaluate(() => window.__themeSetBeforeBody)) === true &&
      (await themePage.evaluate(() => localStorage.getItem('brc.theme.v1'))) === null,
  )
  await themePage.getByRole('button', { name: 'Color theme: System' }).click()
  const themeMenu = themePage.getByRole('menu', { name: 'Color theme' })
  check(
    'the control offers System · Light · Dark, with System checked',
    (await themeMenu.getByRole('menuitemradio').count()) === 3 &&
      (await themeMenu.getByRole('menuitemradio', { name: /^System/ }).getAttribute('aria-checked')) === 'true',
  )
  await themeMenu.getByRole('menuitemradio', { name: /^Light/ }).click()
  check(
    'choosing Light applies it at once and stores the choice',
    (await themePage.evaluate(() => document.documentElement.dataset.theme)) === 'light' &&
      (await themePage.evaluate(() => localStorage.getItem('brc.theme.v1'))) === 'light' &&
      (await themePage.getByRole('button', { name: 'Color theme: Light' }).count()) === 1,
  )
  await themePage.reload()
  await themePage.waitForSelector('table')
  check(
    'and it survives a reload, even though the device still asks for dark',
    (await themePage.evaluate(() => document.documentElement.dataset.theme)) === 'light' &&
      (await themePage.evaluate(() => window.__themeSetBeforeBody)) === true,
  )
  await themePage.getByRole('button', { name: 'Color theme: Light' }).click()
  await themePage.getByRole('menuitemradio', { name: /^System/ }).click()
  check(
    'back to System → the device decides again',
    (await themePage.evaluate(() => document.documentElement.dataset.theme)) === 'dark' &&
      (await themePage.evaluate(() => localStorage.getItem('brc.theme.v1'))) === 'system',
  )
  await themeCtx.close()
  const lightCtx = await browser.newContext({ colorScheme: 'light' })
  const lightPage = await lightCtx.newPage()
  await lightPage.goto(MODEL_URL)
  await lightPage.waitForSelector('table')
  check('a device asking for light gets the light theme', (await lightPage.evaluate(() => document.documentElement.dataset.theme)) === 'light')
  await lightCtx.close()

  section('Unpublish from the table, publish again while signed in')
  const unpub = page.getByRole('button', { name: 'Remove from bench.research.computer' })
  check('owner sees the unpublish action on the measured row', (await unpub.count()) === 1)
  await unpub.first().click()
  await page.getByRole('button', { name: 'Publish to bench.research.computer' }).waitFor({ timeout: 10_000 })
  check(
    'row action reverts to "Publish" after unpublish',
    (await page.getByRole('button', { name: 'Publish to bench.research.computer' }).count()) === 1,
  )
  const anonList = await (await fetch(`${BASE}/api/models/glm-5-2/results`)).json()
  check('server listing is empty again', anonList.results.length === 0, JSON.stringify(anonList))
  await page.getByRole('button', { name: 'Publish to bench.research.computer' }).click()
  await page.getByRole('button', { name: 'Remove from bench.research.computer' }).waitFor({ timeout: 10_000 })
  check(
    'published directly (no modal)',
    (await page.locator('[role=dialog]').count()) === 0 && (await page.locator('table').first().innerText()).includes('Published'),
  )

  section('Sign out → local row keeps its Published badge; read-only for others')
  await page.getByRole('button', { name: /UI Tester/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ timeout: 10_000 })
  check('nav back to "Sign in"', await page.getByRole('button', { name: 'Sign in', exact: true }).isVisible())
  const tableText = await page.locator('table').first().innerText()
  check('local row still shows "Your benchmark · Published"', tableText.includes('Your benchmark') && tableText.includes('Published'))

  section('Same account, another browser profile → community row is "yours" and deletable')
  const profileCtx = await browser.newContext()
  const profilePage = await profileCtx.newPage()
  await profilePage.goto(MODEL_URL)
  await profilePage.getByRole('button', { name: 'Sign in', exact: true }).click()
  await signInWithAda(profilePage)
  await profilePage.getByText('yours', { exact: true }).waitFor({ timeout: 10_000 })
  const mineRow = profilePage.locator('tbody tr', { hasText: 'UI Test Provider' })
  check('community row tagged "yours" for its publisher', (await mineRow.count()) === 1)
  check(
    'publisher gets a delete action',
    (await mineRow.getByRole('button', { name: 'Remove from bench.research.computer' }).count()) === 1,
  )
  await mineRow.getByRole('button', { name: 'Remove from bench.research.computer' }).click()
  await profilePage.locator('tbody tr', { hasText: 'UI Test Provider' }).waitFor({ state: 'detached', timeout: 10_000 })
  const after = await (await fetch(`${BASE}/api/models/glm-5-2/results`)).json()
  check('deleted from the server', after.results.length === 0)
  await profileCtx.close()

  section('Publish tokens dialog (lazy chunk, create → use → revoke)')
  const tokensCtx = await browser.newContext()
  const tokensPage = await tokensCtx.newPage()
  tokensPage.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  await tokensPage.goto(MODEL_URL)
  await tokensPage.getByRole('button', { name: 'Sign in', exact: true }).click()
  await signInWithAda(tokensPage)
  await tokensPage.getByRole('button', { name: /UI Tester/ }).waitFor({ timeout: 10_000 })
  const dialogChunk = () =>
    tokensPage.evaluate(() => performance.getEntriesByType('resource').some((e) => /TokensDialog[^/]*\.js/.test(e.name)))
  check('dialog chunk not loaded before the menu item is used', !(await dialogChunk()))
  await tokensPage.getByRole('button', { name: /UI Tester/ }).click()
  await tokensPage.getByRole('menuitem', { name: 'Publish tokens' }).click()
  await tokensPage.waitForSelector('[role=dialog]')
  await tokensPage.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /TokensDialog[^/]*\.js/.test(e.name)), null, {
    timeout: 10_000,
  })
  check('dialog opens from the account menu and loads its chunk on demand', await dialogChunk())
  await tokensPage.getByText('No active tokens yet.').waitFor({ timeout: 10_000 })
  check('empty state is shown', true)
  await tokensPage.getByLabel('New token').fill('e2e-nightly')
  await tokensPage.getByRole('button', { name: 'Create' }).click()
  await tokensPage.waitForSelector('code.select-all', { timeout: 10_000 })
  const secret = (await tokensPage.locator('code.select-all').textContent()) ?? ''
  check('secret is shown once, with the brc_pub_ prefix', /^brc_pub_[A-Za-z0-9_-]{20,}$/.test(secret), secret)
  const tokenRow = tokensPage.locator('li', { hasText: 'e2e-nightly' })
  check('new token is listed as active', (await tokenRow.count()) === 1)
  const withToken = () =>
    fetch(`${BASE}/api/models/glm-5-2/results`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
      body: JSON.stringify({
        modelId: 'glm-5-2',
        providerLabel: 'Token publisher (ui)',
        protocol: 'openai',
        baseUrlHost: 'api.ui-test.example',
        providerModelId: 'zai-org/GLM-5.2',
        reps: 3,
        samples,
        client: 'UI test · token',
      }),
    })
  check('the token can publish as the user', (await withToken()).status === 201)
  await tokenRow.getByRole('button', { name: 'Revoke' }).click()
  await tokensPage.getByText('No active tokens yet.').waitFor({ timeout: 10_000 })
  check('revoking removes it from the list', (await tokenRow.count()) === 0)
  check('revoked token is rejected (401)', (await withToken()).status === 401)
  await tokensPage.getByRole('button', { name: 'Close' }).click()
  await tokensPage.waitForSelector('[role=dialog]', { state: 'detached', timeout: 10_000 })
  check('dialog closes', true)
  await tokensCtx.close()

  section('Bench a model from a not-found page (lazy chunk: signed-out intent → lookup as you type → the repository gets its page when you save)')
  const addCtx = await browser.newContext()
  const addPage = await addCtx.newPage()
  // The refused lookups below are 4xx responses, which Chrome logs as console errors — expected here, so kept apart.
  const addConsoleErrors = []
  addPage.on('console', (m) => {
    if (m.type() === 'error') addConsoleErrors.push(m.text())
  })
  addPage.on('pageerror', (e) => addConsoleErrors.push(`pageerror: ${e.message}`))
  // Signed out, a Hub id typed into the address bar lands on a not-found page that offers to bench exactly that repository.
  await addPage.goto(`${BASE}/models/Qwen/Qwen3-32B/providers`)
  await addPage.getByRole('button', { name: 'Bench Qwen/Qwen3-32B' }).click()
  await addPage.waitForSelector('[role=dialog]')
  check('signed out: the sign-in modal opens with the intent', await addPage.getByRole('heading', { name: 'Sign in to bench a model' }).isVisible())
  const benchChunk = () =>
    addPage.evaluate(() => performance.getEntriesByType('resource').some((e) => /BenchDialog[^/]*\.js/.test(e.name)))
  check('the dialog chunk is not loaded while signed out', !(await benchChunk()))
  await signInWithAda(addPage)
  const addDlg = addPage.getByRole('dialog', { name: 'Bench a model' })
  await addDlg.waitFor({ timeout: 10_000 })
  const modelField = addDlg.getByLabel('Model to bench')
  check(
    'after sign-in the dialog opens with the repository in its model field (from the lowercase slug), chunk loaded on demand',
    (await modelField.inputValue()) === 'qwen/qwen3-32b' && (await benchChunk()),
    `${await modelField.inputValue()} chunk=${await benchChunk()}`,
  )
  const repo = addDlg.getByLabel('Repository')
  await repo.waitFor({ timeout: 10_000 })
  const preview = (await repo.textContent()) ?? ''
  check(
    'lookup ran as the id was typed: name, creator, Hub id, 41K context window, "added when you save"',
    preview.includes('Qwen3-32B') &&
      preview.includes('Qwen/Qwen3-32B') &&
      preview.includes('41K tokens') &&
      preview.includes('Added from Hugging Face when you save'),
    preview.slice(0, 200),
  )
  check(
    'lookups go through the site (the catalog), never from the browser to the Hub',
    !(await addPage.evaluate(() => performance.getEntriesByType('resource').some((e) => /huggingface\.co/.test(e.name)))),
  )
  await modelField.fill('Test/Image-Model')
  await addDlg.getByRole('alert').filter({ hasText: 'text to image' }).waitFor({ timeout: 10_000 })
  check('an image model is refused with the reason', true)
  await addDlg.getByRole('button', { name: 'Save without running' }).click()
  await addDlg.getByRole('alert').filter({ hasText: 'is not a model on this site' }).waitFor({ timeout: 10_000 })
  check(
    'an unusable repository cannot be saved: the reason stays at the model field and the dialog stays open',
    (await addPage.locator('[role=dialog]').count()) === 1,
  )
  await modelField.fill('Test/DoesNotExist')
  await addDlg.getByRole('alert').filter({ hasText: 'No public model named' }).waitFor({ timeout: 10_000 })
  check(
    'unknown (or private) repository → not found, private repositories mentioned',
    (await addDlg.getByRole('alert').filter({ hasText: 'No public model named' }).textContent()).includes('private'),
  )
  await modelField.fill('Qwen/Qwen3-32B')
  await addDlg.getByText('Added from Hugging Face when you save', { exact: false }).waitFor({ timeout: 10_000 })
  // The endpoint part of the same form, with the provider model id prefilled from the Hub id.
  const addModelId = addDlg.locator('#add-endpoint-modelId')
  const addPreset = addDlg.getByLabel('Provider preset')
  check(
    'the provider model id is prefilled with the Hub id, no "Hub id" hint while they are equal',
    (await addModelId.inputValue()) === 'Qwen/Qwen3-32B' &&
      !(await addModelId.locator('xpath=..').locator('xpath=..').textContent()).includes('on the Hub it is'),
  )
  await addPreset.selectOption('openrouter')
  check(
    'picking OpenRouter lowercases the Hub id (its convention), and the hint then names the Hub id',
    (await addModelId.inputValue()) === 'qwen/qwen3-32b' &&
      (await addModelId.locator('xpath=..').locator('xpath=..').textContent()).includes('on the Hub it is Qwen/Qwen3-32B'),
  )
  await addPreset.selectOption('huggingface')
  check(
    'Hugging Face Inference preset keeps the Hub id',
    (await addModelId.inputValue()) === 'Qwen/Qwen3-32B' &&
      (await addDlg.locator('#add-endpoint-baseUrl').inputValue()) === 'https://router.huggingface.co/v1',
  )
  await addModelId.fill('my-own-name')
  await addPreset.selectOption('together')
  check('once edited, the id is left alone when the preset changes', (await addModelId.inputValue()) === 'my-own-name')
  // Saving adds the repository to the site and stores the endpoint against its new page.
  await addDlg.getByLabel('Endpoint name').fill('Qwen on HF')
  await addDlg.getByRole('button', { name: 'Save without running' }).click()
  await addPage.waitForURL(`${BASE}/models/qwen--qwen3-32b/providers`, { timeout: 10_000 })
  check('saving navigates to the new model page', await addPage.getByRole('heading', { name: 'Qwen3-32B' }).isVisible())
  const addedQwen = (await (await fetch(`${BASE}/api/models`)).json()).models.find((m) => m.id === 'qwen--qwen3-32b')
  check(
    'the repository was added to the site as part of saving',
    addedQwen?.hfId === 'Qwen/Qwen3-32B' && addedQwen?.providerModelId === 'Qwen/Qwen3-32B',
    JSON.stringify(addedQwen),
  )
  const savedEndpoint = await addPage.evaluate(() => JSON.parse(localStorage.getItem('brc.endpoints.v1') ?? '[]'))
  check(
    'the endpoint was saved against the new page with the id just entered — and nothing was run',
    savedEndpoint.length === 1 &&
      savedEndpoint[0].label === 'Qwen on HF' &&
      savedEndpoint[0].modelIds?.['qwen--qwen3-32b'] === 'my-own-name' &&
      (await addPage.locator('#benchmark-run').count()) === 0,
    JSON.stringify(savedEndpoint.map((e) => ({ label: e.label, modelIds: e.modelIds }))),
  )
  check(
    'creator links to the Hub repository',
    (await addPage.getByRole('link', { name: /Qwen/ }).first().getAttribute('href')) === 'https://huggingface.co/Qwen/Qwen3-32B',
  )
  check(
    'context window from config.json shown, max output unknown',
    (await addPage.getByText('41K', { exact: true }).count()) >= 1 && (await addPage.getByText('unknown', { exact: true }).count()) >= 1,
  )
  await addPage.goto(`${BASE}/`)
  await addPage.getByRole('link', { name: /Qwen3-32B/ }).first().waitFor({ timeout: 10_000 })
  check(
    'the index lists the added model under Models',
    (await addPage.getByRole('link', { name: /Qwen3-32B/ }).first().getAttribute('href')) === '/models/qwen--qwen3-32b/providers',
  )
  // The Hub id in the address bar works for a model that exists, too.
  await addPage.goto(`${BASE}/models/Qwen/Qwen3-32B/providers`)
  await addPage.getByRole('heading', { name: 'Qwen3-32B' }).waitFor({ timeout: 10_000 })
  check('the Hub id in the address bar opens the existing page', true)
  // From the index, the same form — and a repository that is on the site now resolves straight to its page.
  await addPage.goto(`${BASE}/`)
  await addPage.getByRole('button', { name: /UI Tester/ }).waitFor({ timeout: 10_000 }) // the session lookup must settle first
  await addPage.getByRole('button', { name: 'Bench a model' }).click()
  const indexDlg = addPage.getByRole('dialog', { name: 'Bench a model' })
  await indexDlg.waitFor({ timeout: 10_000 })
  await indexDlg.getByLabel('Model to bench').fill('Qwen/Qwen3-32B')
  await indexDlg.getByText('/models/qwen--qwen3-32b', { exact: false }).waitFor({ timeout: 10_000 })
  check(
    'typing a repository that is already on the site resolves directly to its page — nothing left to add',
    (await indexDlg.getByText('Added from Hugging Face when you save', { exact: false }).count()) === 0,
  )
  await addPage.keyboard.press('Escape')
  await addPage.waitForSelector('[role=dialog]', { state: 'detached', timeout: 10_000 })
  check(
    'no console errors apart from the two refused lookups (422 image model, 404 unknown)',
    addConsoleErrors.every((t) => /status of (404|422)/.test(t)),
    addConsoleErrors
      .filter((t) => !/status of (404|422)/.test(t))
      .slice(0, 3)
      .join(' | '),
  )
  await addCtx.close()

  section('Account menu → Bench a model (lazy chunk: one form — pick or add a model, choose or add an endpoint, Save & run starts the benchmark)')
  const menuCtx = await browser.newContext()
  const menuPage = await menuCtx.newPage()
  const menuConsoleErrors = []
  menuPage.on('console', (m) => {
    // Without a live fake provider the run below fails on purpose (network error to api.ui-test.example) — expected.
    if (m.type() === 'error' && !/api\.ui-test\.example/.test(m.text())) menuConsoleErrors.push(m.text())
  })
  menuPage.on('pageerror', (e) => menuConsoleErrors.push(`pageerror: ${e.message}`))
  const menuLive = Boolean(process.env.FAKE_PROVIDER_URL)
  const menuChunk = (name) =>
    menuPage.evaluate((n) => performance.getEntriesByType('resource').some((e) => new RegExp(`${n}[^/]*.js`).test(e.name)), name)
  await menuPage.goto(`${BASE}/`)
  await menuPage.getByRole('button', { name: 'Sign in', exact: true }).click()
  await signInWithAda(menuPage)
  await menuPage.getByRole('button', { name: /UI Tester/ }).waitFor({ timeout: 10_000 })
  check('the dialog chunk is not loaded before it is used', !(await menuChunk('BenchDialog')))
  await menuPage.getByRole('button', { name: /UI Tester/ }).click()
  check(
    'account menu offers Your dashboard, Bench a model and Your automations — one form, no separate add-model item',
    (await menuPage.getByRole('menuitem', { name: 'Your dashboard' }).isVisible()) &&
      (await menuPage.getByRole('menuitem', { name: 'Bench a model' }).isVisible()) &&
      (await menuPage.getByRole('menuitem', { name: 'Your automations' }).isVisible()) &&
      (await menuPage.getByRole('menuitem', { name: /model|endpoint/i }).count()) === 1,
  )
  await menuPage.keyboard.press('Escape')
  const openBench = async () => {
    await menuPage.getByRole('button', { name: /UI Tester/ }).click()
    await menuPage.getByRole('menuitem', { name: 'Bench a model' }).click()
    const dlg = menuPage.getByRole('dialog', { name: 'Bench a model' })
    await dlg.waitFor({ timeout: 10_000 })
    return dlg
  }
  let dlg = await openBench()
  check('"Bench a model" opens its dialog, chunk on demand', await menuChunk('BenchDialog'))
  check(
    'one form: the model field has focus and the endpoint fields are already there (no step 1 / step 2)',
    (await menuPage.evaluate(() => document.activeElement?.id)) === 'add-endpoint-model' &&
      (await dlg.getByLabel('Endpoint name').count()) === 1 &&
      (await dlg.getByRole('button', { name: /Use|Check|Change/ }).count()) === 0,
  )
  check(
    '…provider model id is empty until a model is chosen, with a hint saying so',
    (await dlg.locator('#add-endpoint-modelId').inputValue()) === '' &&
      (await dlg.locator('#add-endpoint-modelId').locator('xpath=..').locator('xpath=..').textContent()).includes(
        'once you pick the model',
      ),
  )
  await dlg.getByRole('button', { name: 'Save & run benchmark' }).click()
  await dlg.getByRole('alert').filter({ hasText: 'Choose the model this endpoint serves first' }).waitFor({ timeout: 10_000 })
  check(
    'saving without a model is refused in place, with the reason at the model field',
    (await menuPage.locator('[role=dialog]').count()) === 1 &&
      (await menuPage.evaluate(() => document.activeElement?.id)) === 'add-endpoint-model',
  )
  // The list: a fragment shows the matching site models; arrow keys + Enter pick one (Enter never submits from this field).
  await dlg.getByLabel('Model to bench').fill('glm')
  // (Scoped to the listbox: the preset <select> has <option>s of its own.)
  const options = dlg.getByRole('listbox', { name: 'Models on this site' }).getByRole('option')
  await options.first().waitFor({ timeout: 10_000 })
  check(
    'typing a fragment lists the matching built-in models',
    (await options.count()) === 3 && (await options.allTextContents()).join(' | ').includes('GLM-5.2-Air'),
    (await options.allTextContents()).join(' | '),
  )
  await dlg.getByLabel('Model to bench').press('ArrowDown')
  check(
    'ArrowDown moves the highlight (second option now)',
    (await dlg.getByRole('option').nth(1).getAttribute('aria-selected')) === 'true',
  )
  await dlg.getByLabel('Model to bench').press('ArrowUp')
  await dlg.getByLabel('Model to bench').press('Enter')
  await dlg.getByText('/models/glm-5-2', { exact: false }).waitFor({ timeout: 10_000 })
  check(
    'Enter picks the highlighted model: field shows its name, the line below names its page; Enter never submitted the form',
    (await dlg.getByLabel('Model to bench').inputValue()) === 'GLM-5.2' &&
      (await menuPage.locator('[role=dialog]').count()) === 1 &&
      (await options.count()) === 0 &&
      (await dlg.getByRole('alert').count()) === 0,
    `${await dlg.getByLabel('Model to bench').inputValue()} list=${await options.count()} alerts=${await dlg.getByRole('alert').count()}`,
  )
  check('…provider model id prefilled from the model', (await dlg.locator('#add-endpoint-modelId').inputValue()) === 'glm-5.2')
  await dlg.getByLabel('Model to bench').fill('zzz')
  await dlg.getByText('No model on this site matches', { exact: false }).waitFor({ timeout: 10_000 })
  check('a fragment with no match says so and points at Hugging Face ids', true)
  await dlg.getByRole('button', { name: 'Save & run benchmark' }).click()
  await dlg.getByRole('alert').filter({ hasText: 'is not a model on this site' }).waitFor({ timeout: 10_000 })
  check('saving with an unresolved name is refused, naming it', true)
  // A Hub repository that is not on the site yet is verified in place and added on save.
  await dlg.getByLabel('Model to bench').fill('Test/NoConfig')
  await dlg.getByText('Added from Hugging Face when you save', { exact: false }).waitFor({ timeout: 10_000 })
  check(
    'a Hub id not on the site is looked up, with its card and "added when you save"',
    (await dlg.getByLabel('Repository').textContent()).includes('Test/NoConfig') &&
      (await dlg.locator('#add-endpoint-modelId').inputValue()) === 'Test/NoConfig',
  )
  await dlg.getByRole('button', { name: 'Save & run benchmark' }).click()
  await dlg.getByRole('alert').filter({ hasText: 'Give this endpoint a name' }).waitFor({ timeout: 10_000 })
  check('the usual endpoint validation still applies (name required)', true)
  await dlg.getByLabel('Endpoint name').fill('Menu Provider')
  await dlg.locator('#add-endpoint-baseUrl').fill(menuLive ? `${process.env.FAKE_PROVIDER_URL}/v1` : 'https://api.ui-test.example/v1')
  await dlg.locator('#add-endpoint-apiKey').fill('sk-menu-SECRET')
  await dlg.getByRole('button', { name: 'Save & run benchmark' }).click()
  await menuPage.waitForURL(`${BASE}/models/test--noconfig/providers#benchmark-run`, { timeout: 10_000 })
  check(
    '"Save & run" closes the dialog and lands on the (new) model page, anchored at the run',
    (await menuPage.locator('[role=dialog]').count()) === 0,
  )
  const addedNow = (await (await fetch(`${BASE}/api/models`)).json()).models.find((m) => m.id === 'test--noconfig')
  check(
    'the Hub repository was added to the site as part of saving',
    addedNow?.hfId === 'Test/NoConfig' && addedNow?.providerModelId === 'Test/NoConfig',
    JSON.stringify(addedNow),
  )
  const savedNow = await menuPage.evaluate(() => JSON.parse(localStorage.getItem('brc.endpoints.v1') ?? '[]'))
  check(
    'the endpoint is saved in this browser — the page itself has no form or list to fill in — and its key is nowhere on it',
    savedNow.length === 1 &&
      savedNow[0].label === 'Menu Provider' &&
      (await menuPage.locator('#add-endpoint, #label, #apiKey').count()) === 0 &&
      !(await menuPage.content()).includes('sk-menu-SECRET'),
    JSON.stringify(savedNow.map((e) => e.label)),
  )
  if (menuLive) {
    await menuPage
      .locator('tbody tr', { hasText: 'Menu Provider' })
      .or(menuPage.getByText('Benchmark failed'))
      .first()
      .waitFor({ timeout: 60_000 })
    const runCard = await menuPage.locator('#benchmark-run').innerText()
    check(
      'the benchmark started on its own (its card is on the page) and measured the new endpoint',
      (await menuPage.locator('#benchmark-run').count()) === 1 &&
        (await menuPage.locator('tbody tr', { hasText: 'Menu Provider' }).count()) === 1,
      runCard.slice(0, 400).replace(/\s+/g, ' '),
    )
  } else {
    await menuPage.getByText('Benchmark failed').waitFor({ timeout: 60_000 })
    check('the benchmark started on its own (fails here only because no provider is live)', true)
  }
  // A Hub id that *is* on the site (added earlier this run) resolves to its page — no lookup, nothing to add.
  dlg = await openBench()
  await dlg.getByLabel('Model to bench').fill('Qwen/Qwen3-32B')
  await dlg.getByText('/models/qwen--qwen3-32b', { exact: false }).waitFor({ timeout: 10_000 })
  check(
    'a Hub id already on the site resolves directly to its page',
    (await dlg.locator('#add-endpoint-modelId').inputValue()) === 'Qwen/Qwen3-32B' &&
      (await dlg.getByText('Added from Hugging Face when you save', { exact: false }).count()) === 0,
  )
  await dlg.getByLabel('Model to bench').press('Escape')
  await menuPage.waitForSelector('[role=dialog]', { state: 'detached', timeout: 10_000 })
  check('Escape closes the dialog (no list open)', (await menuPage.locator('[role=dialog]').count()) === 0)
  // With an endpoint saved, the dialog offers it in an "Endpoint" dropdown (the newest selected): reuse it for another model.
  dlg = await openBench()
  const savedCard = dlg.getByLabel('Saved endpoint')
  await savedCard.waitFor({ timeout: 10_000 })
  const endpointSelect = dlg.getByLabel('Endpoint', { exact: true })
  const endpointOptions = (await endpointSelect.locator('option').allTextContents()).join(' | ')
  check(
    'a saved endpoint is offered in the dropdown (newest selected); its details replace the connection fields',
    endpointOptions.includes('New endpoint…') &&
      endpointOptions.includes('Menu Provider') &&
      (await endpointSelect.inputValue()).length > 0 &&
      (await dlg.getByLabel('Endpoint name').count()) === 0 &&
      (await savedCard.textContent()).includes('Menu Provider') &&
      (await savedCard.textContent()).includes('sk-…CRET'),
    endpointOptions,
  )
  check(
    '…with the model id it was entered with, until a model is chosen',
    (await dlg.locator('#add-endpoint-modelId').inputValue()) === 'Test/NoConfig',
  )
  await dlg.getByLabel('Model to bench').fill('glm-5-2-air')
  await dlg.getByText('/models/glm-5-2-air', { exact: false }).waitFor({ timeout: 10_000 })
  check(
    'a site slug works too — and prefills the id it will send for that model (the default; nothing remembered yet)',
    (await dlg.locator('#add-endpoint-modelId').inputValue()) === 'glm-5.2-air',
  )
  await dlg.locator('#add-endpoint-modelId').fill('glm-5.2-air-custom')
  await dlg.getByRole('button', { name: 'Save without running' }).click()
  await menuPage.waitForURL(`${BASE}/models/glm-5-2-air/providers`, { timeout: 10_000 })
  await menuPage.waitForSelector('[role=dialog]', { state: 'detached', timeout: 10_000 })
  const afterSave = await menuPage.evaluate(() => JSON.parse(localStorage.getItem('brc.endpoints.v1') ?? '[]'))
  check(
    'reusing teaches the endpoint that id for that model — still one endpoint, and no run started',
    afterSave.length === 1 &&
      afterSave[0].modelIds?.['glm-5-2-air'] === 'glm-5.2-air-custom' &&
      (await menuPage.locator('#benchmark-run').count()) === 0 &&
      (await menuPage.locator('tbody tr', { hasText: 'Menu Provider' }).count()) === 0,
    JSON.stringify(afterSave.map((e) => e.modelIds)),
  )
  // "New endpoint…" in the dropdown brings the full form back.
  dlg = await openBench()
  await dlg.getByLabel('Endpoint', { exact: true }).selectOption('')
  check(
    '"New endpoint…" brings the full form back (connection fields, model id from the preset)',
    (await dlg.getByLabel('Endpoint name').count()) === 1 &&
      (await dlg.getByLabel('Saved endpoint').count()) === 0 &&
      (await dlg.locator('#add-endpoint-modelId').inputValue()) === '',
  )
  await dlg.getByRole('button', { name: 'Close' }).click()
  await menuPage.waitForSelector('[role=dialog]', { state: 'detached', timeout: 10_000 })

  // A model page's own button opens the same form, with that model prefilled and the saved endpoint selected.
  await menuPage.goto(`${BASE}/models/glm-5-2/providers`)
  await menuPage.getByRole('button', { name: 'Benchmark your endpoint' }).click()
  dlg = menuPage.getByRole('dialog', { name: 'Bench a model' })
  await dlg.waitFor({ timeout: 10_000 })
  const pageSelect = dlg.getByLabel('Endpoint', { exact: true })
  await pageSelect.waitFor({ timeout: 10_000 })
  const pageOptions = (await pageSelect.locator('option').allTextContents()).join(' | ')
  check(
    'the page button opens the form with this model prefilled and the saved endpoint selected ("New endpoint…" still offered)',
    (await dlg.getByLabel('Model to bench').inputValue()) === 'GLM-5.2' &&
      (await pageSelect.inputValue()).length > 0 &&
      pageOptions.includes('Menu Provider') &&
      pageOptions.includes('New endpoint…'),
    pageOptions,
  )
  check(
    '…with the id it would send here: the model\'s default, since none was entered for this model yet',
    (await dlg.locator('#add-endpoint-modelId').inputValue()) === 'glm-5.2',
  )
  await dlg.locator('#add-endpoint-modelId').fill('glm-5.2-on-my-box')
  await dlg.getByRole('button', { name: 'Save & run benchmark' }).click()
  if (menuLive) {
    await menuPage.locator('tbody tr', { hasText: 'Menu Provider' }).waitFor({ timeout: 60_000 })
  } else {
    await menuPage.getByText('Benchmark failed').waitFor({ timeout: 60_000 })
  }
  if (menuLive) check('…measured against this model', (await menuPage.locator('tbody tr', { hasText: 'Menu Provider' }).count()) === 1)
  const stored = await menuPage.evaluate(() => JSON.parse(localStorage.getItem('brc.endpoints.v1')))
  check(
    'running from the dialog used the saved connection with the id just given: one endpoint carrying a mapping per model',
    stored.length === 1 &&
      stored[0].modelIds?.['test--noconfig'] === 'Test/NoConfig' &&
      stored[0].modelIds?.['glm-5-2-air'] === 'glm-5.2-air-custom' &&
      stored[0].modelIds?.['glm-5-2'] === 'glm-5.2-on-my-box' &&
      stored[0].apiKey === 'sk-menu-SECRET',
    JSON.stringify(stored.map((e) => ({ label: e.label, modelIds: e.modelIds }))),
  )
  check('no console errors in the flow', menuConsoleErrors.length === 0, menuConsoleErrors.slice(0, 3).join(' | '))
  await menuCtx.close()

  section('Schedule dialog → Your automations (lazy chunk: create → private → share → pause → run now → delete)')
  const autoCtx = await browser.newContext()
  const autoPage = await autoCtx.newPage()
  autoPage.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  autoPage.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  // Point the scheduled endpoint at the fake provider when run.mjs started one; otherwise the run fails (also worth testing).
  const liveProvider = Boolean(process.env.FAKE_PROVIDER_URL)
  const autoEndpoint = {
    id: 'ep-auto-1',
    label: 'Scheduled Provider',
    protocol: 'openai',
    baseUrl: liveProvider ? `${process.env.FAKE_PROVIDER_URL}/v1` : 'https://api.ui-test.example/v1',
    apiKey: 'sk-test-SCHEDULEKEY',
    modelId: 'zai-org/GLM-5.2',
    createdAt: NOW,
  }
  await autoPage.addInitScript(
    ({ endpoint }) => {
      if (!localStorage.getItem('brc.endpoints.v1')) localStorage.setItem('brc.endpoints.v1', JSON.stringify([endpoint]))
    },
    { endpoint: autoEndpoint },
  )
  const autoChunk = () =>
    autoPage.evaluate(() => performance.getEntriesByType('resource').some((e) => /AutomationsPage[^/]*\.js/.test(e.name)))
  await autoPage.goto(MODEL_URL)
  check('automations chunk is not loaded on a model page before "Schedule" is used', !(await autoChunk()))
  await autoPage.getByRole('button', { name: 'Sign in', exact: true }).click()
  await signInWithAda(autoPage)
  await autoPage.getByRole('button', { name: /UI Tester/ }).waitFor({ timeout: 10_000 })
  // A saved endpoint with no run yet has no row on a model page: the dashboard lists it, with its Schedule button.
  await autoPage.goto(`${BASE}/dashboard`)
  await autoPage.getByRole('heading', { name: /Your dashboard/ }).waitFor({ timeout: 10_000 })
  const unrunRow = autoPage.getByRole('button', { name: 'Delete Scheduled Provider' })
  await unrunRow.waitFor({ timeout: 10_000 })
  check(
    'the dashboard lists the saved endpoint under "Saved endpoints without runs"',
    (await autoPage.getByText('Saved endpoints without runs').count()) === 1,
  )
  await autoPage.getByRole('button', { name: 'Schedule', exact: true }).click()
  await autoPage.waitForSelector('[role=dialog]')
  await autoPage.waitForFunction(
    () => performance.getEntriesByType('resource').some((e) => /AutomationsPage[^/]*\.js/.test(e.name)),
    null,
    { timeout: 10_000 },
  )
  check('"Schedule" opens the dialog and loads the automations chunk on demand', await autoChunk())
  const dialog = autoPage.getByRole('dialog')
  await dialog.getByText('sk-…EKEY').waitFor({ timeout: 10_000 })
  check(
    'dialog is titled, shows the endpoint summary and masks the key',
    (await dialog.getByRole('heading', { name: 'Schedule recurring runs' }).isVisible()) && (await dialog.getByText('…EKEY').count()) === 1,
    `count ${await dialog.getByText('…EKEY').count()} · ${(await dialog.innerText()).slice(0, 300)}`,
  )
  const createBtn = autoPage.getByRole('button', { name: 'Create schedule' })
  check('create is disabled until consent', await createBtn.isDisabled())
  check(
    'Private is the default sharing choice',
    (await autoPage.getByRole('button', { name: /^Private/ }).getAttribute('aria-pressed')) === 'true',
  )
  // No model page in context here, so the dialog asks which site model this endpoint should be scheduled for.
  check('create stays disabled until a site model is chosen', await createBtn.isDisabled())
  await dialog.getByLabel('Model on this site').selectOption('glm-5-2')
  check(
    'choosing the site model fills in the id the endpoint was entered with',
    (await dialog.getByLabel('Model id at the provider').inputValue()) === 'zai-org/GLM-5.2',
  )
  await autoPage.getByLabel(/^Time \(/).selectOption('8')
  check(
    'cron hint shows the daily time and the next run in local time',
    (await autoPage.getByText(/Daily at \d\d:00 UTC · next/).count()) === 1,
  )
  await autoPage.getByRole('radio', { name: 'Custom' }).click()
  await autoPage.getByLabel('Cron expression (UTC)').fill('*/15 * * * *')
  check('a too-frequent custom cron is explained inline', await autoPage.getByText(/At most 48 runs per day/).isVisible())
  await autoPage.getByLabel('Cron expression (UTC)').fill('0 9 * * 1-5')
  check('a valid custom cron is described with its frequency', await autoPage.getByText(/· up to 5 times a day/).isVisible())
  await autoPage.getByRole('radio', { name: 'Daily' }).click()
  await autoPage.getByText("I'm OK with", { exact: false }).click()
  check('consent enables create', !(await createBtn.isDisabled()))
  await createBtn.click()
  await autoPage.getByText(/^Scheduled — /).waitFor({ timeout: 10_000 })
  check(
    'success state says results stay private and offers the automations page',
    (await autoPage.getByText(/stay private/).isVisible()) &&
      (await autoPage.getByRole('button', { name: 'View your automations' }).isVisible()),
  )
  await autoPage.getByRole('button', { name: 'View your automations' }).click()
  await autoPage.waitForURL(/\/automations$/)
  await autoPage.getByRole('heading', { name: 'Your automations' }).waitFor({ timeout: 10_000 })
  const card = autoPage.locator('li', { hasText: 'Scheduled Provider' })
  check(
    'automations page lists the schedule as Private with the key hint',
    (await card.count()) === 1 &&
      (await card.getByText('Private', { exact: true }).isVisible()) &&
      (await card.getByText('key …EKEY').isVisible()),
  )
  check(
    'card shows the When column (daily, next slot) and "not yet" for the last run',
    (await card.getByText(/Daily at/).count()) === 1 &&
      (await card.getByText('not yet').count()) === 1 &&
      (await card.getByText(/key …EKEY/).count()) === 1,
  )
  check(
    'page never renders the key or the full base URL',
    !(await autoPage.content()).includes('sk-test-SCHEDULEKEY') && !(await autoPage.content()).includes('/v1'),
  )
  await autoPage.getByRole('button', { name: /UI Tester/ }).click()
  check('account menu links to Your automations', await autoPage.getByRole('menuitem', { name: 'Your automations' }).isVisible())
  await autoPage.keyboard.press('Escape')
  await card.getByRole('button', { name: 'Share publicly' }).click()
  await card.getByText('Public', { exact: true }).waitFor({ timeout: 10_000 })
  check('share toggle flips the badge to Public', true)
  await card.getByRole('button', { name: 'Make private' }).click()
  await card.getByText('Private', { exact: true }).waitFor({ timeout: 10_000 })
  check('…and back to Private', true)
  await card.getByRole('button', { name: 'Pause' }).click()
  await card.getByText('Paused', { exact: true }).waitFor({ timeout: 10_000 })
  check('pause → Paused badge, "paused" in the When column', (await card.getByText('paused', { exact: true }).count()) === 1)
  await card.getByRole('button', { name: 'Resume' }).click()
  await card.getByText('Paused', { exact: true }).waitFor({ state: 'detached', timeout: 10_000 })
  check('resume clears the badge and shows the next slot again', (await card.getByText(/^next /).count()) === 1)
  await card.getByRole('button', { name: 'Run now' }).click()
  if (liveProvider) {
    await card.getByText(/✓ \d+ ms ttft · \d+(\.\d+)? tok\/s/).waitFor({ timeout: 45_000 })
    check('"Run now" runs the endpoint with the stored key and shows the measured line', true)
    check('history shows one ok run', (await card.getByText(/1 recent run · 1 ok/).count()) === 1)

    // A failing schedule: the fake provider answers an unknown model id with 404, like a real one (the create
    // preflight still passes — the host does answer). The card has to say what happened and what to do, not "HTTP 404 — …".
    const broken = await autoPage.request.post(`${BASE}/api/schedules`, {
      data: {
        label: 'Broken box',
        protocol: 'openai',
        baseUrl: `${process.env.FAKE_PROVIDER_URL}/v1`,
        modelId: 'no-such-model',
        catalogModelId: 'glm-5-2',
        apiKey: 'sk-test-BROKENKEY',
        reps: 1,
        cron: '0 9 * * *',
        timezone: 'UTC',
        share: false,
        consent: true,
      },
    })
    check('failing schedule created through the API (preflight passes: the host does answer)', broken.status() === 201, await broken.text())
    await autoPage.reload()
    const brokenCard = autoPage.locator('li', { hasText: 'Broken box' })
    await brokenCard.getByRole('button', { name: 'Run now' }).click()
    const note = brokenCard.getByRole('status', { name: 'Last run failed' })
    await note.waitFor({ timeout: 20_000 })
    const noteText = await note.innerText()
    check(
      'a failed run is reported on the card: headline names the cause, advice says what to do',
      /answered 404/.test(noteText) && /Delete this schedule and create it again/.test(noteText),
      noteText,
    )
    check(
      'the "Last run" cell carries the headline only — the raw HTTP line is folded away',
      /✗ The endpoint answered 404/.test(await brokenCard.innerText()) && !/HTTP 404/.test(await brokenCard.innerText()),
    )
    await note.getByText('Technical details').click()
    check('"Technical details" expands to the raw error', /HTTP 404/.test(await note.innerText()))
    check('…and the key never appears', !(await autoPage.content()).includes('sk-test-BROKENKEY'))
    await brokenCard.getByRole('button', { name: 'Delete Broken box' }).click()
    await brokenCard.waitFor({ state: 'detached', timeout: 10_000 })
    check('the failing schedule is deleted', true)
    await autoPage.goto(MODEL_URL)
    await autoPage.getByText('Scheduled Provider').first().waitFor({ timeout: 10_000 })
    const row = autoPage.locator('tr', { hasText: 'Scheduled Provider' }).first()
    await row
      .getByText('Private', { exact: true })
      .waitFor({ timeout: 10_000 })
      .catch(() => {})
    check(
      'model page shows the private community row with a Private badge (only for its owner)',
      (await row.getByText('Private', { exact: true }).count()) === 1 && (await row.getByText('yours', { exact: true }).count()) === 1,
      `private ${await row.getByText('Private', { exact: true }).count()} yours ${await row.getByText('yours', { exact: true }).count()} · ${(await row.innerText()).slice(0, 300)}`,
    )
    await autoPage.goto(`${BASE}/automations`)
    await autoPage.getByRole('heading', { name: 'Your automations' }).waitFor({ timeout: 10_000 })
  } else {
    await card.getByText(/^✗/).waitFor({ timeout: 45_000 })
    check(
      '"Run now" against an unreachable endpoint shows the failure instead of hanging',
      await card.getByText(/1 recent run · 0 ok/).isVisible(),
    )
  }
  await card.getByRole('button', { name: 'Delete Scheduled Provider' }).click()
  await autoPage.getByText('No schedules yet').waitFor({ timeout: 10_000 })
  check('delete removes the card', (await card.count()) === 0)

  section('Listed provider → "Schedule Z.ai" with your key (official endpoint fixed, public by default) → row shows "your schedule"')
  await autoPage.goto(MODEL_URL)
  await autoPage.waitForSelector('table')
  const zaiSchedule = autoPage.getByRole('button', { name: 'Schedule Z.ai' })
  await zaiSchedule.waitFor({ timeout: 10_000 })
  await zaiSchedule.click()
  await autoPage.waitForSelector('[role=dialog]')
  const dirDialog = autoPage.getByRole('dialog')
  await dirDialog.getByText('https://api.z.ai/api/paas/v4').waitFor({ timeout: 10_000 })
  check(
    'dialog: the official endpoint and model id are shown read-only (no Base URL / model inputs), only a key is asked for',
    (await dirDialog.getByLabel('Base URL').count()) === 0 &&
      (await dirDialog.getByLabel('Model id at the provider').count()) === 0 &&
      (await dirDialog.getByText('openai · glm-5.2').count()) === 1 &&
      (await dirDialog.getByLabel(/^API key for Z\.ai/).count()) === 1,
  )
  check(
    'dialog: Public is the default for a listed provider',
    (await dirDialog.getByRole('button', { name: /^Public/ }).getAttribute('aria-pressed')) === 'true',
  )
  await dirDialog.getByLabel(/^API key for Z\.ai/).fill('sk-test-DIRECTORYKEY')
  await autoPage.getByText("I'm OK with", { exact: false }).click()
  await autoPage.getByRole('button', { name: 'Create schedule' }).click()
  await autoPage.getByText(/^Scheduled — /).waitFor({ timeout: 10_000 })
  check('success state says the runs will be published under Z.ai', await autoPage.getByText(/will be published under/).isVisible())
  await autoPage.getByRole('button', { name: 'Done' }).click()
  await autoPage.waitForSelector('[role=dialog]', { state: 'detached' })
  const zaiRowAfter = autoPage.locator('tr').filter({ hasText: 'Official endpoint' }).filter({ hasText: 'Z.ai' })
  await zaiRowAfter.getByText(/your schedule · Daily at \d\d:00 UTC · next /).waitFor({ timeout: 10_000 })
  check(
    'row now reads "your schedule · Daily at … · next …" and offers Manage instead of Schedule',
    (await zaiRowAfter.getByRole('link', { name: 'Manage' }).count()) === 1 && (await zaiSchedule.count()) === 0,
  )
  check('the key never reaches the page', !(await autoPage.content()).includes('sk-test-DIRECTORYKEY'))
  await autoPage.goto(`${BASE}/automations`)
  await autoPage.getByRole('heading', { name: 'Your automations' }).waitFor({ timeout: 10_000 })
  const zaiCard = autoPage.locator('li', { hasText: 'api.z.ai' })
  await zaiCard.waitFor({ timeout: 10_000 })
  check(
    'the schedule is listed under Your automations as Public, against api.z.ai with the catalog model id',
    (await zaiCard.count()) === 1 &&
      (await zaiCard.getByText('Public', { exact: true }).count()) === 1 &&
      (await zaiCard.getByText('openai · glm-5.2').count()) === 1,
  )
  await zaiCard.getByRole('button', { name: 'Delete Z.ai' }).click()
  await autoPage.getByText('No schedules yet').waitFor({ timeout: 10_000 })
  check('delete removes it', (await zaiCard.count()) === 0)
  await autoCtx.close()

  section('Bench a model → also on a schedule (one form: the "When" picker and the consent inside it; Save & schedule → Your automations)')
  const schedCtx = await browser.newContext()
  const schedPage = await schedCtx.newPage()
  const schedErrors = []
  schedPage.on('console', (m) => {
    if (m.type() === 'error') schedErrors.push(m.text())
  })
  schedPage.on('pageerror', (e) => schedErrors.push(`pageerror: ${e.message}`))
  await schedPage.goto(`${BASE}/`)
  await schedPage.getByRole('button', { name: 'Sign in', exact: true }).click()
  await signInWithAda(schedPage)
  await schedPage.getByRole('button', { name: /UI Tester/ }).waitFor({ timeout: 10_000 })
  const openSched = async () => {
    await schedPage.getByRole('button', { name: /UI Tester/ }).click()
    await schedPage.getByRole('menuitem', { name: 'Bench a model' }).click()
    const dlg = schedPage.getByRole('dialog', { name: 'Bench a model' })
    await dlg.waitFor({ timeout: 10_000 })
    return dlg
  }
  // Model + a new endpoint, as for any run (a saved endpoint from an earlier step is replaced by "New endpoint…").
  const fillRun = async (dlg, label, baseUrl, key) => {
    await dlg.getByLabel('Model to bench').fill('glm')
    await dlg.getByLabel('Model to bench').press('ArrowDown')
    await dlg.getByLabel('Model to bench').press('ArrowUp')
    await dlg.getByLabel('Model to bench').press('Enter') // typing opens the list; ↓↑ keeps the first suggestion (GLM-5.2)
    const saved = dlg.getByLabel('Endpoint', { exact: true })
    if (await saved.count()) await saved.selectOption({ label: 'New endpoint…' })
    await dlg.getByLabel('Endpoint name').fill(label)
    await dlg.locator('#add-endpoint-baseUrl').fill(baseUrl)
    if (key) await dlg.locator('#add-endpoint-apiKey').fill(key)
  }
  let sd = await openSched()
  check(
    'off by default: no schedule controls, the buttons unchanged',
    (await sd.getByRole('radiogroup', { name: 'Frequency' }).count()) === 0 &&
      (await sd.getByRole('button', { name: 'Save without running' }).isVisible()) &&
      (await sd.getByRole('button', { name: 'Save & schedule' }).count()) === 0,
  )
  await fillRun(sd, 'Nightly GLM', liveProvider ? `${process.env.FAKE_PROVIDER_URL}/v1` : 'https://api.ui-test.example/v1')
  await sd.getByLabel('Also run it on a schedule').check()
  await sd.getByRole('radiogroup', { name: 'Frequency' }).waitFor({ timeout: 5_000 })
  const cronLine = () => sd.getByText(/ · cron /)
  check(
    'switched on: the "When" picker appears (Daily at 08:00 by default, the next run named) with the consent',
    (await sd.getByRole('radio', { name: 'Daily' }).getAttribute('aria-checked')) === 'true' &&
      (await sd.locator('#add-endpoint-hour').inputValue()) === '8' &&
      /next .+08:00/.test((await cronLine().textContent()) ?? '') &&
      (await sd.locator('#add-endpoint-consent').count()) === 1,
    (await cronLine().textContent()) ?? '',
  )
  check(
    'a key-less endpoint is warned about: a scheduled run needs a key, or a server reachable without one',
    await sd.getByText('No API key yet', { exact: false }).isVisible(),
  )
  await sd.locator('#add-endpoint-apiKey').fill('sk-schedule-via-bench')
  check('…and the warning goes once a key is there', (await sd.getByText('No API key yet', { exact: false }).count()) === 0)
  check(
    'the secondary button becomes "Save & schedule"; without the consent both buttons are disabled',
    (await sd.getByRole('button', { name: 'Save & schedule' }).count()) === 1 &&
      (await sd.getByRole('button', { name: 'Save without running' }).count()) === 0 &&
      (await sd.getByRole('button', { name: 'Save & schedule' }).isDisabled()) &&
      (await sd.getByRole('button', { name: 'Save & run benchmark' }).isDisabled()),
  )
  await sd.getByRole('radio', { name: 'Weekly' }).click()
  await sd.locator('#add-endpoint-weekday').selectOption('5')
  await sd.locator('#add-endpoint-hour').selectOption('3')
  await schedPage.waitForTimeout(200)
  const cronText = (((await cronLine().textContent()) ?? '').split(' · cron ')[1] ?? '').trim()
  check('weekly, Friday 03:00 local → the expression follows the browser’s zone', /^0 \d{1,2} \* \* \d$/.test(cronText), cronText)
  await sd.getByRole('radio', { name: 'Custom' }).click()
  await sd.locator('#add-endpoint-cron').fill('99 * * * *')
  await schedPage.waitForTimeout(200)
  check(
    'a custom expression that cannot fire is refused inline',
    ((await sd.locator('#add-endpoint-cron + p').getAttribute('class')) ?? '').includes('text-danger'),
    (await sd.locator('#add-endpoint-cron + p').textContent()) ?? '',
  )
  await sd.getByRole('radio', { name: 'Weekly' }).click()
  check(
    'back to Weekly: the day and hour chosen before are still there',
    (await sd.locator('#add-endpoint-weekday').inputValue()) === '5' && (await sd.locator('#add-endpoint-hour').inputValue()) === '3',
  )
  await sd.locator('#add-endpoint-consent').check()
  check(
    'with the consent both buttons enable; publishing stays off unless asked',
    !(await sd.getByRole('button', { name: 'Save & schedule' }).isDisabled()) &&
      !(await sd.getByRole('button', { name: 'Save & run benchmark' }).isDisabled()) &&
      !(await sd.getByLabel('Publish each run').isChecked()),
  )
  if (liveProvider) {
    await sd.getByRole('button', { name: 'Save & schedule' }).click()
    await schedPage.waitForURL(`${BASE}/automations`, { timeout: 15_000 })
    await schedPage.getByRole('heading', { name: 'Your automations' }).waitFor({ timeout: 10_000 })
    check('"Save & schedule" lands on Your automations', true)
    const created = await schedPage.evaluate(async () => {
      const r = await fetch('/api/schedules')
      const j = await r.json()
      return j.schedules.find((s) => s.label === 'Nightly GLM') ?? null
    })
    check(
      'the schedule exists: enabled, private, 3 reps, against the model page, with the cron the hint showed and the key hint',
      Boolean(created) &&
        created.enabled === true &&
        created.share === false &&
        created.reps === 3 &&
        created.modelId === 'glm-5-2' &&
        created.providerModelId === 'glm-5.2' &&
        created.cron === cronText &&
        created.keyHint === '…ench' &&
        typeof created.nextRunAt === 'number',
      JSON.stringify(created && { enabled: created.enabled, share: created.share, reps: created.reps, modelId: created.modelId, cron: created.cron, keyHint: created.keyHint }),
    )
    check('nothing ran in this browser', (await schedPage.locator('#benchmark-run').count()) === 0)
    check(
      'the endpoint was saved in this browser too',
      await schedPage.evaluate(() => JSON.parse(localStorage.getItem('brc.endpoints.v1') ?? '[]').some((e) => e.label === 'Nightly GLM')),
    )
    await schedPage.locator('li', { hasText: 'Nightly GLM' }).first().waitFor({ timeout: 10_000 })
    check('the automations page lists it', (await schedPage.locator('li', { hasText: 'Nightly GLM' }).count()) === 1)
  } else {
    check('no fake provider in this run — the creation path is skipped here (it needs an endpoint the Worker can reach)', true)
  }
  // Refused: an endpoint Cloudflare's edge cannot reach → explained in place, the form stays, nothing is saved.
  await schedPage.goto(`${BASE}/`)
  await schedPage.getByRole('button', { name: /UI Tester/ }).waitFor({ timeout: 10_000 })
  sd = await openSched()
  await fillRun(sd, 'VPN only', 'https://scheduler-test.invalid/v1', 'sk-vpn-only')
  await sd.getByLabel('Also run it on a schedule').check()
  await sd.locator('#add-endpoint-consent').check()
  await sd.getByRole('button', { name: 'Save & schedule' }).click()
  await sd.getByRole('alert').filter({ hasText: /can.t reach/ }).waitFor({ timeout: 20_000 })
  check(
    '…refused with the explanation; the dialog stays open and nothing is saved (here or on the site)',
    (await sd.getByRole('button', { name: 'Save & schedule' }).isVisible()) &&
      !(await schedPage.evaluate(() => JSON.parse(localStorage.getItem('brc.endpoints.v1') ?? '[]').some((e) => e.label === 'VPN only'))) &&
      !(await schedPage.evaluate(async () => (await (await fetch('/api/schedules')).json()).schedules.some((s) => s.label === 'VPN only'))),
  )
  check(
    'no console errors beyond the one refused request (422)',
    schedErrors.every((t) => /status of 422/.test(t)),
    schedErrors.filter((t) => !/status of 422/.test(t)).slice(0, 3).join(' | '),
  )
  await schedCtx.close()

  section('Rankings on the index: every published run by model and provider, one metric at a time')
  // Publish a second distinct provider result so rankings exercise ordering, relative bars, hover readout and chips.
  const rankSeedCtx = await browser.newContext()
  await setNextUser({ sub: `rank_${RUN}`, email: `rank-${RUN}@example.com`, name: 'Ranker', autoApprove: true })
  await rankSeedCtx.request.get(`${BASE}/api/auth/login?returnTo=/`)
  await rankSeedCtx.request.post(`${BASE}/api/models/glm-5-2/results`, {
    data: {
      modelId: 'glm-5-2',
      providerLabel: 'Rankings Extra (ui)',
      protocol: 'openai',
      baseUrlHost: 'rank-extra.ui-test.example',
      providerModelId: 'zai-org/GLM-5.2',
      reps: 3,
      samples: samples.map((s) =>
        s.task === 'speed' ? { ...s, tokensPerSec: s.tokensPerSec * 0.6, totalMs: s.totalMs * 1.4 } : { ...s, ttftMs: s.ttftMs * 0.5 },
      ),
      client: 'UI test · rankings',
    },
  })
  await rankSeedCtx.close()
  const rankCtx = await browser.newContext()
  const rankPage = await rankCtx.newPage()
  rankPage.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  rankPage.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  await rankPage.goto(`${BASE}/`)
  const rank = rankPage.locator('section[aria-label="Rankings"]')
  await rank.locator('ol li').first().waitFor({ timeout: 10_000 })
  const published = (await (await fetch(`${BASE}/api/results`)).json()).results
  const barWidth = async (i) =>
    // The solid bar is the span that animates its width (the range band and the notch beside it do not).
    parseFloat(((await rank.locator('ol li').nth(i).locator('span.relative > span.transition-\\[width\\]').getAttribute('style')) ?? '').match(/width:\s*([\d.]+)%/)?.[1] ?? '0')
  const rowName = async (i) => rank.locator('ol li').nth(i).locator('a > span').nth(1).innerText()
  check(
    'one row per published (model, provider) run; no "My runs" for a browser without runs of its own',
    (await rank.locator('ol li').count()) === Math.min(25, published.length) && (await rank.getByRole('button', { name: /My runs/ }).count()) === 0,
    `${await rank.locator('ol li').count()} vs ${published.length}`,
  )
  const bySpeed = [...published].sort((a, b) => b.tokensPerSec - a.tokensPerSec)
  const fastest = bySpeed[0]
  const secondPct = bySpeed.length > 1 ? (bySpeed[1].tokensPerSec / fastest.tokensPerSec) * 100 : 100
  check(
    'default metric: output speed, best first with a full bar, the next one at its share of the best',
    (await rank.getByRole('radio', { name: 'Output speed' }).getAttribute('aria-checked')) === 'true' &&
      (await rank.locator('ol li').first().innerText()).includes(fastest.providerLabel) &&
      /bars are medians relative to the best \(/.test(await rank.locator('p[aria-live]').innerText()) &&
      (await barWidth(0)) >= 99 &&
      published.length > 1 &&
      Math.abs((await barWidth(1)) - secondPct) < 1.5,
    `${await barWidth(0)} / ${await barWidth(1)} (expected ${secondPct.toFixed(1)})`,
  )
  await rank.getByRole('radio', { name: 'Time to first token' }).click()
  await rankPage.waitForTimeout(300)
  const quickest = [...published].sort((a, b) => a.ttftMs - b.ttftMs)[0]
  check(
    'switching the metric re-ranks: the quickest first token leads, and the caption says lower is better',
    (await rank.locator('ol li').first().innerText()).includes(quickest.providerLabel) && /Lower is better/.test(await rank.locator('p[aria-live]').innerText()),
    await rank.locator('ol li').first().innerText(),
  )
  const providers = [...new Set(published.map((r) => r.providerLabel))]
  const chipName = (p) => new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (providers.length > 1) {
    await rank.getByRole('button', { name: chipName(providers[1]) }).click()
    await rankPage.waitForTimeout(300)
    const without = published.filter((r) => r.providerLabel !== providers[1]).length
    check(
      'a provider chip switches that provider off — rows drop accordingly, aria-pressed=false — and back on',
      (await rank.locator('ol li').count()) === Math.min(25, without) &&
        (await rank.getByRole('button', { name: chipName(providers[1]) }).getAttribute('aria-pressed')) === 'false',
      `${await rank.locator('ol li').count()} vs ${without}`,
    )
    await rank.getByRole('button', { name: chipName(providers[1]) }).click()
    await rankPage.waitForTimeout(300)
  } else {
    check('one provider published so far — the chip filter has nothing to switch off', true)
  }
  await rank.locator('ol li').nth(1).locator('a').hover()
  await rankPage.waitForTimeout(250)
  check(
    'hovering a row fills the readout with that run (model, provider, the three numbers)',
    (await rank.locator('p[aria-live]').innerText()).startsWith(await rowName(1)) &&
      /first token \d+ ms.*latency [\d.]+ s/.test(await rank.locator('p[aria-live]').innerText()),
    await rank.locator('p[aria-live]').innerText(),
  )
  check('the scatter plots one point per row', (await rank.locator('svg a circle').count()) === Math.min(25, published.length))
  await rankPage.mouse.move(2, 2) // leave the hovered row, so the caption (not a run's readout) is showing
  await rankPage.waitForTimeout(150)
  check(
    'the run\'s range over its repetitions is drawn: a faint band past the median bar and a notch at the low end',
    (await rank.locator('ol li span[aria-hidden="true"].w-0\\.5').count()) > 0 &&
      /the faint band each run's range over its repetitions/.test(await rank.locator('p[aria-live]').innerText()),
    `${await rank.locator('ol li span[aria-hidden="true"].w-0\\.5').count()} notches`,
  )
  await rank.locator('ol li').first().locator('a').click()
  await rankPage.waitForURL(/\/models\/[^/]+\/providers$/, { timeout: 10_000 })
  check('a row is a link to its model page', true)
  await rankCtx.close()

  // The publisher's own browser: its unpublished runs join in on request, marked "yours".
  const myRuns = await page.evaluate(() => JSON.parse(localStorage.getItem('brc.results.v1') ?? '[]').length)
  await page.goto(`${BASE}/`)
  const myRank = page.locator('section[aria-label="Rankings"]')
  await myRank.locator('ol li').first().waitFor({ timeout: 10_000 })
  const beforeMine = await myRank.locator('ol li').count()
  if (myRuns > 0) {
    await myRank.getByRole('button', { name: new RegExp(`My runs ${myRuns}`) }).click()
    await page.waitForTimeout(400)
    check(
      '"My runs" adds this browser\'s unpublished runs, marked "yours"',
      (await myRank.locator('ol li').count()) === Math.min(25, beforeMine + myRuns) && (await myRank.locator('ol li', { hasText: 'yours' }).count()) === Math.min(myRuns, 25 - beforeMine > 0 ? myRuns : 0),
      `${beforeMine} + ${myRuns} → ${await myRank.locator('ol li').count()}`,
    )
  } else {
    check('no local runs in this browser — "My runs" is not offered', (await myRank.getByRole('button', { name: /My runs/ }).count()) === 0)
  }

  // History: a second run of the same endpoint does not pile up as a second row — it becomes that row's history.
  const histPayload = (ttft) => ({
    modelId: 'glm-5-2',
    providerLabel: 'History ui',
    protocol: 'openai',
    baseUrlHost: 'history.ui-test.example',
    providerModelId: 'glm-5.2',
    reps: 3,
    client: 'UI test · history',
    samples: [
      ...[1, 2, 3].map((rep) => ({ task: 'ttft', rep, ttftMs: 120 * ttft + rep * 4, totalMs: 1500, outputTokens: 2, promptTokens: 60, tokensPerSec: 1.3 })),
      ...[1, 2, 3].map((rep) => ({ task: 'speed', rep, ttftMs: 110 * ttft, totalMs: 5200 + rep * 150, outputTokens: 420, promptTokens: 60, tokensPerSec: 420 / ((5200 + rep * 150 - 110 * ttft) / 1000) })),
    ],
  })
  // A fresh user (a fresh publish budget) in its own browser context: `histCtx.request` shares its cookies.
  const histCtx = await browser.newContext()
  await setNextUser({ sub: `hist_${RUN}`, email: `hist-${RUN}@example.com`, name: 'Hist', autoApprove: true })
  const histSignUp = await histCtx.request.get(`${BASE}/api/auth/login?returnTo=/`)
  const histFirst = await histCtx.request.post(`${BASE}/api/models/glm-5-2/results`, { data: histPayload(1) })
  const histSecond = await histCtx.request.post(`${BASE}/api/models/glm-5-2/results`, { data: histPayload(1.4) })
  const histPage = await histCtx.newPage()
  histPage.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  histPage.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  await histPage.goto(MODEL_URL)
  const histRow = histPage.locator('tbody tr[aria-expanded]', { hasText: 'History ui' })
  await histRow.first().waitFor({ timeout: 10_000 })
  check(
    'a second run of the same endpoint replaces the row (no second row) and reports the first as replaced',
    histFirst.status() === 201 &&
      histSecond.status() === 201 &&
      (await histRow.count()) === 1 &&
      (await histSecond.json()).replaced?.[0] === (await histFirst.json()).result?.id,
    `${histSignUp.status()} ${histFirst.status()} ${histSecond.status()} rows=${await histRow.count()}`,
  )
  await histRow.first().click()
  const chart = histPage.locator('[data-testid="history-chart"]')
  await chart.waitFor({ timeout: 10_000 })
  await chart.locator('svg g[role="button"]').first().waitFor({ timeout: 10_000 })
  check(
    'the row\'s details draw "Over time": two runs, one point each, the earlier one first',
    /2 runs of this endpoint/.test(await chart.innerText()) && (await chart.locator('svg g[role="button"]').count()) === 2,
    (await chart.innerText()).slice(0, 120),
  )
  await chart.locator('svg g[role="button"]').first().hover()
  await histPage.waitForTimeout(200)
  check(
    'hovering a run reads out its numbers, with the range over its repetitions',
    /tok\/s.*\(3 reps: .+–.+\)/.test(await chart.locator('p[aria-live]').innerText()),
    await chart.locator('p[aria-live]').innerText(),
  )
  await chart.getByRole('radio', { name: 'Latency' }).click()
  await histPage.waitForTimeout(200)
  check('the metric switches', (await chart.getByRole('radio', { name: 'Latency' }).getAttribute('aria-checked')) === 'true' && (await chart.locator('svg g[role="button"]').count()) === 2)
  const histGone = await histCtx.request.delete(`${BASE}/api/results/${(await histSecond.json()).result.id}`)
  const histAfter = await histCtx.request.get(`${BASE}/api/results/${(await histSecond.json()).result.id}/history`)
  await histCtx.close()
  check('removing the row removes its whole history', histGone.status() === 200 && histAfter.status() === 404, `${histGone.status()} ${histAfter.status()}`)

  section('Index page summary + no console errors')
  await page.goto(`${BASE}/`)
  await page.waitForSelector('text=Models')
  await page.waitForTimeout(500)
  check('no browser console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))
} catch (err) {
  failures++
  console.log(`  ✗ EXCEPTION: ${err.message.split('\n').slice(0, 12).join(' ')}`)
} finally {
  await browser.close()
}

console.log(`\n${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
