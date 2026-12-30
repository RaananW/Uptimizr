# @uptimizr/dashboard

## 1.5.3

### Patch Changes

- 0e1ed6a: Refresh dependencies.

## 1.5.2

### Patch Changes

- @uptimizr/react@1.7.2

## 1.5.1

### Patch Changes

- @uptimizr/react@1.7.1
  - @uptimizr/replay@1.3.5

## 1.5.0

### Minor Changes

- d1c55ec: The dashboard loads only the panels you can see. A panel queries the collector when it is about to scroll into view and not while it is collapsed, and a live refetch touches only the panels on screen. Opening an overview sends 12 to 17 requests, depending on the window size, instead of about 70. A live one used to send 740 or more a minute, over the collector's default limit of 600. Live events from visitors in different scenes no longer bypass the 5 second refetch throttle.

  A panel that still shows data for the previous filters or session is dimmed and marked "Updating…" until the new data arrives. A new collector URL or API key in the dashboard's form takes effect when you press Load, for the whole page at once: panels, scene filter, live visitors and an open session. Load also works while the page is refetching on its own; until now the button was disabled then, and a click could get lost. The mesh UV heatmap and the flow panel show that they are loading after a filter change, instead of the previous filters' data.

  Every `CollectorApi` read method takes `{ signal }` as its last argument and cancels its request when the signal aborts, and the catalog panels pass `ctx.signal`, so queries superseded by a filter change stop. `usePanelData` takes `{ active }` as a fourth argument, for hosts that want to hold back panels that are out of view; without it nothing changes. Its result has a new `outdated` flag, `true` while the data belongs to other filters, another session, other settings or another collector than the context. `FlowSankey3DView` takes an optional `scope`, a string that names the filters its query is for, to tell a filter change from a live refresh. `useAsync` passes its loader an `AbortSignal`.

### Patch Changes

- 429ee14: An open live session refetches its panels at most every 5 seconds instead of every 2, and the dashboard asks for a scene that has no registered layout every 30 seconds instead of every 5. In the busiest part of the page at 1080p, a session that receives events all the time now takes about 230 requests a minute instead of 520, so two people behind one IP address stay under the collector's default limit of 600. A layout registered while the dashboard is open can take up to 30 seconds to show.

  The Part-popularity leaderboard no longer shows a sparkline or an arrow in an open session: they compared the halves of the chosen time range, so they only told when the visit took place. This also saves the trend requests there. In scenes with hundreds of active meshes, the arrow now also appears for ranges of about 8 to 21 days, which used one-week buckets that left nothing to compare. `MeshLeaderboardView` hides both when you leave out `trend`.

  A session opened right after changing a filter stays open. The delayed reload for that filter used to close it again.

  A live session now opens with its latest events in the panels. Events from just before you opened it, or from while it was opening, could be missing until the next event came in, or for about 30 seconds.

  The Variant leaderboard keeps the success event you chose, and its rates, while live data refreshes. Changing a filter still clears it, and so does a refresh that fails.

- ef694de: Fix the Part-popularity leaderboard panel, which always failed with "Too big: expected number to be <=1000". The panel now reads the trend in pages of 1000 rows, so it works with any collector version and no longer loses the newest buckets in scenes with many meshes. With hundreds of active meshes it uses wider time buckets, and a trend that is still too long to read in full, for example with 1,000 meshes active at once, shows as a dash. `GET /api/v1/meshes/trend` now accepts a `limit` up to 2000, the cap its metric already declared, so an older dashboard loads the panel again once the collector is updated. Scenes with many meshes also need the updated dashboard: an older one still reads only the first 2000 rows, which can show a wrong trend. The panel also reads up to 1000 mesh and input-source pairs instead of 400, and says so when that isn't all of them, because totals and ranks may then be off. The rising or falling arrow now compares equal halves of the time range and leaves out buckets that the range cuts off, so steady activity no longer shows as rising. If you render `MeshLeaderboardView` yourself, pass the new `trendWindow` prop to get this.
- Updated dependencies [ea290f6]
- Updated dependencies [429ee14]
- Updated dependencies [ef694de]
- Updated dependencies [d1c55ec]
  - @uptimizr/react@1.7.0
  - @uptimizr/replay@1.3.4

## 1.4.5

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/heatmap@1.1.2
  - @uptimizr/react@1.6.5
  - @uptimizr/replay@1.3.3

## 1.4.4

### Patch Changes

- @uptimizr/replay@1.3.2
  - @uptimizr/react@1.6.4

## 1.4.3

### Patch Changes

- 74669a1: Refresh dependencies. The dashboard now builds on Next.js 16.5 and Babylon Lite 1.44.
- Updated dependencies [97c1971]
  - @uptimizr/replay@1.3.1
  - @uptimizr/heatmap@1.1.1
  - @uptimizr/react@1.6.3

## 1.4.2

### Patch Changes

- ce5a491: Fix the skydome mode of the view-direction dome: its heat was mirrored along the X axis. It now sits in the same direction as the markers.
- Updated dependencies [ce5a491]
- Updated dependencies [f088179]
- Updated dependencies [814af19]
- Updated dependencies [7fbb50f]
- Updated dependencies [a00f8ce]
- Updated dependencies [e1cd371]
- Updated dependencies [a00f8ce]
  - @uptimizr/react@1.6.2
  - @uptimizr/replay@1.3.0
  - @uptimizr/heatmap@1.1.0

## 1.4.1

### Patch Changes

- 55ed00b: The session replay panel follows a live session with `ReplayPlayer` and the live source of `@uptimizr/replay` instead of its own copies, which fixes several gaps:

  - Events are no longer lost when more than 200 arrive before the live connection opens or while it is down, or when SDK batches arrive out of order.
  - "Resume live" returns to the newest event. It used to return to where you had left it.
  - The scrubber and the event timeline keep the same scale while you review a live session, and the timeline shows every event of a batch at once.
  - The playhead no longer runs ahead after the dashboard was in a background tab.

  `CollectorApi.liveSession` and `useSessionTail` work as before, with three additions. When a reconnection would leave a gap, they deliver the whole session after `onReset`. They close the connection and report `idle` when the session has ended. Events that don't match the schema are skipped.

