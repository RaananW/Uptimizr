# @uptimizr/sdk-core

## 1.6.0

### Minor Changes

- 4b8af9f: Keep capturing when the app's own code throws.

  - An exception during one of the connector's picks, from a custom `raycast`, `gaze.probe`, `xr.raycast` or `predicate`, from an object's own `raycast` method in three.js, or from `scene.pointerDownPredicate` in Babylon.js, lost the `pointer_click`, `pointer_move`, `pointer_down`, `pointer_up` or `camera_sample` it belonged to. With `capture.gaze` on it could also keep the connector from starting, so that it captured nothing at all. The event is now sent with its position and without a hit, and a hover whose length or outcome it makes uncertain is left out. The exception is logged as a warning, the first one after each start, and no longer reaches `window.onerror`. Babylon.js also calls `scene.pointerDownPredicate` and `scene.pointerUpPredicate` itself on a press and release; an exception there still reaches the page and costs the event.
  - An `actors` resolver that threw kept the connector from starting. In three.js one exception at `"frame"` cadence ended all sampling that runs per frame. It now costs only that actor that sample, and the first error of each actor is logged. This also fixes `@uptimizr/babylon-lite`.

  `@uptimizr/sdk-core` exports `createPickGuard` and `PICK_FAILED` for custom collectors.

### Patch Changes

- Updated dependencies [cd7d961]
  - @uptimizr/schema@1.4.0

## 1.5.0

### Minor Changes

- 1027d77: While the page is open, batches are sent with `fetch` instead of `navigator.sendBeacon` and settled by the collector's answer, so a batch that fails because the collector or its store is briefly unavailable is sent again instead of being lost. The page-exit flush still uses only `sendBeacon`. On the main thread and with `offload: "worker"`, a request without an answer is given up after 45 seconds, retries are spread by jitter, and a batch refused for a used-up `keepalive` quota goes out without `keepalive` at once. Every request carries `meta.batchId`, the same for each attempt of a batch, because a batch whose answer was lost is now sent, and stored, twice. Also with `offload: "worker"`, an event that comes back from the worker after a `setScene()` keeps the scene it was captured in.

  If a proxy stands in front of your collector, check two things before you update. Every answer to the `POST` now needs the CORS headers, errors included: the page can't read one without them, so the batch is sent again and again, and later events wait behind it. And a cross-origin `fetch` sends no cookies, unlike a beacon, so a proxy that checks one now refuses batches. With `debug: true`, the SDK logs a hint after three attempts in a row without a readable answer.

### Patch Changes

- ad093d8: Three small fixes to `stop()`. With `offload: "worker"`, the last connector events of a run keep its scene, url and page data when `start()` follows before they are back from the worker. `stop()` no longer waits for a main-thread request that a `flush()` made while the client was stopped. And a custom `transport` that refuses the last batch is no longer given it twice when a connector is attached.
- 81cd55b: Fix `offload: "worker"` losing a backlog of large events. The worker posted up to 1,000 events in one request, however large, so after an outage a batch could pass the collector's 1 MiB body limit and be dropped with a `413`. The worker now splits a batch over about 900 KB and posts the parts in order. When a part fails, only that part and what follows it are retried.
- 211b237: Fix `offload: "worker"` delivering nothing when the worker file does not load, for example because its URL is wrong or a `worker-src` policy blocks it. The browser reports that after the worker is created, and `flush()` and `stop()` then never settled. The client now switches to the main thread for sending and aggregation, and keeps the events already in the queue; performance and bone samples captured before the failure may be lost. A worker that stops part-way through a large batch no longer causes the parts already accepted to be sent again.
- 3589a6e: Fix `stop()` and a later `start()`. With `offload: "worker"`, a batch the worker was still sending was cut off, so `flush()` followed at once by `stop()` could lose it, `session_start` included, and a restarted client kept using the stopped worker, so nothing was sent until the page closed. `stop()` now sends `session_end` at once and then waits up to 3 seconds for the workers, one that never answers included, and `start()` opens new ones. In every mode, `start()` right after a `stop()` that was not awaited is no longer ignored when a connector is attached, and calling `stop()` twice no longer sends `session_end` twice.

## 1.4.1

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/schema@1.3.2

## 1.4.0

### Minor Changes

