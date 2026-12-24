/**
 * The publish payload — the one shape both the browser and the CLI send to
 * `POST /api/models/:modelId/results`. Dependency-free (no DOM, no Node) so every runtime can import it.
 */
import type { BenchmarkResult, Endpoint, PublishPayload } from '../types'

/** `host:port` of an endpoint URL — the only part of the URL that ever leaves the client. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url.trim()).host || null
  } catch {
    return null
  }
}

/** Builds the publish payload for a local result. */
export function toPublishPayload(result: BenchmarkResult, endpoint: Endpoint): PublishPayload {
  return {
    modelId: result.modelId,
    providerLabel: endpoint.label,
    protocol: endpoint.protocol,
    baseUrlHost: hostOf(endpoint.baseUrl),
    providerModelId: result.providerModelId,
    reps: result.reps,
    samples: result.samples,
    client: result.client,
  }
}
