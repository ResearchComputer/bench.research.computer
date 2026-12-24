import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useCatalog } from '../hooks/useCatalog'
import { ApiError, api, describeApiError } from '../lib/api'
import { useScheduleWhen } from '../hooks/useScheduleWhen'
import { withModelId } from '../lib/endpoints'
import { cn, fmtCtx } from '../lib/format'
import { findModel, looksLikeHfId, suggestModels } from '../lib/modelPicker'
import { hostOf } from '../lib/payload'
import type { Endpoint, EndpointDraft, HfModelLookup, Model } from '../types'
import { Badge } from './Badge'
import { EndpointForm, type EndpointSubmission } from './EndpointForm'
import { ScheduleConsent, ScheduleErrorNote, ScheduleWhen } from './ScheduleFields'
import { CheckIcon, ServerIcon, XIcon } from './icons'

/**
 * "Bench a model" — the one form, top to bottom: *which model* (a combobox over the models on this site; a `org/name`
 * id is verified against the Hub as it is typed and gets a page on save), then *which endpoint* (a saved one from the
 * dropdown, or a new one), optionally *a schedule* for a recurring run from Cloudflare's edge, then *Save & run*.
 * App lands on the model page with the benchmark already going (or on Your automations for a schedule on its own).
 * Loaded lazily by App; only ever opened signed in — asked for signed out, the sign-in modal comes first.
 */
