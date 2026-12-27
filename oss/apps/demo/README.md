# @uptimizr/demo — backend-less, in-browser demo

A fully **in-browser** demo of Uptimizr that powers `demo.uptimizr.com`. The playground feeds an
analytics store running **in the visitor's browser** (DuckDB-Wasm), and the dashboard reads from it
through a Service-Worker collector shim. **No hosted database, no server, nothing leaves the
browser.**

It reuses the existing playground and dashboard apps **unchanged** — this package is just the shell
that composes them and supplies the in-browser store.

See the full design and rationale in
[docs/phases/demo-in-browser-design.md](../../../docs/phases/demo-in-browser-design.md).

## How it works

```
demo.uptimizr.com  (one origin)
 ├─ /                  welcome screen + side-by-side split view  (this app)
 ├─ /playground/*      staged playground build (collector URL → "/")
 ├─ /dashboard/*       staged dashboard build   (collector URL → "/")
 ├─ sw.js              Service Worker: intercepts /api/v1/* and bridges to the page
 └─ DuckDB-Wasm        in-memory analytics store, owned by the top page
```

1. **Welcome screen** ([src/components/WelcomeScreen.tsx](src/components/WelcomeScreen.tsx)) runs a
   one-time **“Prepare demo”** precache (Service Worker + DuckDB-Wasm warm-up), cached locally so
   later visits open instantly and offline.
2. **Split view** ([src/components/SplitView.tsx](src/components/SplitView.tsx)) embeds the
   playground and dashboard as same-origin iframes; interacting with the 3D scene lights up the
   dashboard live.
3. The **Service Worker** ([public/sw.js](public/sw.js)) intercepts the collector HTTP API and
   forwards each request to the controlling page via `MessageChannel`.
4. The **page-hosted store** ([src/store/host.ts](src/store/host.ts) →
   [src/store/collectorStore.ts](src/store/collectorStore.ts)) answers those requests by running the
   **same dialect-agnostic query builders** as the real collector (imported from the browser-safe
   `@uptimizr/db/query` subpath) against an in-memory DuckDB-Wasm database
   ([src/store/db.ts](src/store/db.ts)).

The project context document (`GET /api/v1/context`), which gives the dashboard's assistant the
real scene, mesh and event names, is assembled in
[src/store/projectContext.ts](src/store/projectContext.ts). It mirrors the collector's
`routes/context.ts`, and its test checks the result against the collector's response schema.

The only other demo-specific logic is the Wasm execution layer, the Arrow→rows adapter
([src/store/arrow.ts](src/store/arrow.ts)), and a single-tenant fold that normalizes every collected
event to the fixed demo project so the dashboard sees it. The SQL, schema, and event mapping stay
single-sourced in `@uptimizr/db` (preserving the storage seam — ADR 0020).

## Run locally

```bash
# As part of the public-web dev stack (web + docs + demo):
pnpm dev:web                     # demo on http://localhost:4320

# Or just the demo:
pnpm --filter @uptimizr/demo dev

# Skip the (heavy) embed rebuild and reuse already-staged builds:
SKIP_EMBEDS=1 pnpm --filter @uptimizr/demo dev
```

## Scripts

| Script           | What it does                                                            |
| ---------------- | ----------------------------------------------------------------------- |
| `dev`            | Vite dev server (port 4320); `predev` stages the embeds first           |
| `build`          | `prebuild` stages embeds, then Vite production build → `dist/`          |
| `prepare-embeds` | Builds the playground + dashboard with collector URL `/` into `public/` |
| `typecheck`      | `tsc --noEmit`                                                          |
| `lint`           | ESLint                                                                  |
| `test`           | Vitest unit tests                                                       |
| `test:e2e`       | Playwright smoke tests of the built demo (`pnpm build` first)           |
| `clean`          | Remove `dist/` and the staged embeds                                    |

`SKIP_EMBEDS=1` makes `predev`/`prebuild` reuse already-staged embeds (or placeholders) instead of
rebuilding them — much faster for iterating on the shell or store.

## Privacy & disposal

- **Memory-only** — DuckDB-Wasm runs `:memory:` (no OPFS); nothing is written to disk.
- **Bounded retention** — ingestion trims to a rolling window so memory stays flat.
- **Closing the tab frees everything.** The only thing that persists is the versioned asset cache
  (app + WASM bundles) — it holds **no visitor data** and is cleared like any site cache.
