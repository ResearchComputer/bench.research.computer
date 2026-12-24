// Mock of Ada AI OAuth 2.0 (+ PKCE) for local dev and tests.
//
//   node scripts/mock-ada-oauth.mjs          # listens on 127.0.0.1:7070 (PORT to change)
//   GET  /oauth/authorize                    Authorization Code + PKCE S256 consent screen (or instant redirect when autoApprove)
//   POST /oauth/token                        Basic auth (or client_secret_post), single-use code, PKCE S256 verification
//   GET  /oauth/userinfo                     Bearer sk-ada-... → { sub, user_id, email, name?, workspace_*, scopes }
//   POST /oauth/revoke                       Basic auth → revokes token immediately
//   GET  /__log                              request log (JSON)
//   POST /__reset                            clears request log and failure injections
//   POST /__next-user                        sets { sub, user_id, email, name, autoApprove } for the next authorize request
//   POST /__fail                             { path: '/oauth/token' | '/oauth/userinfo', status?: 500 } one-shot failure injection
//
// Also mocks the slice of the Hugging Face Hub API used by worker/models.ts under /hf.
import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'

const PORT = Number(process.env.PORT ?? 7070)
const DEFAULT_CLIENT_ID = process.env.ADA_AI_CLIENT_ID ?? 'ada_test_client'
const DEFAULT_CLIENT_SECRET = process.env.ADA_AI_CLIENT_SECRET ?? 'ada_test_secret_0123456789abcdef'

const codes = new Map() // code -> { clientId, redirectUri, codeChallenge, scope, user }
const tokens = new Map() // accessToken -> { user, scope }
const pendingConsents = new Map() // txId -> { clientId, redirectUri, state, codeChallenge, scope, user }
const failOnce = new Map() // path -> status code
export const requestLog = []

let nextUser = {
  sub: 'user_1',
  user_id: 1,
  email: 'dev@example.com',
  name: 'Dev User',
  autoApprove: false,
}

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}
const html = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
  res.end(body)
}
const readBody = (req) =>
  new Promise((resolve) => {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => resolve(data))
  })
const escapeHtml = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function sha256Base64Url(input) {
  return createHash('sha256').update(input).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function parseClientCredentials(req, params) {
  const auth = req.headers.authorization ?? ''
  if (auth.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8')
    const idx = decoded.indexOf(':')
    if (idx >= 0) return { clientId: decoded.slice(0, idx), clientSecret: decoded.slice(idx + 1) }
  }
  return {
    clientId: params.get('client_id') ?? '',
    clientSecret: params.get('client_secret') ?? '',
  }
}

function parseFormOrJson(raw, contentType) {
  if ((contentType ?? '').includes('application/json')) {
    const obj = JSON.parse(raw || '{}')
    return new URLSearchParams(
      Object.entries(obj)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => [k, String(v)]),
    )
  }
  return new URLSearchParams(raw)
}

function mintCode({ clientId, redirectUri, codeChallenge, scope, user }) {
  const code = `ada_code_${randomBytes(16).toString('hex')}`
  codes.set(code, { clientId, redirectUri, codeChallenge, scope, user: { ...user } })
  return code
}