export function BenchDialog({
  initialModelId,
  initialHfId,
  endpoints,
  onClose,
  onSaved,
}: {
  initialModelId?: string
  /** A Hub-shaped id (a not-found page's "Bench …" button): it starts in the model field and is looked up. */
  initialHfId?: string
  /** The visitor's saved endpoints — offered for reuse in the form's dropdown. */
  endpoints: Endpoint[]
  onClose: () => void
  /**
   * The model the endpoint was saved against (after any Hub add), the validated draft, whether to run it now, —
   * when a saved endpoint was picked from the dropdown — that endpoint, to update rather than add a new one, and
   * whether a schedule was created for it (the recurring run then happens from the edge, on its own).
   */
  onSaved: (model: Model, draft: EndpointDraft, reps: number, run: boolean, reuse: Endpoint | null, scheduled: boolean) => void
}) {
  const catalog = useCatalog()
  const initial = initialModelId ? catalog.get(initialModelId) : undefined
  const [query, setQuery] = useState(initial?.name ?? initialHfId ?? '')
  // Chosen from the list; stays the pick while the text is untouched (a name can be ambiguous, a pick is not).
  const [picked, setPicked] = useState<Model | null>(initial ?? null)
  const [listOpen, setListOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [lookup, setLookup] = useState<LookupState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  // The recurring run, off unless asked for: its "When" picker, sharing and the consent exist only while it is on.
  const [scheduleOn, setScheduleOn] = useState(false)
  const when = useScheduleWhen()
  const [share, setShare] = useState(false)
  const [consent, setConsent] = useState(false)
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const scheduleRef = useRef<HTMLElement>(null)
  // Switched on, the option grows past the fold of a tall form: bring the revealed part into view.
  useEffect(() => {
    if (scheduleOn) scheduleRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [scheduleOn])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    inputRef.current?.focus()
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const text = query.trim()
  const onSite = picked && picked.name === text ? picked : findModel(catalog.models, text)
  // A Hub-shaped id that is not on the site is verified as it is typed (debounced) and added on save.
  const hubId = !onSite && looksLikeHfId(text) ? text : null

  useEffect(() => {
    if (!hubId) return
    let cancelled = false
    const timer = setTimeout(() => {
      if (cancelled) return
      catalog
        .lookup(hubId)
        .then((result) => {
          if (!cancelled) setLookup({ id: hubId, status: 'found', result })
        })
        .catch((err: unknown) => {
          if (!cancelled)
            setLookup({
              id: hubId,
              status: 'failed',
              message: describeApiError(err),
              code: err instanceof ApiError ? err.code : undefined,
            })
        })
    }, 350)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [hubId, catalog, retryTick])

  const found = hubId && lookup?.id === hubId && lookup.status === 'found' ? lookup.result : null
  const failed = hubId && lookup?.id === hubId && lookup.status === 'failed' ? lookup : null
  const looking = Boolean(hubId) && !found && !failed
  const suggestions = !onSite && !hubId && listOpen ? suggestModels(catalog.models, text) : []

  /** What the endpoint will be saved against: a model on the site, or the preview of a Hub repository added on save. */
  const resolved: Model | null = onSite
    ? onSite
    : found
      ? {
          id: found.slug,
          name: found.name,
          creator: found.creator,
          description: found.description,
          providerModelId: found.providerModelId,
          contextWindow: found.contextWindow,
          maxOutputTokens: null,
          tags: found.tags,
          origin: 'huggingface',
          hfId: found.hfId,
        }
      : null

  const choose = (m: Model) => {
    setQuery(m.name)
    setPicked(m)
    setListOpen(false)
    setError(null)
  }

  /** Checked before the endpoint fields: the model is the first field, so its problem is reported first. */
  const modelChosen = () => {
    if (resolved) return true
    setError(
      text
        ? `“${text}” is not a model on this site. Pick one from the list, or type a Hugging Face repository id like Qwen/Qwen3-32B.`
        : 'Choose the model this endpoint serves first — pick one from the list or type a Hugging Face repository id.',
    )
    inputRef.current?.focus()
    return false
  }

  const submit = async ({ draft, reps, action, reuse }: EndpointSubmission) => {
    if (!resolved) return
    setBusy(true)
    setError(null)
    setScheduleError(null)
    try {
      // A Hub repository not on the site yet is added now (it gets a public page); one that is → that page.
      const model = onSite ?? found?.existing ?? (await catalog.add(found!.hfId)).model
      // The schedule is created first, so a refused one (an endpoint the edge cannot reach, the limit…) saves nothing else.
      if (scheduleOn) {
        try {
          await api.createSchedule({
            label: draft.label.trim(),
            protocol: draft.protocol,
            baseUrl: draft.baseUrl.trim(),
            modelId: draft.modelId.trim(),
            catalogModelId: model.id,
            apiKey: draft.apiKey.trim(),
            reps,
            cron: when.cronCheck.ok ? when.cronCheck.expr.raw : when.cron,
            timezone: when.zone,
            share,
            consent: true,
          })
        } catch (err) {
          setScheduleError(describeApiError(err))
          return
        }
      }
      onSaved(model, draft, reps, action !== 'secondary', reuse ? withModelId(reuse, model.id, draft.modelId) : null, scheduleOn)
    } catch (err) {
      setError(describeApiError(err))
    } finally {
      setBusy(false)
    }
  }

  const listId = 'add-endpoint-model-options'

  /** The schedule option, between the endpoint fields and the repetitions — with the endpoint as typed so far. */
  const scheduleSection = (draft: EndpointDraft) => {
    const host = hostOf(draft.baseUrl)
    return (
      <section ref={scheduleRef} className="mt-5 space-y-3 scroll-mb-4" aria-label="Schedule">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
            checked={scheduleOn}
            onChange={(e) => {
              setScheduleOn(e.target.checked)
              setScheduleError(null)
            }}
          />
          <span className="text-sm">
            <span className="font-medium text-text">Also run it on a schedule</span>
            <span className="block text-xs text-text-muted">
              From Cloudflare&apos;s edge, with this endpoint&apos;s key — managed under Your automations.
            </span>
          </span>
        </label>
        {scheduleOn ? (
          <div className="space-y-4 rounded-lg border border-border bg-surface-2/60 p-4">
            <div>
              <div className="label">When</div>
              <ScheduleWhen when={when} idPrefix="add-endpoint-" />
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 text-xs text-text-muted">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
                checked={share}
                onChange={(e) => setShare(e.target.checked)}
              />
              <span>Publish each run to the leaderboard under my anonymous tag. Off, the results stay private.</span>
            </label>
            {draft.apiKey.trim() ? null : (
              <p className="text-xs leading-relaxed text-warn">
                No API key yet — a scheduled run only works against a server that needs no key and is reachable from the internet.
              </p>
            )}
            <ScheduleConsent id="add-endpoint-consent" host={host} checked={consent} onChange={setConsent} />
            {scheduleError ? <ScheduleErrorNote text={scheduleError} host={host} /> : null}
            <p className="text-xs leading-relaxed text-text-faint">
              <span className="font-medium text-text-muted">Save &amp; schedule</span> creates it and opens Your automations;{' '}
              <span className="font-medium text-text-muted">Save &amp; run</span> also measures it now, in this browser.
            </p>
          </div>
        ) : null}
      </section>
    )
  }

  const picker = (
    <div className="relative">
      <label htmlFor="add-endpoint-model" className="label">
        Model to bench
      </label>
      <input
        ref={inputRef}
        id="add-endpoint-model"
        role="combobox"
        aria-expanded={suggestions.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={suggestions[active] ? `${listId}-${active}` : undefined}
        className="input"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setPicked(null)
          setListOpen(true)
          setActive(0)
          setError(null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setListOpen(true)
            setActive((i) => (suggestions.length === 0 ? 0 : listOpen ? Math.min(i + 1, suggestions.length - 1) : 0))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((i) => Math.max(i - 1, 0))
          } else if (e.key === 'Enter') {
            // Enter picks from the list; it never submits the form from this field.
            e.preventDefault()
            const m = suggestions[active]
            if (m) choose(m)
          } else if (e.key === 'Escape' && suggestions.length > 0) {
            // Close the list first; a second Escape closes the dialog (document-level listener).
            e.stopPropagation()
            setListOpen(false)
          }
        }}
        onBlur={() => setListOpen(false)}
        maxLength={160}
        placeholder="Search the models on this site, or type a Hugging Face id (org/model)"
        autoComplete="off"
        spellCheck={false}
      />
      {suggestions.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Models on this site"
          className="absolute left-0 right-0 z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-pop"
          // Keep the input focused while an option is clicked, so the list does not close on blur before the click lands.
          onPointerDown={(e) => e.preventDefault()}
        >
          {suggestions.map((m, i) => (
            <li key={m.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(m)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors',
                  i === active ? 'bg-surface-3' : 'hover:bg-surface-3',
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm text-text">{m.name}</span>
                  <span className="block truncate text-xs text-text-faint">
                    {m.creator} · <span className="font-mono">/models/{m.id}</span>
                  </span>
                </span>
                {m.origin === 'huggingface' ? <Badge tone="outline">Hugging Face</Badge> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )

  let status: ReactNode
  if (error) {
    status = (
      <p role="alert" className="mt-2 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
        {error}
      </p>
    )
  } else if (onSite) {
    status = (
      <p className="mt-2 flex items-center gap-1.5 text-xs text-text-muted">
        <CheckIcon className="h-3.5 w-3.5 shrink-0 text-success" />
        <span className="truncate">
          {onSite.creator} · <span className="font-mono">/models/{onSite.id}</span> — the result lands on that page
        </span>
      </p>
    )
  } else if (found) {
    status = (
      <div
        className={cn('mt-2 rounded-lg border bg-surface-2 p-3', found.existing ? 'border-focus/40' : 'border-border')}
        aria-label="Repository"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-xs text-text-muted">{found.creator}</div>
            <div className="truncate text-base font-semibold tracking-tight text-text">{found.name}</div>
            <code className="block truncate text-xs text-text-faint">{found.hfId}</code>
          </div>
          {found.gated ? <Badge tone="neutral">Gated</Badge> : null}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-text-faint">
            Context window{' '}
            <span className="tnum text-text">{found.contextWindow ? `${fmtCtx(found.contextWindow)} tokens` : 'unknown'}</span>
          </span>
          {found.existing ? (
            <span className="flex items-center gap-1 text-success">
              <CheckIcon className="h-3.5 w-3.5" /> Already on this site — saved against its page
            </span>
          ) : (
            <span className="flex items-center gap-1 text-text-muted">
              <ServerIcon className="h-3.5 w-3.5" /> Added from Hugging Face when you save — it gets a public page
            </span>
          )}
        </div>
      </div>
    )
  } else if (failed) {
    status = (
      <div role="alert" className="mt-2 rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-xs">
        <p className="leading-relaxed text-text-muted">{failed.message}</p>
        {failed.code === 'HF_UNAVAILABLE' ? (
          <button type="button" className="btn-ghost -ml-1 mt-1 px-1 text-xs" onClick={() => setRetryTick((t) => t + 1)}>
            Try again
          </button>
        ) : null}
      </div>
    )
  } else if (looking) {
    status = (
      <p className="mt-2 flex items-center gap-1.5 text-xs text-text-faint" aria-live="polite">
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-border-strong border-t-accent" aria-hidden="true" /> Checking
        huggingface.co…
      </p>
    )
  } else if (!text) {
    status = (
      <p className="mt-2 text-xs leading-relaxed text-text-faint">
        Pick a model on this site, or type any public Hugging Face repository id — it gets a page here when you save.
      </p>
    )
  } else if (!hubId && suggestModels(catalog.models, text).length === 0) {
    status = (
      <p className="mt-2 text-xs leading-relaxed text-text-faint">
        No model on this site matches “{text}”. Type a Hugging Face repository id like{' '}
        <code className="font-mono text-text-muted">Qwen/Qwen3-32B</code> to add one.
      </p>
    )
  } else {
    status = null
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="bench-title"
        className="card shadow-pop max-h-[calc(100dvh-2rem)] w-full max-w-2xl overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="bench-title" className="text-lg font-semibold tracking-tight">
              Bench a model
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-text-muted">
              Pick the model and the endpoint to measure it on. Save stores the endpoint; Save & run starts the benchmark too.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="btn-ghost btn-icon">
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <EndpointForm
          model={resolved}
          saved={endpoints}
          preferSaved
          top={
            <>
              {picker}
              {/* A floor on the status line keeps the fields below from jumping as the lookup goes through its states. */}
              <div className="min-h-[2.25rem]">{status}</div>
            </>
          }
          idPrefix="add-endpoint-"
          className="mt-4"
          beforeActions={scheduleSection}
          submitLabel="Save & run benchmark"
          secondaryLabel={scheduleOn ? 'Save & schedule' : 'Save without running'}
          disabled={busy || looking || (scheduleOn && (!consent || !when.cronCheck.ok))}
          guard={modelChosen}
          onSubmit={(s) => void submit(s)}
        />
      </div>
    </div>,
    document.body,
  )
}

type LookupState = { id: string; status: 'failed'; message: string; code?: string } | { id: string; status: 'found'; result: HfModelLookup }
