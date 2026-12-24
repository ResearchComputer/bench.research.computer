import type { Protocol } from '../../types'
import { anthropicAdapter } from './anthropic'
import { geminiAdapter } from './gemini'
import { openaiAdapter } from './openai'
import type { ProtocolAdapter } from './types'

export const ADAPTERS: Record<Protocol, ProtocolAdapter> = {
  openai: openaiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
}

export const PROTOCOL_OPTIONS: Array<{ id: Protocol; label: string; hint: string }> = (
  Object.keys(ADAPTERS) as Protocol[]
).map((id) => ({ id, label: ADAPTERS[id].label, hint: ADAPTERS[id].hint }))

export function getAdapter(protocol: Protocol): ProtocolAdapter {
  const a = ADAPTERS[protocol]
  if (!a) throw new Error(`Unknown protocol: ${protocol}`)
  return a
}

export * from './types'