- Updated dependencies [55ed00b]
- Updated dependencies [1a3976f]
- Updated dependencies [1a3976f]
- Updated dependencies [04b1ca0]
- Updated dependencies [db10263]
- Updated dependencies [87139a7]
- Updated dependencies [55ed00b]
- Updated dependencies [0af5a86]
- Updated dependencies [04b1ca0]
  - @uptimizr/react@1.6.1
  - @uptimizr/heatmap@1.0.4
  - @uptimizr/replay@1.2.0

## 1.4.0

### Minor Changes

- b82424a: The view-direction dome now renders on Babylon Lite over WebGPU, with the lazy Babylon core fallback (ADR 0056). Its reference sphere draws as latitude and longitude lines. The dome's Skydome mode now shows its heat colors on the core fallback too: it had rendered as a white blob, and upside down.
- 2f583b1: The flow Sankey now renders on Babylon Lite over WebGPU, with the lazy Babylon core fallback (ADR 0056). On the core fallback, switching a 3D panel's structure (the world heatmap's Spheres/Cubes, the flow's Two-stage view, a new cell size) no longer leaves a blank panel: every rebuild now gets a fresh canvas instead of the one whose WebGL context the previous engine released.
- ebff6fc: The click rays and gaze-vs-click divergence panels now render on Babylon Lite over WebGPU, with the same lazy Babylon core fallback as the world heatmap panels (ADR 0056). On Lite, hovering a divergence marker names its layer. The Lite panels on a page now share one WebGPU engine and device, each drawing to its own canvas, instead of one device per panel, which saves GPU memory and shares pipelines and buffers between panels.
- a58491b: Session replay now renders on Babylon Lite over WebGPU, with the lazy Babylon core fallback (ADR 0056), so every dashboard 3D panel is on Lite. Playback, live follow, the follow camera, labels and loading a `.glb` model behave the same on both engines; a paused replay on Lite stops drawing frames until something changes. `@uptimizr/replay/babylon-lite` gains `loadSceneBackdrop(scene, source, options?)`, the Lite counterpart of the Babylon backdrop loader: it loads a `.glb`/`.gltf` (URL, `File` or bytes) into a Lite scene without taking over its camera or clear color, and `dispose()` removes it.
- faea4f9: The world heatmap panels (pointer, gaze, performance, error and guardian boundary) now render on Babylon Lite over WebGPU, with a render chunk about 13 times smaller than before. Browsers without a WebGPU adapter fall back to Babylon core over WebGL. The fallback loads only when it's needed, so neither engine is in the initial bundle. `@babylonjs/lite` is a new optional peer of `@uptimizr/react`: install it alongside `@babylonjs/core` and `@babylonjs/loaders` (ADR 0056).

### Patch Changes

- Updated dependencies [b82424a]
- Updated dependencies [2f583b1]
- Updated dependencies [ebff6fc]
- Updated dependencies [a58491b]
- Updated dependencies [faea4f9]
- Updated dependencies [638f606]
  - @uptimizr/react@1.6.0
  - @uptimizr/replay@1.1.0

## 1.3.4

### Patch Changes

- 9446e7a: Refresh dependencies, which also clears a critical `cross-spawn` advisory (GHSA-ghv9-86vm-4v8m) pulled in through `@modelcontextprotocol/sdk`. The collector now uses `@fastify/static` 11, so in all-in-one mode (`dashboardDir`) it no longer serves files whose names start with a dot; the dashboard build contains none.
- @uptimizr/replay@1.0.11
  - @uptimizr/react@1.5.2

## 1.3.3

### Patch Changes

- Updated dependencies [aedcae7]
  - @uptimizr/replay@1.0.10
  - @uptimizr/react@1.5.1

## 1.3.2

### Patch Changes

- Updated dependencies [5ca7b98]
- Updated dependencies [7c3f420]
- Updated dependencies [f465bbd]
  - @uptimizr/react@1.5.0
  - @uptimizr/replay@1.0.9

## 1.3.1

### Patch Changes

- 58640a8: Keep every click in first-person and live sessions. `createClickGuard()` never treats a click as a drag under Pointer Lock, since a crosshair click is aimed, not dragged, and turning with the button held is looking around; the three.js, PlayCanvas, Babylon Lite and web-export connectors inherit it. The session replay's live follow dropped any event that shared a millisecond with the one before it, and a click's press, release, click and pick usually share one, so most live clicks never drew a ray. It now dedupes the live stream by event identity, and clicks that arrive in the same batch pulse one after another with their real spacing instead of all at once.
- Updated dependencies [58640a8]
  - @uptimizr/react@1.4.1
  - @uptimizr/replay@1.0.8

## 1.3.0

### Minor Changes

- 5ab5206: The assistant now connects your own model provider by API key only (ADR 0053). `<AssistantPanel>` shows one form (an OpenAI-compatible or Anthropic endpoint, an API key and a model) and no longer offers the local WebLLM backend, its model picker, download consent, progress bar, storage-quota error or cache controls; the small in-browser models could not drive the tool catalog reliably. A local choice saved by an earlier release is not restored, so the panel asks for a provider instead of starting a download. The local APIs keep working for existing callers and are marked `@deprecated` until the next major release: `@uptimizr/agent-core/providers/webllm` (`createWebLlmProvider`, `CURATED_MODELS`, `clearCachedModels`, …), `BackendKind` `"local"`, `WebLlmBackendConfig`, `isWebGpuAvailable`, `defaultBackendKind`, and `useAssistant`'s `confirmDownload`, `cachePolicy`, `onCacheEvicted`, `initProgress`, `webGpuAvailable`, `models` and `clearCachedModels`.

