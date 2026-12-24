import { HttpError, isJson } from '../http'
import { parseSSE } from '../sse'
import type { CompletionRequest, CompletionResponse, EndpointConfig, ProtocolAdapter } from './types'

interface GeminiUsage {
  promptTokenCount?: number
  candidatesTokenCount?: number
}

interface GeminiPart {
  text?: string
  thought?: boolean
}

interface GeminiChunk {
  candidates?: Array<{ content?: { parts?: GeminiPart[] } }>
  usageMetadata?: GeminiUsage
  error?: { message?: string }
}

/** Google Gemini generateContent API (REST, SSE streaming). */
export const geminiAdapter: ProtocolAdapter = {
  id: 'gemini',
  label: 'Google Gemini',
  hint: 'generativelanguage.googleapis.com or Vertex AI express-mode endpoints.',
  async run(cfg: EndpointConfig, req: CompletionRequest): Promise<CompletionResponse> {
    const base = cfg.baseUrl.replace(/\/+$/, '')
    const root = /\/v\d+(?:beta)?(?:\/|$)/.test(base) ? base : `${base}/v1beta`
    const url = `${root}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: req.prompt }] }],
        generationConfig: { maxOutputTokens: req.maxTokens },
      }),
      signal: req.signal,
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      let message = body
      try {
        const json = JSON.parse(body) as GeminiChunk
        message = json.error?.message ?? body
      } catch {
        /* keep raw body */
      }
      throw new HttpError(res.status, message, { method: 'POST', url: res.url })
    }

    let text = ''
    let outputTokens: number | null = null
    let promptTokens: number | null = null

    const handle = (json: GeminiChunk) => {
      if (json.error) throw new Error(json.error.message ?? 'Provider returned an error')
      for (const part of json.candidates?.[0]?.content?.parts ?? []) {
        if (part.text) {
          text += part.text
          req.onToken(part.text)
        }
      }
      if (json.usageMetadata) {
        promptTokens = json.usageMetadata.promptTokenCount ?? promptTokens
        outputTokens = json.usageMetadata.candidatesTokenCount ?? outputTokens
      }
    }

    if (isJson(res)) {
      handle((await res.json()) as GeminiChunk)
    } else {
      if (!res.body) throw new Error('Empty response body')
      for await (const ev of parseSSE(res.body)) {
        try {
          handle(JSON.parse(ev.data) as GeminiChunk)
        } catch (e) {
          if (e instanceof SyntaxError) continue
          throw e
        }
      }
    }

    return { outputText: text, outputTokens, promptTokens }
  },
}