- 3ecd94d: Report mouse-wheel zoom as a `camera_gesture`. A burst of wheel events is one gesture, closed after a 200 ms pause (ADR 0060). On three.js and PlayCanvas a wheel that moves the camera along its view is a `dolly`. sdk-core adds `createWheelGestureBracket`, `WHEEL_GESTURE_IDLE_MS` and the `magnifyOnly` classifier option.

### Patch Changes

- b6aaa20: Send a steady-state batch with `fetch` when `navigator.sendBeacon` refuses it, so an event over the beacon quota is delivered and a large backlog drains without waiting on the retry backoff. The page-exit flush stays beacon-only. `Transport.send` now receives an optional `{ unload }` argument.
- e300b9c: Report `dolly` camera gestures for arc-rotate cameras. The classifier read the field of view first, so a radius change on a perspective camera was never counted as a dolly.

## 1.3.1

### Patch Changes

- Updated dependencies [a00f8ce]
  - @uptimizr/schema@1.3.1

## 1.3.0

### Minor Changes

- fe272ed: Add `client.pause()`, `client.resume()` and `client.isPaused`. Pausing holds capture without ending the session, for example while the app replays a recorded session or runs a cutscene in the same scene. Events queued before the pause are sent. Nothing captured during it is, and open measurements such as a hover are dropped. A scene or window size that changed meanwhile is reported once on `resume()`. Collectors are stopped by `pause()` and started again by `resume()`, with `ctx.resumed` set; a collector whose objects must outlive a pause can return a `pause()` method from `start()`. The web-export connectors use that to keep their engine bridge, and the Babylon Lite connector installs its frame hook only once.

### Patch Changes

- Updated dependencies [1a3976f]
  - @uptimizr/schema@1.3.0

## 1.2.3

### Patch Changes

- c51ab93: Session IDs on pages served over plain http now come from `crypto.getRandomValues` instead of `Math.random`, because `crypto.randomUUID` exists only in secure contexts. The audit log records a `__proto__` request parameter as an ordinary field, and health-score weight overrides and query segments no longer use request-supplied names as property keys.

## 1.2.2

### Patch Changes

