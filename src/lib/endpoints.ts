import type { Endpoint, Model } from '../types'

/**
 * The model id to send this endpoint for `model`: what it was last run as for that model (or entered as, when it was
 * saved from a model page), else the model's default. Records from before endpoints were reusable carry a single
 * `modelId` and no `modelIds` — those keep sending it, whatever the model, as they always did.
 */
export function providerModelIdFor(endpoint: Endpoint, model: Pick<Model, 'id' | 'providerModelId'>): string {
  return endpoint.modelIds ? (endpoint.modelIds[model.id] ?? model.providerModelId) : endpoint.modelId
}

/** `endpoint`, remembering that it serves `providerModelId` for the site model `modelId` (the last run wins). */
export function withModelId(endpoint: Endpoint, modelId: string, providerModelId: string): Endpoint {
  return {
    ...endpoint,
    modelIds: { ...(endpoint.modelIds ?? {}), [modelId]: providerModelId },
  }
}

/** `endpoint` as it is run for `model` — the record with `modelId` set to what this run sends. */
export function endpointFor(endpoint: Endpoint, model: Pick<Model, 'id' | 'providerModelId'>): Endpoint {
  const providerModelId = providerModelIdFor(endpoint, model)
  return endpoint.modelId === providerModelId ? endpoint : { ...endpoint, modelId: providerModelId }
}
