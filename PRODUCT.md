# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: developers and researchers who run or consume LLMs and want to know how a model performs *on a given
provider's serving* — time to first token, output speed, latency — measured from a real network, and who may hold an
API key for one or more providers (OpenAI, Z.ai, OpenRouter, Together, CSCS / Swiss AI, a self-hosted vLLM…).
Secondary: a visitor with no key, comparing what others published. *(Inferred from README.md and the UI copy; confirm.)*

## Product Purpose

bench.research.computer: per-model provider comparison pages in the style of
artificialanalysis.ai/models/<model>/providers, with one difference — **anyone can plug in their own endpoint + API key
and benchmark it live from the browser, and publish the result** to the public comparison table. The site holds no
provider keys and takes no measurements of its own: every number on it was measured with a visitor's key — in their
browser, with the CLI, or by the Worker on a schedule they created. Success: a visitor can, in minutes, see how a model
performs across providers, and add a measurement of their own that others can see.

## Positioning

"Measured from your own browser": visitor-run benchmarks (browser, CLI, or scheduled from Cloudflare's edge) with
opt-in publishing, instead of a central lab's numbers. Any OpenAI-compatible, Anthropic Messages or Gemini endpoint
works; any public Hugging Face repository can become a model page.

## Operating Context

- **Model page** `/models/:id/providers`: sortable table of time to first token, output speed and latency across
  providers; rows are listed-provider rows (only a built-in model can have them — none in production today), the
  visitor's own runs (kept in `localStorage`) and published rows from other visitors (D1). A published row stands for
  one endpoint's latest run; every earlier run is kept as its history (expand the row → *Over time*). Removing a row
  removes the endpoint's whole series.
- **"Bench a model"** (index, account menu, a model page's button, a not-found page): model (site search or a Hub
  repository id) + endpoint (a saved one or a new one) + an optional schedule; *Save & run* / *Save & schedule*.
- **Your automations**: recurring runs from Cloudflare's edge with the key stored encrypted (explicit consent);
  private by default, public optional.
- **CLI** `scripts/benchmark.ts` with publish tokens; publishing creates a missing page when the model is a public Hub
  repository; `--rpm` paces runs under a provider's per-minute limit.
- **Your dashboard**: the account's own results across endpoints, schedules and the token ledger.
- **Rankings on the index**: every published run by model and provider as a ranked bar chart (output speed / time to
  first token / latency), a speed-vs-first-token scatter, provider chips, an optional overlay of the visitor's own
  unpublished runs; bars and points carry each run's range over its repetitions.

## Capabilities and Constraints

- Fixed, published tasks: two prompts; medians over repetitions after one discarded warm-up, so runs from different
  networks are comparable (the methodology page spells it out).
- Keys never leave the device unless the visitor schedules (then AES-256-GCM-encrypted on the server, erased with the
  schedule). Publishing stores the measurements, the endpoint's hostname, the provider model id and an anonymous tag —
  never the key or the full URL.
- Nothing public unless published; signed in, the account also keeps a private ledger of runs (hostname, model id,
  token counts — never prompts or completions).
- Protocols: OpenAI-compatible, Anthropic Messages, Google Gemini. Providers whose APIs send no CORS headers
  (CSCS Inference, for one) can only be measured by the CLI or a schedule.
- Models: production ships none built in; every model is a public Hugging Face repository a visitor added (D1). Model
  rows are never edited, and never deleted once results or schedules point at them.
- Sign-in: Ada AI OAuth 2.0 + PKCE (`identity:read`). Adding a model, schedules and publish tokens need a session or a publish
  token; reading everything public needs nothing.
- Stack: React 19 + Vite + Tailwind CSS v4, Cloudflare Worker + D1. Test suites cover bundle, unit, API, CLI,
  schedules and the browser UI (600 checks).
- Open decisions: none recorded.

## Brand Commitments

- Name and domain: bench.research.computer. Mark: three ascending bars. Tagline: "LLM provider benchmarks, measured
  from your own browser."
- Voice: plain, second person where the visitor acts ("your own browser", "your network"), short sentences, American
  English. The three promises on the index are tested copy: "Keys never leave your browser — unless you schedule",
  "Fixed, published tasks", "Nothing public unless you publish".
- The footer credits the method: "methodology inspired by Artificial Analysis".

## Evidence on Hand

- Production (2026-12-18): 19 model pages, each with one published Swiss AI (CSCS) result measured with the CLI;
  schedules and the token ledger in use by the owner's account.
- `bench.config.json` (the 19 Swiss AI endpoints), `examples/bench.config.json`, the methodology article, and a README
  with the full API and CLI reference.
- No testimonials, press or third-party benchmarks exist. Nothing of the kind may be invented.

## Product Principles

1. The visitor's key stays theirs: local by default, stored only with explicit consent for a schedule.
2. Comparable by construction: fixed tasks and medians, so a number from one network means the same as from another.
3. Nothing public without a publish; everything published is attributable to an anonymous tag and deletable by its owner.
4. Any endpoint, any model: three protocols; any public Hub repository can have a page.
5. The site measures nothing itself and keeps no keys — trust is the product.

## Accessibility & Inclusion

Light and dark themes that follow the device by default; every color meets AA contrast in both; dialogs and menus are
keyboard-operable; pages hold down to 320 px. *(From the code and the test suite; confirm as a requirement.)*