// Repositories the Hub mock knows, keyed by lowercase `org/name` (the Hub resolves ids case-insensitively).
const HF_BASE = {
  private: false,
  library_name: 'transformers',
  tags: ['transformers', 'safetensors'],
  downloads: 0,
  likes: 0,
  sha: '0000000000000000000000000000000000000000',
  gated: false,
}
const HF_REPOS = {
  'qwen/qwen3-32b': {
    ...HF_BASE,
    id: 'Qwen/Qwen3-32B',
    modelId: 'Qwen/Qwen3-32B',
    author: 'Qwen',
    pipeline_tag: 'text-generation',
    tags: [
      'transformers',
      'safetensors',
      'qwen3',
      'text-generation',
      'conversational',
      'en',
      'license:apache-2.0',
      'base_model:quantized:Qwen/Qwen3-32B',
    ],
    downloads: 2_345_678,
    likes: 321,
    sha: 'f5f6f7e8d9c0b1a2f3e4d5c6b7a8f9e0d1c2b3a4',
    config: { architectures: ['Qwen3ForCausalLM'], max_position_embeddings: 40960, vocab_size: 151936 },
  },
  'test/image-model': {
    ...HF_BASE,
    id: 'Test/Image-Model',
    modelId: 'Test/Image-Model',
    author: 'Test',
    pipeline_tag: 'text-to-image',
    tags: ['diffusers', 'text-to-image', 'license:mit'],
    downloads: 12,
    likes: 1,
    config: { _class_name: 'UNet2DConditionModel' },
  },
  'test/renamed': {
    ...HF_BASE,
    id: 'Test/Canonical',
    modelId: 'Test/Canonical',
    pipeline_tag: 'text-generation',
    author: 'Test',
    tags: ['transformers', 'safetensors', 'text-generation'],
    downloads: 0,
    likes: 0,
    config: null,
  },
  'test/noconfig': {
    ...HF_BASE,
    id: 'Test/NoConfig',
    modelId: 'Test/NoConfig',
    pipeline_tag: 'text-generation',
    author: 'Test',
    tags: ['pytorch', 'text-generation'],
    downloads: 0,
    likes: 0,
    config: null,
  },
  'test/gated': {
    ...HF_BASE,
    id: 'Test/Gated',
    modelId: 'Test/Gated',
    author: 'Test',
    pipeline_tag: 'text-generation',
    tags: ['transformers', 'safetensors', 'license:other', 'conversational'],
    downloads: 5000,
    likes: 42,
    gated: 'auto',
    testGated: true,
    config: { max_position_embeddings: 8192 },
  },
  'test/multimodal': {
    ...HF_BASE,
    id: 'Test/Multimodal',
    modelId: 'Test/Multimodal',
    author: 'Test',
    pipeline_tag: 'image-text-to-text',
    tags: ['transformers', 'image-text-to-text', 'conversational', 'license:apache-2.0'],
    downloads: 7,
    likes: 0,
    config: { text_config: { max_position_embeddings: 32768 }, vision_config: {} },
  },
}

