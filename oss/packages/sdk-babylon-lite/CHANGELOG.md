# @uptimizr/babylon-lite

## 1.2.3

### Patch Changes

- 4b8af9f: Keep capturing when the app's own code throws.

  - An exception during one of the connector's picks, from a custom `raycast`, `gaze.probe`, `xr.raycast` or `predicate`, from an object's own `raycast` method in three.js, or from `scene.pointerDownPredicate` in Babylon.js, lost the `pointer_click`, `pointer_move`, `pointer_down`, `pointer_up` or `camera_sample` it belonged to. With `capture.gaze` on it could also keep the connector from starting, so that it captured nothing at all. The event is now sent with its position and without a hit, and a hover whose length or outcome it makes uncertain is left out. The exception is logged as a warning, the first one after each start, and no longer reaches `window.onerror`. Babylon.js also calls `scene.pointerDownPredicate` and `scene.pointerUpPredicate` itself on a press and release; an exception there still reaches the page and costs the event.
  - An `actors` resolver that threw kept the connector from starting. In three.js one exception at `"frame"` cadence ended all sampling that runs per frame. It now costs only that actor that sample, and the first error of each actor is logged. This also fixes `@uptimizr/babylon-lite`.

  `@uptimizr/sdk-core` exports `createPickGuard` and `PICK_FAILED` for custom collectors.

- Updated dependencies [4b8af9f]
- Updated dependencies [cd7d961]
  - @uptimizr/sdk-core@1.6.0
  - @uptimizr/schema@1.4.0

## 1.2.2

### Patch Changes

- 7a9a785: Fix `hover_dwell` on Babylon Lite reporting a mesh the visitor clicked. A press or click that came right after the pointer reached the mesh, before that move had been picked, was not matched to the hover, so the mesh was reported as hesitation. The press or click now settles the move first.
- 1a3a32d: Handle a failed GPU pick on Babylon Lite. A pick that was rejected, because the device was lost, `stop()` came during it or a custom `picker` failed, reached the page as an unhandled rejection, and the `pointer_click` or `pointer_move` it belonged to was lost. The event is now sent with its screen position and no mesh, the first failure after each start is logged as a warning, and a hover whose length or outcome a failed pick makes uncertain is left out. A custom `picker` that throws no longer breaks the start when `capture.gaze` is on.
- Updated dependencies [1027d77]
- Updated dependencies [ad093d8]
- Updated dependencies [81cd55b]
- Updated dependencies [211b237]
- Updated dependencies [3589a6e]
  - @uptimizr/sdk-core@1.5.0

## 1.2.1

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/schema@1.3.2
  - @uptimizr/sdk-core@1.4.1

## 1.2.0

### Minor Changes

- 3ecd94d: Report mouse-wheel zoom as a `camera_gesture`. A burst of wheel events is one gesture, closed after a 200 ms pause (ADR 0060). On three.js and PlayCanvas a wheel that moves the camera along its view is a `dolly`. sdk-core adds `createWheelGestureBracket`, `WHEEL_GESTURE_IDLE_MS` and the `magnifyOnly` classifier option.

### Patch Changes

- e300b9c: Report `dolly` camera gestures for arc-rotate cameras. The classifier read the field of view first, so a radius change on a perspective camera was never counted as a dolly.
- Updated dependencies [b6aaa20]
- Updated dependencies [e300b9c]
- Updated dependencies [3ecd94d]
  - @uptimizr/sdk-core@1.4.0

## 1.1.1

### Patch Changes

- 97c1971: Support right-handed builds of Babylon Lite (the `babylon-lite-rh` bundler condition). The connector recorded them mirrored along Z with the camera looking the wrong way, and replay, overlay and heatmaps assumed a left-handed scene. All four now detect the build and convert. Left-handed builds, the default, behave as before.

  **If your app uses a right-handed build:** update these packages together. Sessions recorded before stay wrong and can't be repaired, so look at dates after the update or use a new scene id. Upload the scene proxy again, and register scene regions again with Z negated (`[minX, minY, -maxZ, maxX, maxY, -minZ]`).

## 1.1.0

### Minor Changes

- f088179: Record the camera's aspect ratio: `camera_sample` now carries `aspect`, as it already does in `@uptimizr/babylon` and `@uptimizr/three`. Replay overlays use it to place the visitor's cursor correctly in a viewport of another shape.

### Patch Changes

- f088179: Fix wrong hits on high-DPI screens for apps that pass `pickPixelRatio: window.devicePixelRatio`, as our docs advised. Babylon Lite's picker takes CSS pixels, so scaling them picked another place of the scene. `pickPixelRatio` now applies only to a `picker` of your own.
- a00f8ce: Make the bundles for pages without a build step much smaller. They contained every translation of Zod's error
  messages. The connector bundles shrink from about 500 KB to 150 KB (48 KB gzipped), and the replay bundle from
  549 KB to 231 KB. If you bundle Uptimizr with esbuild yourself, your app gets smaller too.