### Patch Changes

- 47b3a31: Make click rays visible in first-person and live replays. The session replay now draws interaction rays, hit markers and the hit glow on top of the camera's view cone and scales the hit markers to the scene, so a pointer-lock click, which fires straight down the view direction, is no longer hidden inside the cone. While following a live session, a click's ray plays from when it arrives: events reach the dashboard in batches, and a batched click used to arrive after its fade window had already passed and was never drawn.
- cd217b8: Keep an open live session's panels current, and cheaper to refresh. The session view reused the overview's time window, whose `until` froze when the session opened, so its once-a-second refetches re-read the same past window and nothing changed until you left and came back. The session surface now moves its window forward on each refresh, refreshes only when new events for that session arrive (at most every 2 s, instead of refetching every panel every second), and also refreshes the session data inspector. `usePanelData` coalesces a refresh that lands while a load is in flight instead of aborting it, and every 3D panel releases its WebGL context on unmount (`loseContextOnDispose`), so switching between the overview and a session no longer exhausts the browser's context limit and kills a live canvas.
- Updated dependencies [5ab5206]
- Updated dependencies [47b3a31]
- Updated dependencies [cd217b8]
  - @uptimizr/react@1.4.0
  - @uptimizr/replay@1.0.7

## 1.2.5

### Patch Changes

- @uptimizr/replay@1.0.6
  - @uptimizr/react@1.3.4

## 1.2.4

### Patch Changes

- 547dbab: Refresh runtime dependencies: `@fastify/cors` 11.4.2 (collector-server), Next.js 16.4.6, Babylon.js 9.36.0 and `@mlc-ai/web-llm` 0.2.88 (dashboard).

## 1.2.3

### Patch Changes

- 007cc82: Refresh runtime dependencies: Fastify 5.12.8, `@fastify/cors` 11.4.1, `@fastify/rate-limit` 11.2.2 and `@fastify/static` 10.1.10 (collector-server), Next.js 16.4.5 and Babylon.js 9.34.0 (dashboard), `@duckdb/node-api` 1.5.6-r.2 (db), `@clickhouse/client` 1.25.0 (db-clickhouse) and `mssql` 12.7.14 (db-mssql).
- ebc3fd6: Correct the packaged documentation against the code, including that `ENABLE_RAW_SESSION_RETENTION` gates access to raw per-session streams, not their storage.
- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.
- Updated dependencies [ebc3fd6]
- Updated dependencies [0a45b4c]
  - @uptimizr/replay@1.0.5
  - @uptimizr/heatmap@1.0.3
  - @uptimizr/react@1.3.3

## 1.2.2

### Patch Changes

- 4a1d9c3: Refresh runtime dependencies: `@fastify/static` 10.1.8 and `@modelcontextprotocol/sdk` 1.32.2 (collector-server, mcp), `mssql` 12.7.13 (db-mssql), and Next.js 16.4.3, React 19.3.1, Babylon.js 9.33.1 and WebLLM 0.2.87 (dashboard). The Babylon Lite heatmap driver now shows and hides its voxel mesh with `setMeshVisible()` instead of writing `mesh.visible`, which Babylon Lite 1.37 made read-only. `setMeshVisible()` also invalidates Lite's cached render bundles, which a plain field write never did. It has been exported since Lite 1.0.1, so the `^1.0.1` peer range is unchanged.
- Updated dependencies [4a1d9c3]
  - @uptimizr/heatmap@1.0.2
  - @uptimizr/react@1.3.2

## 1.2.1

### Patch Changes

- 1c645d6: Refresh runtime dependencies across the workspace: Zod 4.6.7 (every package that validates at a boundary), Fastify 5.12.7 with `@fastify/cors` 11.3.1, `@fastify/helmet` 13.2.0, `@fastify/rate-limit` 11.2.1 and `@fastify/static` 10.1.6 (collector-server), `@modelcontextprotocol/sdk` 1.32.1 (collector-server, mcp), `@duckdb/node-api` 1.5.6-r.1 (db), `pg` 8.23.1 (db-postgres), `mssql` 12.7.6 (db-mssql), `@clickhouse/client` 1.24.1 (db-clickhouse), and Next.js 16.4.0, React 19.3.0, Babylon.js 9.30.0 and WebLLM 0.2.86 (dashboard). No API or behaviour changes.
- Updated dependencies [1c645d6]
  - @uptimizr/replay@1.0.4
  - @uptimizr/react@1.3.1

## 1.2.0

### Minor Changes

