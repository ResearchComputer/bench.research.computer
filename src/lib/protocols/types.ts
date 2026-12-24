import type { Protocol } from '../../types'

export interface EndpointConfig {
  baseUrl: string
  apiKey: string
}

export interface CompletionRequest {
  model: string
  prompt: string
  maxTokens: number
  signal?: AbortSignal
  /** Called for every streamed delta (text or reasoning). */
  onToken: (text: string) => void
}

export interface CompletionResponse {
  outputText: string
  outputTokens: number | null
  promptTokens: number | null
}

export interface ProtocolAdapter {
  readonly id: Protocol
  readonly label: string
  readonly hint: string
  run(cfg: EndpointConfig, req: CompletionRequest): Promise<CompletionResponse>
}

/** First non-empty string among the candidates (some providers split content / reasoning fields). */
export function pickText(...values: Array<string | null | undefined>): string {
  for (const v of values) if (typeof v === 'string' && v.length > 0) return v
  return ''
}