- Updated dependencies [a00f8ce]
  - @uptimizr/schema@1.3.1
  - @uptimizr/sdk-core@1.3.1

## 1.0.13

### Patch Changes

- fe272ed: Add `client.pause()`, `client.resume()` and `client.isPaused`. Pausing holds capture without ending the session, for example while the app replays a recorded session or runs a cutscene in the same scene. Events queued before the pause are sent. Nothing captured during it is, and open measurements such as a hover are dropped. A scene or window size that changed meanwhile is reported once on `resume()`. Collectors are stopped by `pause()` and started again by `resume()`, with `ctx.resumed` set; a collector whose objects must outlive a pause can return a `pause()` method from `start()`. The web-export connectors use that to keep their engine bridge, and the Babylon Lite connector installs its frame hook only once.
- Updated dependencies [1a3976f]
- Updated dependencies [fe272ed]
  - @uptimizr/schema@1.3.0
  - @uptimizr/sdk-core@1.3.0

## 1.0.12

### Patch Changes

- c442cd3: Fix `hover_dwell` missing an episode when the move onto a mesh is dropped by the pointer-move throttle. A dropped move is now picked once at the end of the throttle window, so a pointer that comes to rest on a mesh, or leaves one, is always resolved, and each episode is timed from the move itself.

## 1.0.11

### Patch Changes

- Updated dependencies [c51ab93]
  - @uptimizr/sdk-core@1.2.3

## 1.0.10

### Patch Changes

- Updated dependencies [7c3f420]
  - @uptimizr/sdk-core@1.2.2

## 1.0.9

### Patch Changes

- Updated dependencies [58640a8]
  - @uptimizr/sdk-core@1.2.1

## 1.0.8

### Patch Changes

- cd217b8: Stop recording a camera drag as a click. The browser fires `click` after any press and release, so an orbit or pan drag ended in a `pointer_click` (and a `mesh_interaction` pick) on three.js, react-three-fiber, A-Frame, PlayCanvas, Babylon Lite and web exports. A release more than 10 CSS px from its press is now a drag, matching Babylon's `Scene.DragMovementThreshold`. `@uptimizr/sdk-core` exports the rule as `createClickGuard()` and `CLICK_DRAG_THRESHOLD_PX` for custom collectors.
- Updated dependencies [cd217b8]
  - @uptimizr/sdk-core@1.2.0

## 1.0.7

### Patch Changes

- Updated dependencies [63fd90b]
- Updated dependencies [d49401d]
  - @uptimizr/sdk-core@1.1.4

## 1.0.6

### Patch Changes

- ba022da: Fix the script-tag bundles, which threw `Dynamic require of "three" is not supported` at load and never defined their global. They now look the engine up on its global when first used, and `trackScene` throws a clear error if it is missing. The bundles still never include the engine. Pages with no bundler that use ES modules should use the existing ESM bundles with an import map, which needs no global. None of this affects npm and bundler users.
- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.
- Updated dependencies [e3368b7]
- Updated dependencies [ebc3fd6]
- Updated dependencies [0a45b4c]
  - @uptimizr/sdk-core@1.1.3
  - @uptimizr/schema@1.2.2

## 1.0.5

### Patch Changes

- Updated dependencies [1c645d6]
  - @uptimizr/schema@1.2.1
  - @uptimizr/sdk-core@1.1.2

## 1.0.4

### Patch Changes

- Updated dependencies [f5fc7b6]
- Updated dependencies [375cb7c]
- Updated dependencies [395aa36]
- Updated dependencies [e1213c8]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
  - @uptimizr/schema@1.2.0
  - @uptimizr/sdk-core@1.1.1

## 1.0.3

### Patch Changes

- 1123bfe: Ship AGENTS.md and llms.txt in the tarball (ADR 0017)

## 1.0.2

### Patch Changes

- Updated dependencies [2f1a753]
  - @uptimizr/sdk-core@1.1.0
  - @uptimizr/schema@1.1.0

## 1.0.1

### Patch Changes

- 3c3ee66: Make the package scripts cross-platform so a fresh Windows checkout can build. `clean` now uses `rimraf` instead of `rm -rf`, and the dashboard's `build`/`build:static`/`prepack`/`start` no longer rely on a POSIX `VAR=value` prefix. No runtime or published-output change.
- Updated dependencies [3c3ee66]
  - @uptimizr/schema@1.0.1
  - @uptimizr/sdk-core@1.0.1

## 1.0.0

### Major Changes

