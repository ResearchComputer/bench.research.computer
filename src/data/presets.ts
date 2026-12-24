import type { Protocol } from '../types'

export interface EndpointPreset {
  id: string
  label: string
  protocol: Protocol
  baseUrl: string
  /** Optional hint shown under the form when this preset is selected. */
  hint?: string
  /** Set when the provider spells a Hugging Face repository id in lower case (`Qwen/Qwen3-32B` → `qwen/qwen3-32b`). */
  lowercasesModelId?: true
}

/**
 * The model id to prefill for `preset`. Providers that mirror the Hub keep the model's default id (for models added
 * from Hugging Face that *is* the repository id); the few that lowercase it get the lowercased form. Anything else —
 * Fireworks' `accounts/…`, Ollama's `qwen3:32b` — is left for the visitor to type: a wrong guess would be worse
 * than the default, which at least matches the provider's own documentation of the Hub name.
 */
export function presetModelId(preset: EndpointPreset, defaultModelId: string): string {
  return preset.lowercasesModelId ? defaultModelId.toLowerCase() : defaultModelId
}

/** Quick-fill presets for the "Add your endpoint" form. */
export const PRESETS: EndpointPreset[] = [
  { id: 'zai', label: 'Z.ai', protocol: 'openai', baseUrl: 'https://api.z.ai/api/paas/v4' },
  { id: 'zai-coding', label: 'Z.ai (Coding Plan)', protocol: 'openai', baseUrl: 'https://api.z.ai/api/coding/paas/v4' },
  { id: 'openai', label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' },
  { id: 'gemini', label: 'Google Gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'openrouter', label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', lowercasesModelId: true },
  { id: 'huggingface', label: 'Hugging Face Inference', protocol: 'openai', baseUrl: 'https://router.huggingface.co/v1',
    hint: 'OpenAI-compatible router over many providers; the model id is the Hub repository id. Needs a Hugging Face token with inference quota.' },
  { id: 'together', label: 'Together AI', protocol: 'openai', baseUrl: 'https://api.together.xyz/v1' },
  { id: 'fireworks', label: 'Fireworks AI', protocol: 'openai', baseUrl: 'https://api.fireworks.ai/inference/v1' },
  { id: 'groq', label: 'Groq', protocol: 'openai', baseUrl: 'https://api.groq.com/openai/v1', lowercasesModelId: true },
  { id: 'deepinfra', label: 'DeepInfra', protocol: 'openai', baseUrl: 'https://api.deepinfra.com/v1/openai' },
  { id: 'novita', label: 'Novita AI', protocol: 'openai', baseUrl: 'https://api.novita.ai/v3/openai' },
  { id: 'siliconflow', label: 'SiliconFlow', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1' },
  { id: 'cscs', label: 'CSCS Inference', protocol: 'openai', baseUrl: 'https://api.inference.cscs.ch/v1',
    hint: 'Swiss National Supercomputing Centre, OpenAI-compatible; the model id is exactly as listed by GET https://api.inference.cscs.ch/v1/models with your key. The API sends no CORS headers, so a browser run cannot reach it — schedule it as an automation instead: scheduled runs execute on the server.' },
  { id: 'ollama', label: 'Ollama (local)', protocol: 'openai', baseUrl: 'http://localhost:11434/v1',
    hint: 'Set OLLAMA_ORIGINS=* (or your site origin) so the browser can call it cross-origin.' },
  { id: 'vllm', label: 'vLLM (self-hosted)', protocol: 'openai', baseUrl: 'http://localhost:8000/v1',
    hint: 'Start vLLM with --allowed-origins "<site origin>" to enable CORS.' },
  { id: 'custom', label: 'Custom…', protocol: 'openai', baseUrl: '' },
]