- No accounts, no API keys, no PII. Consistent with [ADR 0003](../../../docs/adr/0003-privacy-model.md).

## The guide

The split view opens with a short guide ([src/guide.ts](src/guide.ts),
[src/components/DemoGuide.tsx](src/components/DemoGuide.tsx)) that explains what the visitor is
looking at: the instrumented scene, the dashboard, switching engines, live presence, the heatmaps,
the session view, the assistant and **Clear data**. Each step outlines the pane it describes. It is
non-modal, so both panes stay usable while it is open.

- The **Guide** button in the top bar turns it on and off; closing the card (or **Done**) turns it
  off too. The choice and the current step are kept in this browser's `localStorage` (guarded, so
  a blocked store just falls back to "on, step 1").
- While it is open, the shell reads the dashboard iframe's pathname once a second; when the visitor
  opens a session it jumps forward to the step that explains the session view.
- Edit the steps in `GUIDE_STEPS`; nothing else needs to change.

## Usage analytics (Vercel)

To understand how visitors use the demo, the **shell only** is instrumented with
[Vercel Web Analytics](https://vercel.com/docs/analytics) (`<Analytics />` in
[src/main.tsx](src/main.tsx)) plus a few custom events ([src/analytics.ts](src/analytics.ts)):

| Event                  | When                                      |
| ---------------------- | ----------------------------------------- |
| `demo_prepare_started` | Visitor clicks **Prepare demo**           |
| `demo_prepare_ready`   | In-browser store finished bootstrapping   |
| `demo_prepare_error`   | Bootstrap failed (truncated message)      |
| `demo_reset`           | Visitor clears the collected data         |
| `demo_scene_changed`   | Embedded playground switches scene/engine |
| `demo_guide_toggled`   | Visitor turns the guide on or off         |

This runs in the **top frame only** — the embedded playground and dashboard iframes are
**unchanged**, so no Uptimizr/Babylon internals are sent to Vercel. Web Analytics is cookieless and
collects no PII, and `track()` is a no-op outside a Vercel deployment (local dev and tests are
unaffected). Custom events only report on a Vercel Pro/Team plan.

## Known v1 limitations

- **Live presence is in-worker** — the Service Worker serves the live SSE routes itself from the
  batches that pass through it (see the live bus in [public/sw.js](public/sw.js)). Its roster lives
  in the worker, so it resets if the browser stops an idle worker.
- **Minimal replay / scene-representation** endpoints (documented no-ops).
- Dashboard sections that need manual 3D interaction (mesh/pointer/first-person/resources) stay empty
  until the visitor interacts.

## SEO & social sharing

The shell ([`index.html`](./index.html)) ships the full discoverability surface so links preview
well and the page is indexable:

- **Canonical** `https://demo.uptimizr.com/`, `robots` `index, follow`, `theme-color`.
- **Open Graph + Twitter Card** meta with a dedicated **1200×630 `og.png`** so pasted links render
  a rich card on Slack, Discord, X, LinkedIn, iMessage, etc.
- **JSON-LD** `WebApplication` structured data (free, web-based developer tool, part of Uptimizr).
- **Apple/PWA icons** (`apple-touch-icon.png`, `icon-192.png`, `icon-512.png`) + `site.webmanifest`.
- **`robots.txt`** (the `/playground/` and `/dashboard/` iframe embeds are disallowed so they don't
  compete with the canonical page) and a one-URL **`sitemap.xml`**. Bump its `<lastmod>` when
  the demo's content changes, not for dependency or release bumps.
- A **`<noscript>`** fallback and visible links pointing to **[www.uptimizr.com](https://www.uptimizr.com)**
  as the project's home for docs and downloads.

The share image and icons are generated from the brand assets — re-run after a brand change:

```bash
node docs/design/gen-og-demo.mjs   # → oss/apps/demo/public/{og.png,apple-touch-icon.png,icon-*.png}
```

## Deployment

`demo.uptimizr.com` is its **own Vercel project** pointed at this repo (Vercel's `vercel.json` is
per-project, not multi-project — you don't put two output dirs in one file). Configure it to build
with `pnpm --filter @uptimizr/demo build` and serve `oss/apps/demo/dist`.