- 9dd78e8: Uptimizr 1.0.0 — first stable release. Every package moves to 1.0.0 together; from here on the public API, the versioned event schema, and the collector's HTTP API follow semantic versioning (a breaking change is a major). Highlights since the public beta: six stable live-JS connectors (Babylon.js, Babylon Lite, three.js, react-three-fiber, PlayCanvas, A-Frame/WebXR) with per-engine capture parity and end-to-end coverage; WebXR in-scene hit resolution; three optional multi-writer stores (ClickHouse, PostgreSQL, SQL Server) behind the same `CollectorStore` contract with cross-engine parity tests; the in-browser analytics assistant with a local (WebLLM) or hosted model, tool-calling over the read-only analytics catalog, and streamed replies; and the MCP server for desktop AI clients. No wire-format or API changes are bundled with this bump — it marks the point where they become breaking.

### Patch Changes

- Updated dependencies [4c5f44f]
- Updated dependencies [9dd78e8]
  - @uptimizr/sdk-core@1.0.0
  - @uptimizr/schema@1.0.0

## 0.1.8

### Patch Changes

- Updated dependencies [0af8209]
  - @uptimizr/schema@0.6.1
  - @uptimizr/sdk-core@0.5.1

## 0.1.7

### Patch Changes

- Updated dependencies [0e8b8a8]
- Updated dependencies [6d883d0]
- Updated dependencies [8041ca2]
  - @uptimizr/schema@0.6.0
  - @uptimizr/sdk-core@0.5.0

## 0.1.6

### Patch Changes

- 59fd29b: docs: refresh package and app READMEs to match current source

  Reconcile every package/app README with the actual code — corrected package/connector
  lists, public APIs and options, CLI flags, env vars, ports, the event catalog, and
  cross-links. Also drop "Google Analytics" references in favor of neutral "web analytics"
  wording. Documentation-only; no runtime behavior changes.

- Updated dependencies [59fd29b]
  - @uptimizr/schema@0.5.1
  - @uptimizr/sdk-core@0.4.1

## 0.1.5

### Patch Changes

- Updated dependencies [e39cbc7]
- Updated dependencies [3c0a20b]
- Updated dependencies [3193a21]
  - @uptimizr/schema@0.5.0
  - @uptimizr/sdk-core@0.4.0

## 0.1.4

### Patch Changes

- d71b284: Roll up the open Dependabot updates into a single dependency bump. Refresh
  engine peers and tooling (Babylon.js 9.14, Babylon Lite 1.6, three.js 0.185,
  PlayCanvas 2.20, @clickhouse/client 1.22, fastify-type-provider-zod 7,
  fastify 5.9, astro 7, @types/node 26, plus the minor/patch group and CI
  actions). No public API changes. Babylon Lite 1.6 reads WebGPU bitmask
  globals at import time, so the lite connector's vitest run now stubs those
  globals via a setup file.
- Updated dependencies [092ef4b]
- Updated dependencies [08c4abd]
- Updated dependencies [16fc907]
- Updated dependencies [268ea8f]
- Updated dependencies [73f342d]
- Updated dependencies [23f308d]
  - @uptimizr/sdk-core@0.3.0
  - @uptimizr/schema@0.4.0

## 0.1.3

### Patch Changes

- 76a8060: refactor(connectors): move per-frame aggregation math into one sdk-core Aggregator (#10)

  Per-frame aggregation (frame-time percentiles, transform decomposition idle-diffing,
  mesh-visibility bucketing, camera-gesture classification) now lives in one engine-agnostic
  `Aggregator` in `@uptimizr/sdk-core`; the Babylon, Babylon-lite, three.js and PlayCanvas connectors
  become thin snapshot emitters that hand the aggregator plain-number (typed-array-backed) snapshots.
  `@uptimizr/sdk-core` gains an opt-in `offload: "worker"` client option that runs the aggregator —
  plus serialization and dispatch — in a same-origin worker, keeping the render thread free. The
  default (`"main"`) path is byte-for-byte identical to before and is guarded by the connector unit
  tests. See ADR 0044.

- Updated dependencies [fa6c472]
- Updated dependencies [76a8060]
- Updated dependencies [32248e0]
  - @uptimizr/schema@0.3.0
  - @uptimizr/sdk-core@0.2.0

## 0.1.2

### Patch Changes

- Updated dependencies [9e22ebd]
  - @uptimizr/schema@0.2.0
  - @uptimizr/sdk-core@0.1.2

## 0.1.1

### Patch Changes

- df5b66b: chore: point each package's npm `homepage` at its specific docs page (instead of the GitHub tree URL) and add an `author` field across the public manifests.
- Updated dependencies [df5b66b]
  - @uptimizr/sdk-core@0.1.1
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
  - @uptimizr/sdk-core@0.1.0