- 7c3f420: Keep every click when a busy scene meets the collector's ingest rate limit (ADR 0054). The
  batch-size trigger now starts at most one flush a second, and each flush still sends everything
  queued in bounded batches, so a scene that emits hundreds of events a second (an animated
  character's `node_transform` samples) sends about one request per 60 KB instead of one per round
  trip, and stays under the collector's default ingest budget. When the queue does overflow, the
  oldest samples (`camera_sample`, `pointer_move`, `frame_perf`, `node_transform`,
  `resource_sample`) are dropped first, and clicks, picks and custom events only once no sample is
  left.

## 1.2.1

### Patch Changes

- 58640a8: Keep every click in first-person and live sessions. `createClickGuard()` never treats a click as a drag under Pointer Lock, since a crosshair click is aimed, not dragged, and turning with the button held is looking around; the three.js, PlayCanvas, Babylon Lite and web-export connectors inherit it. The session replay's live follow dropped any event that shared a millisecond with the one before it, and a click's press, release, click and pick usually share one, so most live clicks never drew a ray. It now dedupes the live stream by event identity, and clicks that arrive in the same batch pulse one after another with their real spacing instead of all at once.

## 1.2.0

### Minor Changes

- cd217b8: Stop recording a camera drag as a click. The browser fires `click` after any press and release, so an orbit or pan drag ended in a `pointer_click` (and a `mesh_interaction` pick) on three.js, react-three-fiber, A-Frame, PlayCanvas, Babylon Lite and web exports. A release more than 10 CSS px from its press is now a drag, matching Babylon's `Scene.DragMovementThreshold`. `@uptimizr/sdk-core` exports the rule as `createClickGuard()` and `CLICK_DRAG_THRESHOLD_PX` for custom collectors.

## 1.1.4

### Patch Changes

- 63fd90b: Keep a backlog deliverable: `flush` is single-flight, sends the queue in ordered batches of at most 1,000 events and about 60 KB (under the `sendBeacon` quota), and retries a failed batch on an exponential backoff (1 s up to 60 s) instead of on every emitted event. The page-exit flush ignores the backoff.
- d49401d: Fix `offload: "worker"` re-queueing a batch the collector rejected with a definitive 4xx: the worker now classifies responses with the same shared rule as the default transport, so only network errors, 5xx, 408 and 429 are retried and a rejected batch no longer rides at the head of every later flush.

## 1.1.3

### Patch Changes

- e3368b7: Report the real package version: the MCP server's `initialize` identity and the `sdkVersion` stamped on every event were both frozen at `0.1.0`. `@uptimizr/mcp` now reads its `package.json` at load time, and `SDK_VERSION` is generated from `package.json` as part of `pnpm version:packages`.
- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.
- Updated dependencies [ebc3fd6]
- Updated dependencies [0a45b4c]
  - @uptimizr/schema@1.2.2

## 1.1.2

### Patch Changes

- Updated dependencies [1c645d6]
  - @uptimizr/schema@1.2.1

## 1.1.1

### Patch Changes

- Updated dependencies [f5fc7b6]
- Updated dependencies [375cb7c]
- Updated dependencies [395aa36]
- Updated dependencies [e1213c8]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
  - @uptimizr/schema@1.2.0

## 1.1.0

### Minor Changes

- 2f1a753: Add **scene regions** — named, labelled world-space boxes that give a scene a shared vocabulary
  for _where_ things happen ("the entrance", "the checkout counter").

  - `@uptimizr/schema`: `sceneRegionSchema` / `sceneRegionsSchema` (config, deliberately outside the
    event union) plus the `maxSceneRegionLabelLength` / `maxSceneRegionDescriptionLength` /
    `maxSceneRegions` bounds.
  - `@uptimizr/db` and the optional Postgres / SQL Server / ClickHouse stores: a `scene_regions`
    metadata table (forward-only, idempotent migration) keyed `(project_id, scene_id, region_id)`,
    with `putSceneRegions` (replaces a scene's whole set atomically), `getSceneRegions` and
    `listSceneRegions`.
  - `@uptimizr/collector-server`: `PUT` / `GET /api/v1/scenes/:sceneId/regions`, the project-wide
    `GET /api/v1/scene-regions` listing, `uptimizr regions set|get` CLI commands, and `region=<id>`
    as an alternative to the six-number box on every spatial endpoint that already takes a region
    (resolved server-side to the stored bounds; an unregistered id is a `400`). The region reads
    take a `query`-capable key; the **write** takes an `annotate`-capable one (a `query`-only key
    is refused with `403`). `uptimizr regions set` opens the store directly and needs no key.
  - `@uptimizr/sdk-core`: `registerRegions(sceneId, regions, { endpoint, apiKey })`, the authoring
    counterpart to a connector's `scanSceneProxy`.

### Patch Changes

- Updated dependencies [2f1a753]
  - @uptimizr/schema@1.1.0

## 1.0.1

### Patch Changes

- 3c3ee66: Make the package scripts cross-platform so a fresh Windows checkout can build. `clean` now uses `rimraf` instead of `rm -rf`, and the dashboard's `build`/`build:static`/`prepack`/`start` no longer rely on a POSIX `VAR=value` prefix. No runtime or published-output change.
- Updated dependencies [3c3ee66]
  - @uptimizr/schema@1.0.1

## 1.0.0

### Major Changes

- 9dd78e8: Uptimizr 1.0.0 — first stable release. Every package moves to 1.0.0 together; from here on the public API, the versioned event schema, and the collector's HTTP API follow semantic versioning (a breaking change is a major). Highlights since the public beta: six stable live-JS connectors (Babylon.js, Babylon Lite, three.js, react-three-fiber, PlayCanvas, A-Frame/WebXR) with per-engine capture parity and end-to-end coverage; WebXR in-scene hit resolution; three optional multi-writer stores (ClickHouse, PostgreSQL, SQL Server) behind the same `CollectorStore` contract with cross-engine parity tests; the in-browser analytics assistant with a local (WebLLM) or hosted model, tool-calling over the read-only analytics catalog, and streamed replies; and the MCP server for desktop AI clients. No wire-format or API changes are bundled with this bump — it marks the point where they become breaking.

### Patch Changes

- 4c5f44f: Fix a rejected batch blocking all later delivery. The default transport now treats a definitive 4xx (other than 408/429) as handled instead of re-queueing the same invalid payload at the head of every later flush; the `Transport` contract documents the semantics for custom transports. The aggregator never emits a non-finite or negative `fps` or an infinite `mesh_visibility` bounds box (both fail schema validation and got whole batches rejected), and the three.js connector skips a perf sample when the renderer's frame counter restarts after a context restore instead of emitting a negative fps.
- Updated dependencies [9dd78e8]
  - @uptimizr/schema@1.0.0

## 0.5.1

### Patch Changes

- Updated dependencies [0af8209]
  - @uptimizr/schema@0.6.1

## 0.5.0

### Minor Changes

- 8041ca2: Add an XR **tracking-quality timeline** (#155, ADR 0048) by extending the existing
  `capability_change` event with a new `"tracking"` kind — events live once, no new
  event type, no DB migration.

  - **schema.** `capabilityChangeKindSchema` gains `"tracking"`, and
    `capabilityChangeSchema` now spreads `inputSourceShape` (`source` / `handedness`)
    and an optional `durationMs` (the completed degraded-episode length). A tracking
    transition reuses the event's existing `from` / `to` / `reason` shape (e.g.
    `"hand"` → `"lost"`, `"6dof"` → `"3dof"`).
  - **sdk-core.** `reportCapabilityChange(...)` threads `source` / `handedness` /
    `durationMs` through, and the XR capture options gain a `tracking` toggle.
  - **@uptimizr/babylon.** The XR collector reports coarse, best-effort tracking
    loss/recovery — when a hand or controller drops out of the input registry
    mid-session it emits one `capability_change { kind: "tracking" }` per completed
    degraded episode (via the same `reportCapabilityChange` path as `device-recovery`).
  - **@uptimizr/db.** New dialect-agnostic `buildTrackingQuality(projectId, opts, d)`
    aggregation (per session: `degraded_ms`, `hand_degraded_ms`,
    `controller_degraded_ms`, `degraded_episodes`, span) plus a `PARITY_CASES` entry so
    DuckDB and ClickHouse stay provably equal. The degraded duration reuses the shared
    `visible_ms` column.
  - **@uptimizr/react.** New `trackingQuality()` API method (`GET /api/v1/xr/tracking`)
    and a **Tracking quality** catalog panel (share of session time degraded, split by
    hand vs. controller) surfaced on the overview alongside scene health.

### Patch Changes

- Updated dependencies [0e8b8a8]
- Updated dependencies [6d883d0]
- Updated dependencies [8041ca2]
  - @uptimizr/schema@0.6.0

## 0.4.1

### Patch Changes

- 59fd29b: docs: refresh package and app READMEs to match current source

  Reconcile every package/app README with the actual code — corrected package/connector
  lists, public APIs and options, CLI flags, env vars, ports, the event catalog, and
  cross-links. Also drop "Google Analytics" references in favor of neutral "web analytics"
  wording. Documentation-only; no runtime behavior changes.

- Updated dependencies [59fd29b]
  - @uptimizr/schema@0.5.1

## 0.4.0

### Minor Changes

- e39cbc7: feat: optional `position` on `runtime_error` / `graphics_diagnostic` + spatial error heatmap (#154)

  Add an optional, best-effort `position` (`[x, y, z]`, the camera pose at the moment the event
  fired) to the `runtime_error` and `graphics_diagnostic` events. The Babylon connector stamps it
  automatically from the tracked camera; `sdk-core` gains a `setPositionProvider` seam so any connector
  can supply one, and enrichment happens centrally in `emitInternal` (before `beforeSend`, so it stays
  redactable). The field is additive and backward-compatible — older events simply omit it, and it
  reuses the already-promoted `position` column (no migration).

  On the read side, `@uptimizr/db` adds `buildErrorHeatmap` (voxel-bins positioned errors +
  diagnostics, with optional `severity`/`category`/`errorKind` filters), surfaced via the collector's
  new `GET /api/v1/heatmaps/errors` endpoint and a new **Error heatmap (3D)** dashboard panel
  (`@uptimizr/react`) reusing the world-heatmap view — revealing _where_ in the scene things break,
  not just _when_.

- 3c0a20b: feat(perf): add optional `position` to `frame_perf` + spatial FPS heatmap (#145)

  `frame_perf` samples can now carry the camera world-`position` at the moment
  they're taken, so the collector can show _where_ FPS drops, not just _when_. The
  Babylon connector fills it automatically from the tracked camera; other
  connectors may set it on the emitted event.

  - **schema**: `frame_perf.position` is an optional `vec3` (additive,
    backward-compatible — events still validate without it).
  - **sdk-core / babylon**: the perf snapshot threads an optional `position`
    through the aggregator into the emitted event; Babylon reads the tracked camera.
  - **db**: new dialect-agnostic `buildPerfHeatmap` voxel builder
    (`samples`/`avg_fps`/`min_fps`, ordered `avg_fps ASC`). Reuses the promoted
    `position` column — **no migration**.
  - **react**: new `perfHeatmap()` client method + **Performance heatmap (3D)**
    panel (reuses the world-heatmap renderer; hot = slow, honest per-voxel FPS on
    hover).

  The collector exposes it at `GET /api/v1/heatmaps/perf`.

- 3193a21: feat: add optional `uv` field for a per-mesh texture-space heatmap (#149)

  `pointer_click`, `mesh_interaction`, and `hover_dwell` now carry an optional,
  unclamped `uv: [u, v]` texture coordinate, captured by the Babylon connector from
  the raycast hit (`PickingInfo.getTextureCoordinates()`). It rides in the event
  `payload` — additive and backward-compatible, no column promotion or migration.

  A new `buildMeshUvHeatmap` query builder and `GET /api/v1/heatmaps/mesh-uv`
  endpoint bin a single mesh's `uv` values into a grid, surfaced by the dashboard's
  new **Mesh UV heatmap** panel (interactive mesh picker, defaults to the
  most-interacted mesh).

### Patch Changes

- Updated dependencies [e39cbc7]
- Updated dependencies [3c0a20b]
- Updated dependencies [3193a21]
  - @uptimizr/schema@0.5.0

## 0.3.0

### Minor Changes

- 092ef4b: Capture WebGL/WebGPU **context-creation failure** as a `graphics_diagnostic`
  (`category: context-loss`, `severity: fatal`, ADR 0021 part 2, #18). At connector init the
  Babylon (`@uptimizr/babylon`) and three (`@uptimizr/three`) connectors check whether the engine
  obtained a usable backend (no WebGL context / `getContext()` null); if not, they emit one discrete
  marker (no `count`) with `backend: "unknown"` where it can't be determined. The shared, engine-
  agnostic emission (gating, length-cap, event shape) lands in `@uptimizr/sdk-core` as the new
  `wireContextCreationFailure` helper. Capture is gated by the existing `captureGraphicsDiagnostics`
  opt-in (off by default). The marker fires before the first transport flush, but because the client
  sets `started` before running collectors it queues right after `session_start` and survives flush.

  No deterministic headless trigger exists for a context-creation failure, so this slice is covered by
  sdk-core + connector unit tests (including a pre-transport flush regression) rather than a Playwright
  E2E.

- 08c4abd: Add the `graphics_diagnostic` event contract and the `captureGraphicsDiagnostics`
  opt-in flag (ADR 0021 part 2, foundation). The new event is a single
  engine-agnostic GPU-health signal with `severity`, `category`, optional `backend`
  (reusing the `graphics.api` enum), length-capped `message`/`code`, and a `count`
  field that discriminates a discrete incident marker from an aggregated per-session
  rollup. Capture is gated by the new `captureGraphicsDiagnostics` flag in
  `@uptimizr/sdk-core`, **off by default** (mirroring `captureErrors`);
  `context_lost`/`context_restored` stay always-on and exempt. No connector capture
  wiring yet — that lands in the per-signal slices.
- 16fc907: Capture shader compile/link failures and sampled `gl.getError()` as `graphics_diagnostic`
  (ADR 0021 part 2, #17). The Babylon (`@uptimizr/babylon`) and three (`@uptimizr/three`)
  connectors now emit `category: "shader-compile"` (`error`) on a failed WebGL
  `compileShader`/`linkProgram` (via `getShaderInfoLog`/`getProgramInfoLog`) and WebGPU
  shader-module compilation errors, plus a rate-limited `category: "validation"` rollup from
  opportunistically sampled WebGL `gl.getError()` — never per-frame, since `getError` forces a
  sync GPU stall. New `@uptimizr/sdk-core` helpers (`wireGlShaderDiagnostics`,
  `wireGpuShaderDiagnostics`, `wireGlErrorSampling`, `buildShaderCompileDiagnostic`) keep the
  gating, redaction, and event shape in one place.

  Both signals stay gated by the existing `captureGraphicsDiagnostics` opt-in (off by default).
  Shader info logs can embed shader source, so raw source is stripped unless the new
  `captureShaderSource` sub-opt-in (default false) is set — application IP, per ADR 0021. All text
  is length-capped and routed through `beforeSend`. WebGPU is a no-op for `gl.getError()`.

  Covered by sdk-core + connector unit tests (redaction default vs opt-in, rate-limited sampling,
  both off by default); a deterministic headless trigger isn't available, so no Playwright E2E.

- 73f342d: Capture WebGPU `GPUDevice.lost` as a `graphics_diagnostic` (`category: device-lost`,
  ADR 0021 part 2, #20). The Babylon (`@uptimizr/babylon`) and three (`@uptimizr/three`)
  connectors subscribe to the WebGPU device-lost promise and emit one diagnostic with
  `backend: "webgpu"` and `severity` `info` for a requested loss (`reason: "destroyed"`)
  or `fatal` for an unrequested one; the optional `message` is length-capped and routed
  through `beforeSend`. Capture is gated by the existing `captureGraphicsDiagnostics`
  opt-in (off by default); WebGL renderers are a no-op (their interruption stays the
  always-on `context_lost`). The shared, engine-agnostic emission logic (gating, severity
  mapping, length-cap, event shape) lands in `@uptimizr/sdk-core` as the new
  `wireGpuDeviceLost` helper so connectors stay thin.

  A real WebGPU device loss can't be triggered deterministically in headless CI, so this
  slice is covered by connector + sdk-core unit tests rather than a Playwright E2E (the
  playground capture matrix runs WebGL only).

- 23f308d: Capture WebGPU `uncapturederror` as a **rate-limited per-session rollup**
  `graphics_diagnostic` (ADR 0021 part 2, #19). The Babylon (`@uptimizr/babylon`) and three
  (`@uptimizr/three`) connectors listen for `uncapturederror` on the WebGPU device and
  aggregate a burst into a single event carrying `count: N` plus the first message —
  flushed on an interval and on stop/dispose, so an error storm never floods ingestion.
  Subtype maps to `category: "out-of-memory"` (`GPUOutOfMemoryError`, `severity: error`)
  or `category: "validation"` (`severity: warning`); `message` is length-capped and routed
  through `beforeSend`. Capture is gated by the existing `captureGraphicsDiagnostics` opt-in
  (off by default); WebGL is a no-op. The shared, engine-agnostic rollup/flush helper lands
  in `@uptimizr/sdk-core` as `wireGpuUncapturedError` so future signals reuse it.

  A WebGPU error storm can't be triggered deterministically in headless CI, so this slice
  is covered by connector + sdk-core unit tests rather than a Playwright E2E.

### Patch Changes

- 268ea8f: Reliably capture WebGPU `device.lost` when the GPU device initializes
  asynchronously. WebGPU backends build their `GPUDevice` after the collector
  starts (three's `renderer.init()` / first `renderAsync`, Babylon's `initAsync`),
  so reading the device once at `start()` could silently miss the loss. The shared
  `wireGpuDeviceLost` helper now takes a device getter and polls (bounded) until
  the device appears, with cooperative teardown so nothing emits after the
  collector stops. No public API change; the opt-in `captureGraphicsDiagnostics`
  gate and `graphics_diagnostic` shape are unchanged.
- Updated dependencies [08c4abd]
  - @uptimizr/schema@0.4.0

## 0.2.0

### Minor Changes

- 76a8060: refactor(connectors): move per-frame aggregation math into one sdk-core Aggregator (#10)

  Per-frame aggregation (frame-time percentiles, transform decomposition idle-diffing,
  mesh-visibility bucketing, camera-gesture classification) now lives in one engine-agnostic
  `Aggregator` in `@uptimizr/sdk-core`; the Babylon, Babylon-lite, three.js and PlayCanvas connectors
  become thin snapshot emitters that hand the aggregator plain-number (typed-array-backed) snapshots.
  `@uptimizr/sdk-core` gains an opt-in `offload: "worker"` client option that runs the aggregator —
  plus serialization and dispatch — in a same-origin worker, keeping the render thread free. The
  default (`"main"`) path is byte-for-byte identical to before and is guarded by the connector unit
  tests. See ADR 0044.

### Patch Changes

- Updated dependencies [fa6c472]
- Updated dependencies [32248e0]
  - @uptimizr/schema@0.3.0

## 0.1.2

### Patch Changes

- Updated dependencies [9e22ebd]
  - @uptimizr/schema@0.2.0

## 0.1.1

### Patch Changes

- df5b66b: chore: point each package's npm `homepage` at its specific docs page (instead of the GitHub tree URL) and add an `author` field across the public manifests.
- Updated dependencies [df5b66b]
  - @uptimizr/schema@0.1.1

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
  - @uptimizr/schema@0.1.0
