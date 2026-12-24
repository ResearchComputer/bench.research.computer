import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * `npm run dev` serves the React app with HMR and proxies `/api/*` to the Worker started by
 * `npm run dev:api` (wrangler dev on :8787).
 *
 * The Worker only accepts same-origin auth requests and compares the browser's `Origin` with its
 * own URL. In production those are both `https://bench.research.computer`. Here the browser's
 * origin is Vite's (`http://localhost:5173`) while wrangler — which emulates the configured
 * custom domain — rewrites a request to its *own* address to `http://bench.research.computer`.
 * So, for requests that are genuinely same-origin from the browser's point of view, we present
 * them as same-origin to wrangler; anything else (a forged `Origin`) passes through untouched
 * and is rejected by the Worker exactly as it would be in production.
 */
const WORKER = process.env.WRANGLER_DEV_URL ?? 'http://127.0.0.1:8787'

export default defineConfig({
  // The test suites build with the fixture catalog compiled in (src/data/catalog.fixtures.ts); every other build
  // gets `false` here and the fixtures are folded out of the bundle.
  define: { __BENCH_FIXTURES__: JSON.stringify(process.env.BENCH_FIXTURES === '1') },
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': {
        target: WORKER,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq, req) => {
            const origin = req.headers.origin
            if (typeof origin !== 'string') return
            let sameHost = false
            try {
              sameHost = new URL(origin).host === req.headers.host
            } catch {
              /* malformed origin: leave it for the Worker to reject */
            }
            if (sameHost) proxyReq.setHeader('origin', new URL(WORKER).origin)
          })
        },
      },
      '/oauth': {
        target: WORKER,
        changeOrigin: true,
      },
    },
  },
})
