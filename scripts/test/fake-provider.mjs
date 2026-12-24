// Fake OpenAI-compatible provider for the CLI, schedule and browser suites (and for trying the CLI by hand):
//   node scripts/test/fake-provider.mjs [port]      → prints "listening <port>", serves POST /v1/chat/completions
//   curl -N http://127.0.0.1:PORT/v1/chat/completions -d '{"model":"x","messages":[],"stream":true,"max_tokens":32}'
//   ("model":"no-such-model" → 404 model_not_found, for the failure paths; "rate-limited" → 429 Retry-After: 1 twice per process)
//
// Streams SSE chunks with real delays between them so TTFT and decode speed are measurable and distinct,
// reports usage on the final chunk, and records hits (GET /__hits) so tests can assert what was requested.
import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 0)
const hits = []

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * CORS for the browser suites (scripts/test/ui.mjs): the preflight *and* the response itself must carry the headers,
 * and `access-control-allow-headers: *` does not cover `authorization` in Chromium — so the names are spelled out.
 */
const cors = (req) => ({
  'access-control-allow-origin': req.headers.origin ?? '*',
  vary: 'origin',
  'access-control-allow-headers': 'authorization,content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '600',
})

createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/__hits') {
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify(hits))
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors(req))
    return res.end()
  }
  if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' })
    return res.end('{"error":{"message":"not found"}}')
  }
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw || '{}')
  hits.push({ url: req.url, authorization: req.headers.authorization ?? null, body })
  // As real providers answer an unknown model id — the failure path the schedule UI must explain (scripts/test/ui.mjs).
  if (body.model === 'no-such-model') {
    res.writeHead(404, { ...cors(req), 'content-type': 'application/json' })
    return res.end(
      '{"error":{"message":"The model `no-such-model` does not exist","type":"invalid_request_error","code":"model_not_found"}}',
    )
  }

  // A provider with a per-minute limit: the first two requests of a run answer 429 (with Retry-After), then it serves.
  if (body.model === 'rate-limited' && hits.filter((h) => h.body.model === 'rate-limited').length <= 2) {
    res.writeHead(429, { ...cors(req), 'content-type': 'application/json', 'retry-after': '1' })
    return res.end('{"error":{"message":"Rate limit of 15 requests per minute exceeded. Retry after 1 seconds.","type":"rate_limit_error"}}')
  }

  const long = body.max_tokens > 100
  const words = long
    ? 'Transformers process tokens through embeddings self-attention feed-forward layers stacking and final projection'.split(' ')
    : 'The quick brown fox jumps.'.split(' ')
  const chunk = (delta, extra = {}) =>
    `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ delta, finish_reason: null }], ...extra })}\n\n`

  res.writeHead(200, { ...cors(req), 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  await sleep(120) // prefill → first token
  res.write(chunk({ role: 'assistant', content: words[0] + ' ' }))
  for (const w of words.slice(1)) {
    await sleep(long ? 12 : 30) // decode step
    res.write(chunk({ content: w + ' ' }))
  }
  res.write(
    `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: words.length } })}\n\n`,
  )
  res.write('data: [DONE]\n\n')
  res.end()
}).listen(port, '127.0.0.1', function () {
  console.log(`listening ${this.address().port}`)
})