- f5fc7b6: Declarative panel specs and "Pin as panel" (ADR 0051 §7)

  An agent's answer used to disappear when the chat closed. A **panel spec** keeps
  it: a title, the query that produced it, how to draw the result, and the one-line
  reading that made it worth keeping. The dashboard loads a project's specs on
  mount and renders them alongside its built-in panels.

  **A panel is data, never code.** ADR 0041 can load a remote panel _module_ at
  runtime, and is explicit about the cost: such a module runs with the dashboard's
  full privileges, which is why it is off by default and guarded by an origin
  allowlist. A panel written by a language model would be exactly that. So a spec
  is a closed document — a metric id, a chart name, some column names — and
  `specPanel()` draws it with the panel components `@uptimizr/react` already
  ships. There is nothing to import and nothing to evaluate; ADR 0041's trust
  decision is not widened.

  - **`@uptimizr/schema`** — `panelSpecV1Schema` and friends. The spec's `query`
    is a `queryV1` document whose `range` may additionally be the literal
    `"inherit"`, meaning "whatever the dashboard's filter bar currently says". It
    is built by overriding one key of `queryV1Schema` rather than restating the
    grammar, so a filter added to the DSL reaches panel specs in the same commit.
  - **`@uptimizr/metrics`** — `validatePanelSpec()` answers the question that
    decides whether a panel will draw anything: does this chart suit the metric's
    grain, and do these encoding columns exist in its result. A `line` over a
    ranking is not a crash — it renders _something_, which somebody reads as a
    trend a week later — so it is refused at pin time with the validator's issue
    codes, naming the charts that would have worked. The compatibility table is
    `PANEL_CHART_RULES`, published in the docs and pinned by a test. Plus a pure
    `suggestChart()`, which never proposes a spec the collector would refuse.
  - **`@uptimizr/db`** and the three optional engines — a `panel_specs` table on
    all four stores. Listed **oldest first**, because these are positions in a
    grid rather than a feed, and a spec can be updated in place, keeping its id
    and its original authorship. Bounded at 50 per project: every spec is a query
    the dashboard runs on every load.
  - **`@uptimizr/collector-server`** — `GET`/`POST /api/v1/panels` and
    `PUT`/`DELETE /api/v1/panels/:id`. Writes need `annotate`, reads need `query`,
    every write is audited, and a rejected spec answers `400 { error, issues }` —
    the same body a rejected query gets. OpenAPI under a new `panels` tag.
  - **`@uptimizr/react`** — `specPanel(spec)` returns an ordinary ADR 0036
    `PanelDefinition` (id `spec:<id>`, the note as its subtitle) whose `load`
    resolves `"inherit"` from the host's active window on every render.
    `loadSpecPanels(api)` mirrors ADR 0041's loader: a spec that cannot be drawn
    is reported and skipped, so one bad row never empties a dashboard. The
    `CollectorApi` gains `query()`, `panels()`, `pinPanel()`, `updatePanel()` and
    `unpinPanel()`.
  - **The dashboard** marks each spec panel "Pinned by agents" and offers an unpin
    control to a key that holds `annotate`. ADR 0039's per-panel hide and settings
    work on a spec panel by id, unchanged.
  - **The assistant and MCP** — a "Pin as panel" action on any answer that came
    from a `query` tool call, and the `pin_panel`, `list_panels` and `unpin_panel`
    tools, gated on `annotate` like the rest of the metadata catalog.

  Migrations are forward-only and idempotent: DuckDB `0048`–`0049`, Postgres
  `0020`, SQL Server `0022`–`0023`, ClickHouse `0017`.

- 395aa36: Add the **metadata write path** — annotations, a project glossary and saved analyses — so people
  and agents can leave something behind instead of re-deriving it every session. Events stay
  read-only; these are the only rows a request can write besides ingestion, and every write needs a
  key holding the `annotate` capability and is recorded in the agent audit log (ADR 0051 §5/§9).

  - `@uptimizr/schema`: `annotationSchema` (`targetKind: project|scene|mesh|region|metric|window`,
    optional `targetId`, `since`/`until`, bounded `text`), `glossaryEntrySchema`,
    `savedAnalysisSchema` and `metadataAuthorKindSchema` — config/metadata shapes, deliberately
    outside the event union — plus the per-field and per-project bounds in `LIMITS`.
  - `@uptimizr/db` and the optional Postgres / SQL Server / ClickHouse stores: `annotations`,
    `glossary` and `saved_analyses` tables (forward-only, idempotent migrations) with
    `createAnnotation` / `listAnnotations` / `deleteAnnotation`, `putGlossaryEntry` / `listGlossary` /
    `deleteGlossaryEntry` and `createSavedAnalysis` / `listSavedAnalyses` / `deleteSavedAnalysis`.
    Each store enforces the per-project caps (500 annotations, 200 glossary terms, 200 analyses) at
    write time and throws `MetadataLimitError` when a project is full.
  - `@uptimizr/collector-server`: `GET`/`POST`/`DELETE /api/v1/annotations[/:id]`,
    `GET /api/v1/glossary` with `PUT`/`DELETE /api/v1/glossary/:term`, and
    `GET`/`POST`/`DELETE /api/v1/analyses[/:id]`. Writes require `annotate`, reads `query`; payloads
    are Zod-bounded at the edge and a full project answers `409`. Stored rows record whether a person
    or an agent wrote them, decided from the calling client rather than the payload. The served
    OpenAPI document describes the whole group.
  - `@uptimizr/agent-core` and `@uptimizr/mcp`: a new `writeTools` catalog (`annotate`, `define_term`,
    `save_analysis`, plus `list_annotations`, `list_glossary`, `list_analyses`), kept a **separate
    export** from the read-only `readTools` so an integration's read-only stance stays inspectable.
    The MCP server calls `GET /api/v1/whoami` at start-up and registers them only when the key holds
    `annotate`; the collector client gains `post`/`put`/`delete` used by these tools alone.
  - `@uptimizr/react`: `CollectorApi.whoami` / `.annotations` / `.createAnnotation` / `.glossary` /
    `.defineTerm` / `.analyses` / `.saveAnalysis`, the assistant actions "Annotate this" and "Save
    this analysis" (shown only for an `annotate` key), `annotationTargetFor(filters)`, and annotation
    markers on the event-volume time axis.
  - `@uptimizr/dashboard`: the assistant drawer passes the active filters through, so an
    "Annotate this" note is pinned to the scene or window the user is looking at.

- 395aa36: Conditional subscriptions, an SSE stream and signed webhooks (ADR 0051 §6). A subscription names a
  registry metric, a window and a predicate — `threshold`, `anomaly`, `movers`, `new_value` or
  `presence` — and the collector evaluates it in-process on a bounded scheduler, records each firing
  in a per-subscription log and delivers it over SSE and/or an HMAC-signed webhook. Webhook egress is
  disabled until `COLLECTOR_WEBHOOK_ALLOWED_HOSTS` names the hosts the collector may reach, and a
  webhook secret is write-only. Adds `/api/v1/subscriptions*`, a read-only dashboard panel, a
  `list_subscriptions` agent tool and `uptimizr subscriptions list|add|remove|test`.

### Patch Changes

