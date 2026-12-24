// Bundle guard: auth is server-side Ada AI OAuth now, so no Neon Auth / Better Auth / jose code
// should exist anywhere in dist/assets/*.js, and first-load JS must stay within budget.
// Run by `npm test`, or standalone:  npm run test:bundle
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const DIST = resolve(ROOT, 'dist')
const ASSETS = resolve(DIST, 'assets')
/** Strings that must never appear in any client bundle chunk. */
const FORBIDDEN_MARKERS = ['X-Neon-Client-Info', 'better-auth-client', '/sign-in/email', 'ERR_JOSE_GENERIC']
/** First-load budget for all JS. */
const BUDGET_RAW_BYTES = 330 * 1024
const BUDGET_GZIP_BYTES = 100 * 1024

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
const kb = (n) => `${(n / 1024).toFixed(1)} KB`

if (!statSync(DIST, { throwIfNoEntry: false })) {
  console.error('dist/ not found — run `npm run build` first')
  process.exit(1)
}

const html = readFileSync(resolve(DIST, 'index.html'), 'utf8')
const entryMatch = /<script[^>]*\bsrc="\/?([^"]+\.js)"/.exec(html)
const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="\/?([^"]+\.js)"/g)].map((m) => m[1])
if (!entryMatch) {
  console.error('dist/index.html has no module script')
  process.exit(1)
}

const read = (rel) => readFileSync(resolve(DIST, rel))
const markerHits = (source) => FORBIDDEN_MARKERS.filter((m) => source.includes(m))
const size = (buf) => ({ raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length })

// Static import graph of the entry. `from"./x.js"` / `import"./x.js"` (quote or backtick) — but not `import("./x.js")`.
const staticImports = (rel, source) => {
  const dir = dirname(rel)
  return [...source.matchAll(/(?:\bfrom|^import)\s*["'`](\.\/[^"'`]+\.js)["'`]/gm)].map((m) =>
    resolve(DIST, dir, m[1].slice(2)).slice(DIST.length + 1),
  )
}

const firstLoad = new Set()
const queue = [entryMatch[1].replace(/^assets\//, 'assets/')]
while (queue.length) {
  const rel = queue.pop()
  if (firstLoad.has(rel)) continue
  firstLoad.add(rel)
  for (const dep of staticImports(rel, read(rel).toString('utf8'))) queue.push(dep)
}

console.log('\n## Bundle')
for (const rel of [...preloads]) {
  if (!firstLoad.has(rel)) firstLoad.add(rel)
}
const files = [...firstLoad].sort()
const totals = files.reduce(
  (acc, rel) => {
    const s = size(read(rel))
    console.log(`  · ${rel}  ${kb(s.raw)} / ${kb(s.gzip)} gzip`)
    return { raw: acc.raw + s.raw, gzip: acc.gzip + s.gzip }
  },
  { raw: 0, gzip: 0 },
)

const allJs = readdirSync(ASSETS).filter((f) => f.endsWith('.js'))
const tainted = allJs
  .map((f) => ({ f, hits: markerHits(readFileSync(resolve(ASSETS, f), 'utf8')) }))
  .filter((x) => x.hits.length > 0)

check(
  'no Neon Auth / Better Auth / jose code anywhere in dist/assets/*.js',
  tainted.length === 0,
  tainted.map((x) => `${x.f} (${x.hits.join(', ')})`).join('; '),
)
check(
  `first-load JS within budget (${kb(BUDGET_RAW_BYTES)} raw / ${kb(BUDGET_GZIP_BYTES)} gzip)`,
  totals.raw <= BUDGET_RAW_BYTES && totals.gzip <= BUDGET_GZIP_BYTES,
  `${kb(totals.raw)} raw / ${kb(totals.gzip)} gzip`,
)

console.log(`\n${passes} passed, ${failures} failed (bundle)`)
process.exit(failures ? 1 : 0)
