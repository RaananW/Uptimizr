# @uptimizr/web-export

## 0.3.11

### Patch Changes

- Updated dependencies [4b8af9f]
- Updated dependencies [cd7d961]
  - @uptimizr/sdk-core@1.6.0
  - @uptimizr/schema@1.4.0

## 0.3.10

### Patch Changes

- Updated dependencies [1027d77]
- Updated dependencies [ad093d8]
- Updated dependencies [81cd55b]
- Updated dependencies [211b237]
- Updated dependencies [3589a6e]
  - @uptimizr/sdk-core@1.5.0

## 0.3.9

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/schema@1.3.2
  - @uptimizr/sdk-core@1.4.1

## 0.3.8

### Patch Changes

- Updated dependencies [b6aaa20]
- Updated dependencies [e300b9c]
- Updated dependencies [3ecd94d]
  - @uptimizr/sdk-core@1.4.0

## 0.3.7

### Patch Changes

- Updated dependencies [a00f8ce]
  - @uptimizr/schema@1.3.1
  - @uptimizr/sdk-core@1.3.1

## 0.3.6

### Patch Changes

- fe272ed: Add `client.pause()`, `client.resume()` and `client.isPaused`. Pausing holds capture without ending the session, for example while the app replays a recorded session or runs a cutscene in the same scene. Events queued before the pause are sent. Nothing captured during it is, and open measurements such as a hover are dropped. A scene or window size that changed meanwhile is reported once on `resume()`. Collectors are stopped by `pause()` and started again by `resume()`, with `ctx.resumed` set; a collector whose objects must outlive a pause can return a `pause()` method from `start()`. The web-export connectors use that to keep their engine bridge, and the Babylon Lite connector installs its frame hook only once.
- Updated dependencies [1a3976f]
- Updated dependencies [fe272ed]
  - @uptimizr/schema@1.3.0
  - @uptimizr/sdk-core@1.3.0

## 0.3.5

### Patch Changes

- Updated dependencies [c51ab93]
  - @uptimizr/sdk-core@1.2.3

## 0.3.4

### Patch Changes

- Updated dependencies [7c3f420]
  - @uptimizr/sdk-core@1.2.2

## 0.3.3

### Patch Changes

- Updated dependencies [58640a8]
  - @uptimizr/sdk-core@1.2.1

## 0.3.2

### Patch Changes

- cd217b8: Stop recording a camera drag as a click. The browser fires `click` after any press and release, so an orbit or pan drag ended in a `pointer_click` (and a `mesh_interaction` pick) on three.js, react-three-fiber, A-Frame, PlayCanvas, Babylon Lite and web exports. A release more than 10 CSS px from its press is now a drag, matching Babylon's `Scene.DragMovementThreshold`. `@uptimizr/sdk-core` exports the rule as `createClickGuard()` and `CLICK_DRAG_THRESHOLD_PX` for custom collectors.
- Updated dependencies [cd217b8]
  - @uptimizr/sdk-core@1.2.0

## 0.3.1

### Patch Changes

- Updated dependencies [63fd90b]
- Updated dependencies [d49401d]
  - @uptimizr/sdk-core@1.1.4

## 0.3.0

### Minor Changes

- 6bf2cc8: `runtime_error` capture on web exports is now off by default, as ADR 0013 requires, because error text can carry PII. Opt in with `capture: { errors: true }`. Capture now de-duplicates consecutive identical errors and stops at 50 per session, and `trackWebExport`, `trackUnity`, `trackGodot` and `trackUnreal` accept `beforeSend` for redaction.

### Patch Changes

- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.
- Updated dependencies [e3368b7]
- Updated dependencies [ebc3fd6]
- Updated dependencies [0a45b4c]
  - @uptimizr/sdk-core@1.1.3
  - @uptimizr/schema@1.2.2

## 0.2.5

### Patch Changes

- Updated dependencies [1c645d6]
  - @uptimizr/schema@1.2.1
  - @uptimizr/sdk-core@1.1.2

## 0.2.4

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

## 0.2.3

### Patch Changes

- 1123bfe: Ship AGENTS.md and llms.txt in the tarball (ADR 0017)

## 0.2.2

### Patch Changes

- Updated dependencies [2f1a753]
  - @uptimizr/sdk-core@1.1.0
  - @uptimizr/schema@1.1.0

## 0.2.1

### Patch Changes

- 3c3ee66: Make the package scripts cross-platform so a fresh Windows checkout can build. `clean` now uses `rimraf` instead of `rm -rf`, and the dashboard's `build`/`build:static`/`prepack`/`start` no longer rely on a POSIX `VAR=value` prefix. No runtime or published-output change.
- Updated dependencies [3c3ee66]
  - @uptimizr/schema@1.0.1
  - @uptimizr/sdk-core@1.0.1

## 0.2.0

### Minor Changes

- 28e5af5: Add the **web-export engine connector** shared foundation and thin Unity / Godot / Unreal
  connector packages (ADR 0045, #111).

  New `@uptimizr/web-export` package provides the three reusable pieces every web-export connector is
  built from: (1) a **versioned JS bridge contract** (`createEngineBridge`, `EngineBridge`,
  `BRIDGE_PROTOCOL_VERSION`) — the tiny, stable API a thin engine-side WASM shim calls to push
  world-space pose / picks / perf / scene-proxy across the JS interop boundary; (2) a **JS-only
  (zero-engine-code) capture tier** (`startJsOnlyCapture`) — pointer move/click heatmaps, rAF FPS +
  long-frame perf, and JS error capture driven purely from the `<canvas>` DOM, working for any web
  export with no engine changes; and (3) **native-frame normalization** (`normalizePosition`,
  `normalizeDirection`, `normalizeAabb`, `rebaseZUpToYUp`) that converts each engine's world-space
  data to the canonical wire frame (left-handed, y-up, unit scale 1 — ADR 0018), including the Unreal
  z-up→y-up rebase and centimeter→meter scale. Plus `webExportCollector` and a one-call
  `trackWebExport`. No `@uptimizr/schema` change is required — connectors emit only existing events.

  New `@uptimizr/unity`, `@uptimizr/godot`, and `@uptimizr/unreal` packages are thin wrappers over
  `@uptimizr/web-export` with each engine's native frame baked in (Unity: left-handed, y-up, meters —
  canonical; Godot: right-handed, y-up, meters — negate Z; Unreal: left-handed, z-up, centimeters —
  rebase + scale, best-effort per ADR 0045). Each exposes `<engine>Collector()` and
  `track<Engine>()`, and ships a `bridge/` placeholder documenting the engine-side copy-in shim
  contract. Full per-engine WASM shims (Unity `.jslib`, Godot `JavaScriptBridge`, Unreal `EM_JS`)
  are left to the per-engine sub-issues.

### Patch Changes

- Updated dependencies [4c5f44f]
- Updated dependencies [9dd78e8]
  - @uptimizr/sdk-core@1.0.0
  - @uptimizr/schema@1.0.0