- 375cb7c: Refresh runtime dependencies across the workspace: Zod 4.6.5 (every package that validates at a boundary), Fastify 5.12.5 and `@fastify/static` 10.1.4 (collector-server), `@duckdb/node-api` 1.5.5-r.5 (db), `mssql` 12.7.2 (db-mssql), and Next.js 16.3.5, Babylon.js 9.27.1 and WebLLM 0.2.85 (dashboard). No API or behaviour changes; `pnpm audit` stays clean.
- Updated dependencies [f5fc7b6]
- Updated dependencies [375cb7c]
- Updated dependencies [395aa36]
- Updated dependencies [0c7507d]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [e1213c8]
- Updated dependencies [07d4f60]
- Updated dependencies [4f16fd5]
- Updated dependencies [785761d]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
  - @uptimizr/react@1.3.0
  - @uptimizr/replay@1.0.3

## 1.1.3

### Patch Changes

- 1123bfe: Ship AGENTS.md and llms.txt in the tarball (ADR 0017)
- Updated dependencies [1123bfe]
  - @uptimizr/react@1.2.1

## 1.1.2

### Patch Changes

- Updated dependencies [a6d87b1]
- Updated dependencies [ee1b7c7]
- Updated dependencies [afe3002]
  - @uptimizr/react@1.2.0
  - @uptimizr/replay@1.0.2

## 1.1.1

### Patch Changes

- 3c3ee66: Make the package scripts cross-platform so a fresh Windows checkout can build. `clean` now uses `rimraf` instead of `rm -rf`, and the dashboard's `build`/`build:static`/`prepack`/`start` no longer rely on a POSIX `VAR=value` prefix. No runtime or published-output change.
- Updated dependencies [3c3ee66]
  - @uptimizr/heatmap@1.0.1
  - @uptimizr/react@1.1.1
  - @uptimizr/replay@1.0.1

## 1.1.0

### Minor Changes

