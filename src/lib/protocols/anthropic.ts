import { isJson, throwIfNotOk } from '../http'
import { parseSSE } from '../sse'
import type { CompletionRequest, CompletionResponse, EndpointConfig, ProtocolAdapter } from './types'

interface AnthropicUsage {
  input_tokens?: number
  output_tokens?: number
}

interface AnthropicEvent {
  type?: string
  message?: { usage?: AnthropicUsage; content?: Array<{ type?: string; text?: string }> }
  delta?: { type?: string; text?: string; thinking?: string }
  usage?: AnthropicUsage
  error?: { message?: string; type?: string }
}

/** Anthropic Messages API. CORS is allowed when the "dangerous direct browser access" header is set. */
export const anthropicAdapter: ProtocolAdapter = {
  id: 'anthropic',
  label: 'Anthropic Messages',
  hint: 'api.anthropic.com or any /v1/messages compatible endpoint.',
  async run(cfg: EndpointConfig, req: CompletionRequest): Promise<CompletionResponse> {
    const base = cfg.baseUrl.replace(/\/+$/, '')
    const url = /\/v1(\/|$)/.test(base) ? `${base}/messages` : `${base}/v1/messages`

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: req.model,
        max_tokens: req.maxTokens,
        messages: [{ role: 'user', content: req.prompt }],
        stream: true,
      }),
      signal: req.signal,
    })
    await throwIfNotOk(res)

    let text = ''
    let outputTokens: number | null = null
    let promptTokens: number | null = null

    if (isJson(res)) {
      const json = (await res.json()) as AnthropicEvent
      for (const block of json.message?.content ?? []) {
        if (block.text) {
          text += block.text
          req.onToken(block.text)
        }
      }
      promptTokens = json.message?.usage?.input_tokens ?? null
      outputTokens = json.message?.usage?.output_tokens ?? null
    } else {
      if (!res.body) throw new Error('Empty response body')
      for await (const ev of parseSSE(res.body)) {
        let json: AnthropicEvent
        try {
          json = JSON.parse(ev.data) as AnthropicEvent
        } catch {
          continue
        }
        switch (json.type) {
          case 'error':
            throw new Error(json.error?.message ?? 'Provider returned an error event')
          case 'message_start':
            promptTokens = json.message?.usage?.input_tokens ?? null
            break
          case 'content_block_delta': {
            const t = json.delta?.type === 'thinking_delta' ? json.delta?.thinking : json.delta?.text
            if (t) {
              text += t
              req.onToken(t)
            }
            break
          }
          case 'message_delta':
            outputTokens = json.usage?.output_tokens ?? outputTokens
            break
        }
      }
    }

    return { outputText: text, outputTokens, promptTokens }
  },
}
