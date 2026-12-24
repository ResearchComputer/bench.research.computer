import { useState, type FormEvent, type ReactNode } from 'react'
import { PRESETS, presetModelId, type EndpointPreset } from '../data/presets'
import { providerModelIdFor } from '../lib/endpoints'
import { hostOf } from '../lib/payload'
import { PROTOCOL_OPTIONS } from '../lib/protocols'
import { maskKey, cn } from '../lib/format'
import type { Endpoint, EndpointDraft, Model, Protocol } from '../types'
import { Badge } from './Badge'
import { EyeIcon, PlayIcon } from './icons'

/** What the form hands back on submit. `reuse` is the saved endpoint chosen from the dropdown, when one was. */
export interface EndpointSubmission {
  draft: EndpointDraft
  reps: number
  /** `primary`, or `secondary` when a second submit button (`secondaryLabel`) was used. */
  action: string
  reuse: Endpoint | null
}

interface Props {
  /** The model the endpoint serves — drives the prefilled provider model id and its hint. `null` until one is chosen. */
  model: Model | null
  /** Rendered inside the <form> above the fields — the dialog's model picker lives here. */
  top?: ReactNode
  /** Rendered between the endpoint fields and the repetitions/actions block, with the draft as typed so far (the dialog's schedule option). */
  beforeActions?: (draft: EndpointDraft) => ReactNode
  /** Runs before the field checks; returning false stops the submit (the dialog refuses an unresolved model here, at its own field). */
  guard?: () => boolean
  /** Called with the validated draft once the checks pass (see `EndpointSubmission`). */
  onSubmit: (submission: EndpointSubmission) => void
  /** Label of the main submit button. */
  submitLabel: ReactNode
  /** Renders a second submit button next to the main one (dispatched with action "secondary"). */
  secondaryLabel?: ReactNode
  disabled?: boolean
  /** Class for the <form> itself. */
  className?: string
  /**
   * Prefix for every field id (`modelId` → `${prefix}modelId`), so a dialog open over a model page never shares an id with it.
   */
  idPrefix?: string
  /**
   * Saved endpoints to offer for reuse in an "Endpoint" dropdown above the fields — choosing one replaces the
   * connection fields with the endpoint's details and leaves only the provider model id to fill. Omit to always
   * collect a new endpoint.
   */
  saved?: Endpoint[]
  /** Start with the newest saved endpoint selected rather than "New endpoint…" (the dialog; the inline panel starts on "New"). */
  preferSaved?: boolean
}

const REPS_OPTIONS = [1, 3, 5] as const
const CUSTOM = 'custom'