- 9330655: Every remaining hand-mounted dashboard panel now lives in the `@uptimizr/react` catalog, completing the ADR 0036 / ADR 0047 migration: event volume over time (with the time-window brush), scene health, engine diagnostics, rendering technology, scene traversal, rendering-performance summary, the six dedicated performance panels (frame time, jank, FPS by device, FPS by scene, stability, resource footprint), input sources, the 2D view-direction heatmap, the 3D gaze heatmap and click rays (code-split like the other Babylon panels), and the sessions table. Each is exported individually, is hideable and, where it has knobs, configurable from the ⚙ menu; the 3D gaze/click-ray panels gain a voxel-size setting. The duplicated FPS-distribution card is gone (the catalog's performance-distribution panel already showed it).

  `PanelDefinition` gains an optional `defaultCollapsed`, and `PanelActions` an optional `clearTimeRange` (undo a brush and restore the previous preset). Both are additive; the panel contract major is unchanged. The dashboard page is now a pure shell — connection form, filters, scene selector, session inspector, replay and live-presence mounts, live wiring — and its per-page aggregate fetch is gone.

- 9330655: Walked path panel: color-code the session trajectory by camera height (world Y) using the shared Ember heat ramp, with a legend showing the lowest and highest points on the route. Ramps, stairs, lifts, and multi-floor routes now read in the top-down plan view instead of looking like adjacent points on one floor (#92). Paths whose height varies by less than 0.25 m stay a single color and say so, and a per-viewer **Color by height** setting turns the encoding off.

  The panel now lives in the portable catalog as `walkedPathPanel` (`WalkedPathView` and the height helpers are exported too) instead of being hand-mounted by the dashboard. To support that, `PanelContext` gains an optional `session` field carrying the inspected session's metadata on the session surface, and `SessionMeta.scene.cameraType` is typed. Both changes are additive; the panel contract major is unchanged.

### Patch Changes

- a2c75cd: Refresh runtime dependencies: Fastify 5.12.3 (collector-server) and Next.js 16.3.4 (dashboard). The workspace lockfile now resolves `qs` 6.16.0, clearing GHSA-x5fp-wj9c-mxmx and GHSA-4mjr-xmp4-gh2g.
- Updated dependencies [9330655]
- Updated dependencies [9330655]
- Updated dependencies [9330655]
  - @uptimizr/react@1.1.0

## 1.0.0

### Major Changes

- 9dd78e8: Uptimizr 1.0.0 — first stable release. Every package moves to 1.0.0 together; from here on the public API, the versioned event schema, and the collector's HTTP API follow semantic versioning (a breaking change is a major). Highlights since the public beta: six stable live-JS connectors (Babylon.js, Babylon Lite, three.js, react-three-fiber, PlayCanvas, A-Frame/WebXR) with per-engine capture parity and end-to-end coverage; WebXR in-scene hit resolution; three optional multi-writer stores (ClickHouse, PostgreSQL, SQL Server) behind the same `CollectorStore` contract with cross-engine parity tests; the in-browser analytics assistant with a local (WebLLM) or hosted model, tool-calling over the read-only analytics catalog, and streamed replies; and the MCP server for desktop AI clients. No wire-format or API changes are bundled with this bump — it marks the point where they become breaking.

### Patch Changes

- Updated dependencies [8194192]
- Updated dependencies [4bf345a]
- Updated dependencies [9dd78e8]
- Updated dependencies [6b6a2fe]
  - @uptimizr/react@1.0.0
  - @uptimizr/replay@1.0.0
  - @uptimizr/heatmap@1.0.0

## 0.4.8

### Patch Changes

- 0af8209: Update runtime dependencies: Fastify 5.12.1 and @fastify/helmet 13.1.1 (collector-server), Next.js 16.3.3 and Babylon.js 9.23.0 (dashboard), and Zod 4.5.4 (schema, agent-core, mcp, replay, collector-server). Dev-only dependency bumps across the remaining packages are not released.
- Updated dependencies [0af8209]
  - @uptimizr/replay@0.2.6
  - @uptimizr/react@0.13.1

## 0.4.7

### Patch Changes

- db76d60: Update runtime dependencies: Fastify 5.12 / @fastify/static 10.1.3 (collector-server), Next.js 16.3.1, Babylon.js 9.21.2 and WebLLM 0.2.84 (dashboard), and DuckDB node-api 1.5.5-r.4 (db). Dev-only dependency bumps across the remaining packages are not released.

## 0.4.6

### Patch Changes

- fa842eb: Update runtime dependencies to their latest releases: Fastify and its rate-limit
  plugin (collector-server), Babylon.js core and loaders (dashboard), and the DuckDB
  Node API (db). Development-only tooling across the workspace was refreshed to latest
  as well; TypeScript is intentionally held back pending the 7.x migration.
- Updated dependencies [0e8b8a8]
- Updated dependencies [6d883d0]
- Updated dependencies [8041ca2]
  - @uptimizr/react@0.13.0
  - @uptimizr/replay@0.2.5

## 0.4.5

### Patch Changes

- Updated dependencies [d5b1f23]
  - @uptimizr/react@0.12.1

## 0.4.4

### Patch Changes

- Updated dependencies [dd34af8]
  - @uptimizr/react@0.12.0

## 0.4.3

### Patch Changes

- Updated dependencies [59b12c5]
- Updated dependencies [8ec1cdb]
  - @uptimizr/react@0.11.3

## 0.4.2

### Patch Changes

- Updated dependencies [a6eb8c7]
  - @uptimizr/react@0.11.2

## 0.4.1

### Patch Changes

- @uptimizr/react@0.11.1

## 0.4.0

### Minor Changes

- 14c9bcf: feat(dashboard): embed the in-browser analytics assistant (ADR 0050, closes #193)

  The dashboard now ships an "Analytics assistant" drawer that mounts the portable
  `<AssistantPanel>` from `@uptimizr/react/assistant`, wired to the active project's
  real collector connection (same read-only query API + key the panels use). Ask
  natural-language questions of your analytics and get grounded, tool-backed
  answers.

  The panel and the WebLLM runtime (`@mlc-ai/web-llm`) are **fully code-split**:
  they load on demand only when a visitor opens the assistant, so the main bundle
  is unchanged for everyone else (guarded by an entry-purity test). Model weights
  download on first use behind a consent gate — never eagerly, never precached.

  Because the backend-less demo embeds this dashboard build, the same assistant
  now works there against the in-browser service-worker / DuckDB-Wasm query layer —
  no server and no API key, with a local WebLLM model.

### Patch Changes

- 59fd29b: docs: refresh package and app READMEs to match current source

  Reconcile every package/app README with the actual code — corrected package/connector
  lists, public APIs and options, CLI flags, env vars, ports, the event catalog, and
  cross-links. Also drop "Google Analytics" references in favor of neutral "web analytics"
  wording. Documentation-only; no runtime behavior changes.

- Updated dependencies [90e1bea]
- Updated dependencies [306f5ab]
- Updated dependencies [59fd29b]
  - @uptimizr/react@0.11.0
  - @uptimizr/heatmap@0.1.3
  - @uptimizr/replay@0.2.4

## 0.3.6

### Patch Changes

- Updated dependencies [cb8d377]
  - @uptimizr/react@0.10.0

## 0.3.5

### Patch Changes

- Updated dependencies [02e5ac8]
  - @uptimizr/react@0.9.0

## 0.3.4

### Patch Changes

- c4863de: fix(react,dashboard): stop 3D panels re-rendering and resetting the camera on every data refresh

  The Babylon 3D analytics panels rebuilt their entire engine/scene on every
  data update, which flickered ("Rendering…") and snapped the user's orbit
  camera back to its default framing several times per second on the live
  demo/session views. Each view now initializes the scene **once** and repaints
  only the data-driven content in place — the camera is framed a single time at
  build and is never reset by a live refresh.

  - @uptimizr/react: split the single data-keyed effect in every 3D view
    (`WorldHeatmap3D`, `CameraDome3D`, `ClickRays3D`, `GazeClickDivergence3D`,
    `FlowSankey3D`) into a lifecycle effect (engine/scene/camera/lights, framed
    once) plus an in-place data-sync effect that repaints thin-instance buffers /
    content meshes without touching the camera. Latest data is read through refs;
    the faint proxy backdrop is rebuilt only when the scene geometry actually
    changes.
  - @uptimizr/react: fix `MeshUvHeatmap` (2D) flicker — keep the last rendered
    canvas on screen during a background refetch instead of swapping in a
    "Loading…" placeholder every refresh.
  - @uptimizr/dashboard: refresh live-session panels while a session drill-down is
    open so their data updates in real time instead of only after navigating away
    and back.

- Updated dependencies [c4863de]
  - @uptimizr/react@0.8.1

## 0.3.3

### Patch Changes

- Updated dependencies [4751b5d]
- Updated dependencies [e39cbc7]
- Updated dependencies [3c0a20b]
- Updated dependencies [db331a3]
- Updated dependencies [de0836d]
- Updated dependencies [3193a21]
- Updated dependencies [541c97a]
- Updated dependencies [31ae82b]
- Updated dependencies [53a4695]
- Updated dependencies [b0ac76e]
- Updated dependencies [ab4e3c5]
- Updated dependencies [872d4b2]
  - @uptimizr/react@0.8.0
  - @uptimizr/replay@0.2.3

## 0.3.2

### Patch Changes

- Updated dependencies [dc740f3]
  - @uptimizr/react@0.7.0

## 0.3.1

### Patch Changes

- Updated dependencies [a580f5e]
- Updated dependencies [c8887f7]
- Updated dependencies [d71b284]
  - @uptimizr/react@0.6.0
  - @uptimizr/replay@0.2.2
  - @uptimizr/heatmap@0.1.2

## 0.3.0

### Minor Changes

- ad8addf: feat(dashboard): runtime/remote panel loading (#61)

  The dashboard can now discover and load panels from a remote manifest at runtime — behind the same
  `PanelDefinition` contract — so self-hosters add panels without rebuilding. `@uptimizr/react` gains
  `PANEL_CONTRACT_VERSION` and a framework-agnostic loader (`fetchPanelManifest`, `loadRemotePanels`,
  `mergePanels`, plus manifest/definition guards) with contract-version gating, an optional origin
  allowlist, and per-entry error isolation. The dashboard reads `NEXT_PUBLIC_PANELS_MANIFEST_URL`
  (and optional `NEXT_PUBLIC_PANELS_ALLOWED_ORIGINS`), merges remote panels with the built-ins,
  surfaces load failures in a banner, and hardens `PanelHost` with a guarded `enabled()` and a
  per-panel render error boundary so a misbehaving panel never breaks the grid. Off by default;
  build-time registration is unchanged.

### Patch Changes

- Updated dependencies [fa6c472]
- Updated dependencies [ad8addf]
  - @uptimizr/react@0.5.0
  - @uptimizr/replay@0.2.1

## 0.2.0

### Minor Changes

- 69a80a9: feat(dashboard): viewer-configurable panels — hide/show with restore plus typed per-panel settings (#79)

  Panels can now be hidden and restored (always reversible, viewer-local) and expose typed settings
  (`number`/`boolean`/`select`) via a generic `PanelDefinition`/`PanelContext` contract. Settings are
  resolved with declared defaults overlaid by saved overrides through a swappable `PanelStateStore`
  seam, and `usePanelData` refetches on settings change. Built-in data-resolution settings ship for
  the floor-plan, view-direction dome, world/voxel heatmap, pointer heatmap, click flow, and top-meshes
  panels.

- b5c7eac: feat(heatmaps): large-scene spatial resolution (ADR 0040)

  Make scenes that are much larger than their walkable area legible without forcing manual
  `setScene` segmentation. Four additive, non-breaking pillars:

  - **Bounds-driven `cellSize`** — `@uptimizr/db` gains `defaultCellSizeForBounds(bounds, targetCells)`;
    the collector's world/gaze heatmaps derive a sensible voxel size from the selected scene's
    registered world bounds (ADR 0014) — or a `region` box — when `cellSize` is omitted, so big
    scenes no longer collapse into a few coarse blocks. An explicit `cellSize` still wins.
  - **Robust normalization** — `@uptimizr/react` exports `percentileMax(counts, p=0.95)`; the
    dashboard's 3D world heatmap normalizes color/size to the 95th-percentile cell so a couple of
    hotspots no longer wash out the rest of the scene.
  - **Totals + cold-spots** — new `buildWorldHeatmapStats`/`buildGazeHeatmapStats` builders, store
    methods, and `GET /api/v1/heatmaps/{world,gaze}/stats` routes returning `{ cellSize, cells, hits }`
    (the true occupied-cell + hit counts behind the truncated top-N voxels); the world panel surfaces
    coverage in its legend.
  - **Region (AABB) drill-down** — a `region=minX,minY,minZ,maxX,maxY,maxZ` filter (and matching
    `RegionOptions`/`regionClause` in `@uptimizr/db`, `region` in the `@uptimizr/react` client) scopes
    world/gaze/position heatmaps to an axis-aligned box for semantic zoom.

  Existing heatmap response shapes are unchanged; the stats endpoints and `region`/auto-`cellSize`
  behavior are all additive.

- c2d73bf: feat(replay): load a `.glb` backdrop and re-drive a session over it (#80)

  Add a Babylon-only scene-backdrop loader so replay can bring its own scene when the host has none
  (e.g. a hosted drag-and-drop viewer). Exposed two ways: a standalone
  `loadSceneBackdrop(scene, source, options?)` from `@uptimizr/replay/babylon` (accepts a URL or a
  dropped `File`, returns a disposable `{ rootNodes, meshes, container, dispose() }` handle), and a
  `backdropUrl` option on the global `replayInScene`. The npm helper lazily imports Babylon's glTF
  `SceneLoader`, and the global path reuses the host page's loader, so neither the lean driver path
  nor the IIFE build bundles a second copy of the loader. Loaded actor/subtree nodes re-drive exactly
  like any other scene node (`node_transform`, ADR 0033).

  The dashboard's **Session replay** birdview gains a no-code **Load model (.glb)** control: load a
  glTF to replace the wireframe AABB proxy boxes with the real model and re-drive the session over it
  (replace/remove restores the boxes). The model is loaded in the browser only — nothing is uploaded.

### Patch Changes

- Updated dependencies [69a80a9]
- Updated dependencies [b5c7eac]
- Updated dependencies [c2d73bf]
  - @uptimizr/react@0.4.0
  - @uptimizr/replay@0.2.0

## 0.1.3

### Patch Changes

- 2fe65d2: fix(dashboard): keep panel bodies mounted during live refresh so panels no longer "jump"

  Registry-driven panels collapsed to a one-line "Loading…" placeholder on every background refetch
  (live `revision` bumps, filter changes) and then re-expanded once the data arrived, making the
  dashboard visibly jump. `PanelHost` now only shows the loading placeholder while a panel has no
  data to render yet — once data is present, refreshes keep the last-rendered body on screen and the
  chart redraws in place. Gating on data presence (instead of a "settled once" flag) also fixes a
  crash where a panel could render with null data after a transient load error cleared on the next
  refetch.

- d858ccf: feat(dashboard): register the floor-plan dwell heatmap as a built-in panel (ADR 0036). The top-down camera-position heatmap is now a reusable `PanelDefinition` in `builtinPanels`, so embedders of `@uptimizr/react` get it too. It stays hidden in the orbit/"viewer" camera mode and renders on both the overview and session surfaces.
- 605abf8: feat: add three more built-in dashboard panels via the ADR 0036 panel contract.

  - **Navigation-style mix** (`navigation-mix`, #69): a half-width breakdown of camera-gesture
    kinds (orbit / pan / dolly / zoom / roll / fly) with per-kind share and average gesture
    duration. Backed by a new `CollectorApi.cameraGestures()` client method on `@uptimizr/react`
    over the existing `/api/v1/camera-gestures` endpoint.
  - **Flow Sankey (3D)** (`flow-sankey-3d`, #68): the direction-bin → mesh (and standpoint → gaze
    → mesh) flow renderer is now a full-width, client-only `PanelDefinition`; the panel owns its
    walk/orbit/all camera-mode toggle, so the base query drops the global camera-mode filter.
  - **Gaze vs. click divergence** (`gaze-click-divergence-3d`, #70): a full-width, client-only
    overlay of world-space gaze voxels (cool) against click voxels (warm) at a shared cell size,
    with overlay / gaze / click / divergence view modes.

- adb2977: feat(dashboard): focus the 3D orbit camera on a double-clicked scene point, with a recenter button
  to reset focus back to the scene center (#91). The ArcRotateCamera panels previously always orbited
  a fixed center, which is awkward in large walkable scenes — now double-clicking re-centers the orbit
  pivot on the picked point and the recenter control restores the default target and framing. Applies
  to the world/gaze heatmaps, click rays, gaze-vs-click divergence, view-direction dome, and both Flow
  Sankey camera modes.
- 394d5c8: feat: add render-scale truth, mesh interaction-kind, and aggregate desire-line analytics
  (#71, #72, #73).

  - `@uptimizr/db`: new dialect-agnostic builders `buildRenderScaleTruth`, `buildMeshInteractionKinds`,
    and `buildAggregateTrajectories` (with golden parity coverage on DuckDB).
  - `@uptimizr/collector-server`: new read endpoints `GET /api/v1/perf/render-scale`,
    `GET /api/v1/meshes/kinds`, and `GET /api/v1/paths`, wired through every store.
  - `@uptimizr/react`: new client methods `renderScale()` (derives `downscaled_share`), `meshKinds()`,
    and `aggregatePaths()`.
  - `@uptimizr/dashboard`: new built-in panels — Render-scale truth, Mesh interaction kinds, and
    Desire lines (ADR 0037, overview-only, gated to walkable sessions).

- e5ce02c: feat: add part-popularity, input-modality, dead-zone, and performance-distribution panels
  (#74, #75, #76, #77).

  - `@uptimizr/db`: new dialect-agnostic builders `buildTopMeshesBySource`, `buildTopMeshesTrend`,
    and `buildTopInputActions` (with golden parity coverage on DuckDB). `buildTopMeshesBySource` and
    `buildTopMeshesTrend` are scoped to **active** interactions (`mesh_interaction` + `pointer_click`),
    so passive gaze does not inflate part popularity — a deliberate divergence from `buildTopMeshes`.
    `input_action.action` is now threaded into the engine-neutral `name` column so it is queryable.
  - `@uptimizr/collector-server`: new read endpoints `GET /api/v1/meshes/sources`,
    `GET /api/v1/meshes/trend`, and `GET /api/v1/input-actions/top`, wired through every store.
  - `@uptimizr/react`: new client methods `topMeshesBySource()`, `topMeshesTrend()`, and
    `topInputActions()`.
  - `@uptimizr/dashboard`: four new built-in panels — Part-popularity leaderboard (#74, ranked meshes
    with a trend sparkline + per-mesh input-source split), Input-modality split (#75, per-source share
    - most-used shortcuts), Dead-zone report (#76, client-side intersection of scene coverage with the
      registered proxy, with an empty-state when no proxy is registered), and Performance distribution
      (#77, p05/p50/p95 FPS bands + per-session median-FPS histogram reusing the existing reads).

- d858ccf: feat(dashboard): register the world-space (3D) click heatmap as a built-in panel (ADR 0036).
  Extracts a body-only `WorldHeatmap3DView` and wires a `world-heatmap-3d` `PanelDefinition`
  that resolves the scene-proxy backdrop (ADR 0014) alongside its voxels, dropping the legacy
  overview mount (the gaze heatmap keeps its existing mount).
- Updated dependencies [9e22ebd]
- Updated dependencies [605abf8]
- Updated dependencies [394d5c8]
- Updated dependencies [e5ce02c]
  - @uptimizr/react@0.3.0
  - @uptimizr/replay@0.1.2

## 0.1.2

### Patch Changes

- Updated dependencies [8f14077]
  - @uptimizr/react@0.2.0

## 0.1.1

### Patch Changes

- df5b66b: chore: point each package's npm `homepage` at its specific docs page (instead of the GitHub tree URL) and add an `author` field across the public manifests.
- Updated dependencies [df5b66b]
  - @uptimizr/replay@0.1.1
  - @uptimizr/heatmap@0.1.1
  - @uptimizr/react@0.1.1

## 0.1.0

### Minor Changes

- b2b7b44: Initial public release of Uptimizr — open-source, privacy-first analytics for 3D scenes.

  This first `0.1.0` ships the full open-source data collector: the `@uptimizr/schema` event
  contracts, the `@uptimizr/sdk-core` runtime, engine connectors (`@uptimizr/babylon`,
  `@uptimizr/babylon-lite`, `@uptimizr/three`, `@uptimizr/r3f`, `@uptimizr/aframe`,
  `@uptimizr/playcanvas`, `@uptimizr/react`), session `@uptimizr/replay`, the `@uptimizr/heatmap`
  renderer, the embedded-store `@uptimizr/db` layer, the `@uptimizr/mcp` server, and the
  `@uptimizr/collector-server` ingestion/query API plus the `@uptimizr/dashboard`.

### Patch Changes

- Updated dependencies [b2b7b44]
  - @uptimizr/react@0.1.0
  - @uptimizr/replay@0.1.0
  - @uptimizr/heatmap@0.1.0
