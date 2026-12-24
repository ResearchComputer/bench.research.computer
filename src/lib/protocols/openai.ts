import { HttpError, isJson, joinUrl, throwIfNotOk } from '../http'
import { parseSSE } from '../sse'
import { pickText, type CompletionRequest, type CompletionResponse, type EndpointConfig, type ProtocolAdapter } from './types'

interface ChatMessage {
  content?: string | null
  reasoning_content?: string | null
  reasoning?: string | null
}

interface Usage {
  prompt_tokens?: number
  completion_tokens?: number
}

interface Chunk {
  choices?: Array<{ delta?: ChatMessage; message?: ChatMessage }>
  usage?: Usage | null
  error?: unknown
}

/** Base URLs known to reject `stream_options`. Cached so only the first (warm-up) request pays for the retry. */
const rejectsStreamOptions = new Set<string>()

/**
 * OpenAI Chat Completions compatible: OpenAI, Z.ai, Together, Groq, Fireworks,
 * OpenRouter, DeepInfra, Novita, vLLM, Ollama, llama.cpp, LM Studio, etc.
 */
export const openaiAdapter: ProtocolAdapter = {
  id: 'openai',
  label: 'OpenAI-compatible',
  hint: 'Any endpoint exposing POST /chat/completions with streaming.',
  async run(cfg: EndpointConfig, req: CompletionRequest): Promise<CompletionResponse> {
    const url = joinUrl(cfg.baseUrl, 'chat/completions')
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` }
    const body = {
      model: req.model,
      messages: [{ role: 'user', content: req.prompt }],
      max_tokens: req.maxTokens,
      stream: true,
    }
    const send = (withUsage: boolean) =>
      fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(withUsage ? { ...body, stream_options: { include_usage: true } } : body),
        signal: req.signal,
      })

    const wantUsage = !rejectsStreamOptions.has(url)
    let res = await send(wantUsage)

    // Some compatible servers reject stream_options; retry once without it and remember.
    if (!res.ok && res.status === 400 && wantUsage) {
      const text = await res.text()
      if (/stream_options/i.test(text)) {
        rejectsStreamOptions.add(url)
        res = await send(false)
      } else {
        throw new HttpError(res.status, text, { method: 'POST', url: res.url || url })
      }
    }
    await throwIfNotOk(res)

    let text = ''
    let outputTokens: number | null = null
    let promptTokens: number | null = null

    if (isJson(res)) {
      const json = (await res.json()) as Chunk
      if (json.error) throw new Error(String((json.error as { message?: string })?.message ?? json.error))
      const msg = json.choices?.[0]?.message
      const t = pickText(msg?.content, msg?.reasoning_content, msg?.reasoning)
      if (t) {
        text += t
        req.onToken(t)
      }
      outputTokens = json.usage?.completion_tokens ?? null
      promptTokens = json.usage?.prompt_tokens ?? null
    } else {
      if (!res.body) throw new Error('Empty response body')
      for await (const ev of parseSSE(res.body)) {
        if (ev.data === '[DONE]') break
        let json: Chunk
        try {
          json = JSON.parse(ev.data) as Chunk
        } catch {
          continue
        }
        if (json.error) {
          const err = json.error as { message?: string }
          throw new Error(err?.message ?? 'Provider returned an error event')
        }
        const delta = json.choices?.[0]?.delta
        const t = pickText(delta?.content, delta?.reasoning_content, delta?.reasoning)
        if (t) {
          text += t
          req.onToken(t)
        }
        if (json.usage) {
          outputTokens = json.usage.completion_tokens ?? outputTokens
          promptTokens = json.usage.prompt_tokens ?? promptTokens
        }
      }
    }

    return { outputText: text, outputTokens, promptTokens }
  },
}