function hfRoute(path) {
  let m = /^\/hf\/api\/models\/([^/]+)\/([^/]+)$/.exec(path)
  if (m) return { kind: 'api', org: m[1], name: m[2] }
  m = /^\/hf\/api\/models\/([^/]+)$/.exec(path)
  if (m) return { kind: 'api', org: 'huggingface', name: m[1] }
  m = /^\/hf\/([^/]+)\/([^/]+)\/raw\/main\/config\.json$/.exec(path)
  if (m) {
    const repo = HF_REPOS[`${m[1]}/${m[2]}`.toLowerCase()] ?? { config: null }
    return { kind: 'config', org: m[1], name: m[2], repo }
  }
  return { kind: 'unknown' }
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const path = url.pathname
  requestLog.push({ method: req.method, path, query: Object.fromEntries(url.searchParams.entries()) })

  // ---- Ada AI OAuth 2.0 + PKCE endpoints -------------------------------------------------
  if (req.method === 'GET' && path === '/oauth/authorize') {
    const responseType = url.searchParams.get('response_type')
    const clientId = url.searchParams.get('client_id') ?? ''
    const redirectUri = url.searchParams.get('redirect_uri') ?? ''
    const state = url.searchParams.get('state') ?? ''
    const codeChallenge = url.searchParams.get('code_challenge') ?? ''
    const codeChallengeMethod = url.searchParams.get('code_challenge_method') ?? ''
    const scope = url.searchParams.get('scope') ?? ''
    const scopes = scope.split(/\s+/).filter(Boolean)

    if (responseType !== 'code') return json(res, 400, { error: 'unsupported_response_type' })
    if (!clientId || !redirectUri || !state || !codeChallenge || codeChallengeMethod !== 'S256') {
      return json(res, 400, { error: 'invalid_request', error_description: 'Missing required PKCE/OAuth parameter' })
    }
    if (!scopes.includes('identity:read')) {
      return json(res, 400, { error: 'invalid_scope', error_description: 'Scope must include identity:read' })
    }

    const user = { ...nextUser }
    if (user.autoApprove) {
      const code = mintCode({ clientId, redirectUri, codeChallenge, scope, user })
      const target = new URL(redirectUri)
      target.searchParams.set('code', code)
      target.searchParams.set('state', state)
      res.writeHead(302, { Location: target.toString() })
      return res.end()
    }

    const txId = randomBytes(12).toString('hex')
    pendingConsents.set(txId, { clientId, redirectUri, state, codeChallenge, scope, user })
    const denyUrl = new URL(redirectUri)
    denyUrl.searchParams.set('error', 'access_denied')
    denyUrl.searchParams.set('state', state)

    return html(
      res,
      200,
      `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Ada AI — Authorize</title></head>
  <body style="font-family: system-ui, sans-serif; max-width: 420px; margin: 48px auto; padding: 24px; border: 1px solid #ddd; border-radius: 12px;">
    <h1 style="font-size: 20px; margin: 0 0 8px;">Authorize bench.research.computer</h1>
    <p style="color: #555; font-size: 14px;">Signed in as <strong>${escapeHtml(user.name ?? user.email)}</strong> (${escapeHtml(user.email)})</p>
    <p style="color: #555; font-size: 13px;">Requested scope: <code>${escapeHtml(scope)}</code></p>
    <form method="POST" action="/oauth/approve" style="display: flex; gap: 12px; margin-top: 20px;">
      <input type="hidden" name="tx" value="${escapeHtml(txId)}" />
      <button type="submit" style="padding: 8px 16px; cursor: pointer;">Authorize</button>
      <a href="${escapeHtml(denyUrl.toString())}" style="padding: 8px 16px; border: 1px solid #ccc; text-decoration: none; color: #333; border-radius: 4px;">Deny</a>
    </form>
  </body>
</html>`,
    )
  }

  if (req.method === 'POST' && path === '/oauth/approve') {
    const params = new URLSearchParams(await readBody(req))
    const txId = params.get('tx') ?? ''
    const tx = pendingConsents.get(txId)
    pendingConsents.delete(txId)
    if (!tx) return json(res, 400, { error: 'invalid_request', error_description: 'Unknown consent transaction' })
    const code = mintCode(tx)
    const target = new URL(tx.redirectUri)
    target.searchParams.set('code', code)
    target.searchParams.set('state', tx.state)
    res.writeHead(302, { Location: target.toString() })
    return res.end()
  }

  if (req.method === 'POST' && path === '/oauth/token') {
    if (failOnce.has('/oauth/token')) {
      const status = failOnce.get('/oauth/token')
      failOnce.delete('/oauth/token')
      return json(res, status, { error: 'server_error', error_description: 'Injected token failure' })
    }
    const raw = await readBody(req)
    let params
    try {
      params = parseFormOrJson(raw, req.headers['content-type'])
    } catch {
      return json(res, 400, { error: 'invalid_request' })
    }
    const { clientId, clientSecret } = parseClientCredentials(req, params)
    if (clientId !== DEFAULT_CLIENT_ID || clientSecret !== DEFAULT_CLIENT_SECRET) {
      return json(res, 401, { error: 'invalid_client' })
    }
    if (params.get('grant_type') !== 'authorization_code') {
      return json(res, 400, { error: 'unsupported_grant_type' })
    }
    const code = params.get('code') ?? ''
    const entry = codes.get(code)
    codes.delete(code) // single-use
    if (!entry) return json(res, 400, { error: 'invalid_grant', error_description: 'Unknown or reused code' })
    if (entry.clientId !== clientId || entry.redirectUri !== (params.get('redirect_uri') ?? '')) {
      return json(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri or client_id mismatch' })
    }
    const verifier = params.get('code_verifier') ?? ''
    if (!verifier || sha256Base64Url(verifier) !== entry.codeChallenge) {
      return json(res, 400, { error: 'invalid_grant', error_description: 'PKCE verification failed' })
    }

    const accessToken = `sk-ada-${randomBytes(16).toString('hex')}`
    tokens.set(accessToken, { user: entry.user, scope: entry.scope })
    const userPayload = {
      sub: entry.user.sub,
      user_id: entry.user.user_id,
      email: entry.user.email,
      ...(entry.user.name !== undefined ? { name: entry.user.name } : {}),
    }
    return json(res, 200, {
      access_token: accessToken,
      token_type: 'Bearer',
      scope: entry.scope,
      workspace_id: 42,
      user: userPayload,
    })
  }

  if (req.method === 'GET' && path === '/oauth/userinfo') {
    if (failOnce.has('/oauth/userinfo')) {
      const status = failOnce.get('/oauth/userinfo')
      failOnce.delete('/oauth/userinfo')
      return json(res, status, { error: 'server_error', error_description: 'Injected userinfo failure' })
    }
    const auth = req.headers.authorization ?? ''
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim())
    const token = match?.[1]?.trim() ?? ''
    const rec = tokens.get(token)
    if (!rec) return json(res, 401, { error: 'invalid_token' })
    return json(res, 200, {
      sub: rec.user.sub,
      user_id: rec.user.user_id,
      email: rec.user.email,
      ...(rec.user.name !== undefined ? { name: rec.user.name } : {}),
      ...(rec.user.picture !== undefined ? { picture: rec.user.picture } : {}),
      workspace_id: 42,
      workspace_name: 'Personal',
      workspace_is_personal: true,
      scopes: rec.scope.split(/\s+/).filter(Boolean),
    })
  }

  if (req.method === 'POST' && path === '/oauth/revoke') {
    const raw = await readBody(req)
    const params = parseFormOrJson(raw, req.headers['content-type'])
    const { clientId, clientSecret } = parseClientCredentials(req, params)
    if (clientId !== DEFAULT_CLIENT_ID || clientSecret !== DEFAULT_CLIENT_SECRET) {
      return json(res, 401, { error: 'invalid_client' })
    }
    const token = params.get('token') ?? ''
    if (token) tokens.delete(token)
    requestLog.push({ method: 'REVOKE', path: '/oauth/revoke', revoked: Boolean(token) })
    return json(res, 200, { ok: true })
  }

  // ---- Hugging Face Hub mock (worker/models.ts) ------------------------------------------
  if (req.method === 'GET' && (path.startsWith('/hf/api/models/') || /^\/hf\/[^/]+\/[^/]+\/raw\/main\/config\.json$/.test(path))) {
    const hf = hfRoute(path)
    if (hf.kind === 'config') {
      if (hf.repo.testGated) return json(res, 401, { error: 'Access to this resource is restricted.' })
      if (!hf.repo.config) return json(res, 404, { error: 'Entry not found.' })
      res.writeHead(200, { 'content-type': 'text/plain' })
      return res.end(JSON.stringify(hf.repo.config))
    }
    if (hf.kind !== 'api') return json(res, 404, { error: 'Entry not found.' })
    if (req.headers.accept !== 'application/json') return json(res, 406, { error: 'Unsupported accept header.' })
    const repo = HF_REPOS[`${hf.org}/${hf.name}`.toLowerCase()]
    if (!repo) return json(res, 401, { error: 'Invalid username or password.' })
    const { config: _config, testGated: _gated, ...api } = repo
    return json(res, 200, api)
  }

  // ---- Test control endpoints ------------------------------------------------------------
  if (req.method === 'GET' && path === '/__log') return json(res, 200, requestLog)
  if (req.method === 'POST' && path === '/__reset') {
    requestLog.length = 0
    failOnce.clear()
    pendingConsents.clear()
    return json(res, 200, { ok: true })
  }
  if (req.method === 'POST' && path === '/__next-user') {
    const body = JSON.parse((await readBody(req)) || '{}')
    nextUser = {
      sub: body.sub ?? 'user_1',
      user_id: body.user_id ?? 1,
      email: body.email ?? 'dev@example.com',
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.picture !== undefined ? { picture: body.picture } : {}),
      autoApprove: body.autoApprove === true,
    }
    return json(res, 200, nextUser)
  }
  if (req.method === 'POST' && path === '/__fail') {
    const body = JSON.parse((await readBody(req)) || '{}')
    if (body.path) failOnce.set(body.path, Number(body.status ?? 500))
    return json(res, 200, { ok: true })
  }

  json(res, 404, { error: 'not_found', message: `No mock for ${req.method} ${path}` })
})

server.listen(PORT, '127.0.0.1', () => console.log(`mock ada oauth listening on http://127.0.0.1:${PORT}`))