/** The endpoint fields of the "Bench a model" dialog (account menu, index page, a not-found page, or a model page's button). */
export function EndpointForm({
  model,
  onSubmit,
  submitLabel,
  secondaryLabel,
  disabled,
  className,
  idPrefix = '',
  top,
  guard,
  saved,
  preferSaved,
  beforeActions,
}: Props) {
  const custom = PRESETS[PRESETS.length - 1]
  const newest = saved?.length ? saved[saved.length - 1] : null
  // '' = a new endpoint; otherwise the id of the saved endpoint being reused for this model.
  const [savedId, setSavedId] = useState(preferSaved && newest ? newest.id : '')
  const [preset, setPreset] = useState<string>(CUSTOM)
  const currentPreset = PRESETS.find((p) => p.id === preset) ?? custom
  const id = (name: string) => `${idPrefix}${name}`
  const reused = savedId ? (saved?.find((e) => e.id === savedId) ?? null) : null
  // What the provider model id starts as: for a reused endpoint, what it sends for this model; otherwise the
  // model's default as the preset spells it.
  const defaultModelId = reused
    ? model
      ? providerModelIdFor(reused, model)
      : reused.modelId
    : presetModelId(currentPreset, model?.providerModelId ?? '')

  const [label, setLabel] = useState('')
  const [protocol, setProtocol] = useState<Protocol>(custom.protocol)
  const [baseUrl, setBaseUrl] = useState(custom.baseUrl)
  const [apiKey, setApiKey] = useState('')
  const [modelId, setModelId] = useState(defaultModelId)
  // Until the visitor types their own id, picking a preset — or (in the dialog) choosing a model — re-derives it from
  // the model's default (see presetModelId).
  const [modelIdEdited, setModelIdEdited] = useState(false)
  const [reps, setReps] = useState<number>(3)
  const [showKey, setShowKey] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  // The prefilled id follows the preset, the model (in the dialog the model is chosen after the form is on screen)
  // and the reused endpoint until the visitor types their own. "Adjust state during render" on what changed since
  // last render; switching endpoints starts over, since the id belongs to the endpoint + model pair.
  const [lastSavedId, setLastSavedId] = useState(savedId)
  const [lastDefaultId, setLastDefaultId] = useState(defaultModelId)
  if (savedId !== lastSavedId || defaultModelId !== lastDefaultId) {
    const switched = savedId !== lastSavedId
    setLastSavedId(savedId)
    setLastDefaultId(defaultModelId)
    if (!modelIdEdited || switched) setModelId(defaultModelId)
    if (switched) setModelIdEdited(false)
  }

  const applyPreset = (p: EndpointPreset) => {
    setPreset(p.id)
    setProtocol(p.protocol)
    setBaseUrl(p.baseUrl)
    const isPresetLabel = !label || PRESETS.some((x) => x.label === label)
    if (isPresetLabel) setLabel(p.id === CUSTOM ? '' : p.label)
    if (formError) setFormError(null)
  }

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (guard && !guard()) return
    // A reused endpoint was validated when it was saved; only the model id is the visitor's here.
    if (!reused) {
      if (!label.trim()) {
        setFormError('Give this endpoint a name (e.g. "My vLLM box").')
        return
      }
      if (!/^https?:\/\/\S+$/i.test(baseUrl.trim())) {
        setFormError('Base URL must start with http:// or https://.')
        return
      }
    }
    if (!modelId.trim()) {
      setFormError(reused ? 'Enter the model id this provider expects for this model.' : 'Enter the model id the provider expects.')
      return
    }
    setFormError(null)
    const submitter = (e.nativeEvent as SubmitEvent).submitter
    const action = submitter instanceof HTMLButtonElement ? submitter.value : ''
    onSubmit({
      draft: reused
        ? {
            label: reused.label,
            protocol: reused.protocol,
            baseUrl: reused.baseUrl,
            apiKey: reused.apiKey,
            modelId: modelId.trim(),
          }
        : {
            label: label.trim(),
            protocol,
            baseUrl: baseUrl.trim(),
            apiKey: apiKey.trim(),
            modelId: modelId.trim(),
          },
      reps,
      action: action || 'primary',
      reuse: reused,
    })
  }

  const modelIdField = (
    <Field label="Provider model id" htmlFor={id('modelId')}>
      <input
        id={id('modelId')}
        className="input font-mono"
        value={modelId}
        onChange={(e) => {
          setModelId(e.target.value)
          setModelIdEdited(true)
        }}
        spellCheck={false}
      />
      <p className="mt-1 text-xs text-text-faint">
        {model ? (
          <>
            The id this provider uses for {model.name}
            {model.origin === 'huggingface' && model.hfId && model.hfId !== modelId ? (
              <>
                {' '}
                — on the Hub it is <code className="font-mono text-text-muted">{model.hfId}</code>
              </>
            ) : null}
            .
          </>
        ) : (
          <>Filled in once you pick the model above — change it if your provider names the model differently.</>
        )}
      </p>
    </Field>
  )
  const hasTop = Boolean(top) || Boolean(saved && saved.length > 0)

  return (
    <form onSubmit={submit} className={className} noValidate>
      {top}
      {saved && saved.length > 0 ? (
        <Field label="Endpoint" htmlFor={id('saved')} className={top ? 'mt-4' : undefined}>
          <select
            id={id('saved')}
            className="input-select sm:max-w-md"
            value={savedId}
            onChange={(e) => {
              setSavedId(e.target.value)
              setFormError(null)
            }}
          >
            <option value="">New endpoint…</option>
            {saved.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label} — {hostOf(e.baseUrl) ?? e.baseUrl} · {maskKey(e.apiKey)}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      {reused ? (
        <div className={cn('grid grid-cols-1 gap-4 lg:grid-cols-2', hasTop ? 'mt-5' : undefined)}>
          <div className="min-w-0 rounded-lg border border-border bg-surface-2/60 p-3 text-xs" aria-label="Saved endpoint">
            <div className="flex items-center gap-2 text-sm font-medium text-text">
              {reused.label}
              <Badge>{reused.protocol}</Badge>
            </div>
            <dl className="mt-2 space-y-1 font-mono text-xs">
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-text-faint">Base URL</dt>
                <dd className="break-all text-text">{reused.baseUrl}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-16 shrink-0 text-text-faint">API key</dt>
                <dd className="text-text">{maskKey(reused.apiKey)}</dd>
              </div>
            </dl>
            <p className="mt-2 truncate font-mono text-xs text-text-faint">
              → POST {previewUrl(reused.baseUrl, reused.protocol, modelId)}
            </p>
          </div>
          {modelIdField}
        </div>
      ) : (
        <>
          <div className={cn('grid grid-cols-1 gap-4 lg:grid-cols-2', hasTop ? 'mt-5' : undefined)}>
            <Field label="Provider preset" htmlFor={id('preset')}>
              <select
                id={id('preset')}
                className="input-select"
                value={preset}
                onChange={(e) => applyPreset(PRESETS.find((p) => p.id === e.target.value) ?? custom)}
              >
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              {currentPreset?.hint ? <p className="mt-1 text-xs text-text-faint">{currentPreset.hint}</p> : null}
            </Field>

            <Field label="Endpoint name" htmlFor={id('label')}>
              <input
                id={id('label')}
                className="input"
                placeholder="e.g. My vLLM box, OpenRouter, Groq…"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                autoComplete="off"
              />
            </Field>
          </div>

          <Field label="API protocol" htmlFor={id('protocol')} className="mt-5">
            <div
              className="grid grid-cols-1 gap-0.5 rounded-lg border border-border-strong bg-surface-2 p-1 sm:grid-cols-3"
              id={id('protocol')}
              role="group"
              aria-label="API protocol"
            >
              {PROTOCOL_OPTIONS.map((opt) => {
                const active = opt.id === protocol
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setProtocol(opt.id)}
                    aria-pressed={active}
                    className={cn(
                      'rounded-md px-3 py-1.5 text-left text-sm font-medium transition-colors',
                      active ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
                    )}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            {/* What the selected protocol talks to — one line, instead of a hint inside every segment. */}
            <p className="mt-1.5 text-xs text-text-faint">{PROTOCOL_OPTIONS.find((o) => o.id === protocol)?.hint}</p>
          </Field>

          <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Field label="Base URL" htmlFor={id('baseUrl')}>
              <input
                id={id('baseUrl')}
                className="input font-mono"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                autoComplete="off"
                spellCheck={false}
              />
              <p className="mt-1 truncate font-mono text-xs text-text-faint">→ POST {previewUrl(baseUrl, protocol, modelId)}</p>
            </Field>
            {modelIdField}
          </div>

          <Field label="API key" htmlFor={id('apiKey')} className="mt-5">
            <div className="relative">
              <input
                id={id('apiKey')}
                className="input pr-10 font-mono"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-…  (leave empty for local servers without auth)"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-text-faint transition-colors hover:text-text"
              >
                <EyeIcon off={showKey} className="h-4 w-4" />
              </button>
            </div>
          </Field>
        </>
      )}

      {beforeActions ? beforeActions({ label, protocol, baseUrl, apiKey, modelId }) : null}

      <div className="mt-5 flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <span className="label" id={id('reps-label')}>
            Repetitions per task
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-md border border-border-strong bg-surface-2 p-0.5" role="group" aria-labelledby={id('reps-label')}>
              {REPS_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setReps(n)}
                  aria-pressed={reps === n}
                  className={cn(
                    'tnum rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors',
                    reps === n ? 'bg-surface-3 text-text' : 'text-text-muted hover:text-text',
                  )}
                >
                  {n}×
                </button>
              ))}
            </div>
            <span className="text-xs text-text-faint">≈ {(16 + reps * 32 + reps * 512).toLocaleString()} output tokens total</span>
          </div>
        </div>
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
          {secondaryLabel ? (
            <button type="submit" value="secondary" className="btn sm:shrink-0" disabled={disabled}>
              {secondaryLabel}
            </button>
          ) : null}
          <button type="submit" value="primary" className="btn-primary sm:shrink-0" disabled={disabled}>
            <PlayIcon className="h-4 w-4" /> {submitLabel}
          </button>
        </div>
      </div>

      {formError ? (
        <p role="alert" className="mt-3 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
          {formError}
        </p>
      ) : null}
    </form>
  )
}

function previewUrl(baseUrl: string, protocol: Protocol, modelId: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) return '…'
  if (protocol === 'openai') return `${base}/chat/completions`
  if (protocol === 'anthropic') return /\/v1(\/|$)/.test(base) ? `${base}/messages` : `${base}/v1/messages`
  const root = /\/v\d+(?:beta)?(?:\/|$)/.test(base) ? base : `${base}/v1beta`
  return `${root}/models/${modelId || '{model}'}:streamGenerateContent`
}

function Field({ label, htmlFor, className, children }: { label: string; htmlFor: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="label">
        {label}
      </label>
      {children}
    </div>
  )
}
