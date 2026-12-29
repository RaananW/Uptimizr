# @uptimizr/replay

## 1.3.5

### Patch Changes

- Updated dependencies [4b8af9f]
- Updated dependencies [cd7d961]
  - @uptimizr/sdk-core@1.6.0
  - @uptimizr/schema@1.4.0
  - @uptimizr/overlay@0.2.2

## 1.3.4

### Patch Changes

- Updated dependencies [1027d77]
- Updated dependencies [ad093d8]
- Updated dependencies [81cd55b]
- Updated dependencies [211b237]
- Updated dependencies [3589a6e]
  - @uptimizr/sdk-core@1.5.0
  - @uptimizr/overlay@0.2.2

## 1.3.3

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/overlay@0.2.2
  - @uptimizr/schema@1.3.2
  - @uptimizr/sdk-core@1.4.1

## 1.3.2

### Patch Changes

- Updated dependencies [b6aaa20]
- Updated dependencies [e300b9c]
- Updated dependencies [3ecd94d]
  - @uptimizr/sdk-core@1.4.0
  - @uptimizr/overlay@0.2.1

## 1.3.1

### Patch Changes

- 97c1971: Support right-handed builds of Babylon Lite (the `babylon-lite-rh` bundler condition). The connector recorded them mirrored along Z with the camera looking the wrong way, and replay, overlay and heatmaps assumed a left-handed scene. All four now detect the build and convert. Left-handed builds, the default, behave as before.

  **If your app uses a right-handed build:** update these packages together. Sessions recorded before stay wrong and can't be repaired, so look at dates after the update or use a new scene id. Upload the scene proxy again, and register scene regions again with Z negated (`[minX, minY, -maxZ, maxX, maxY, -minZ]`).

- Updated dependencies [97c1971]
  - @uptimizr/overlay@0.2.1

## 1.3.0

### Minor Changes

- f088179: Replay and follow a session in a Babylon Lite scene with one call: `replaySession` from `@uptimizr/replay/babylon-lite`. It works as it does for Babylon.js and three.js, with an `ArcRotateCamera` or a `FreeCamera`. Until `dispose()` the camera ignores its controls and your own code. The projector for the overlay is also available on its own, as `createBabylonLiteProjector` from `@uptimizr/overlay/babylon-lite`.

  `createBabylonLiteReplayDriver` takes `onEvent`, which gets every replayed event, and can move a `FreeCamera`. `camera` is now optional. The positional callbacks (`onPointer`, `onCustom`, …) still work but are deprecated. Samples of an actor's children (`childPath`) no longer move the actor itself.

- 814af19: Add `<uptimizr-replay-controls>` at `@uptimizr/replay/controls`, a control bar for a replay: play and pause, speed, a timeline with marks for interactions, custom events, scene changes and errors, a **LIVE** button, and one that closes the replay. It needs no framework, works with the keyboard and a strict Content-Security-Policy, and is light or dark like your page.

  In the script-tag build, it is `UptimizrReplay.createReplayControls(replay)`.

  `ReplaySession` and `ReplayPlayer` now have `events` and `startTs`, and report `playing` when playback starts or stops. `ReplaySession` also has `isDisposed`, and reports `dispose` after it has given everything back.

- 7fbb50f: Add `replaySession` to `@uptimizr/replay/playcanvas`: replay a session in your PlayCanvas app, follow it while it is live and draw the visitor's pointer over it, with one call. Pass the scripts that move your camera as `controls`. They are off until `dispose()`, which also restores the view your user had.

  The PlayCanvas driver takes `onEvent(event)`, which receives every replayed event as recorded. The positional callbacks (`onPointer`, `onMeshInteraction`, `onCustom` and the others) still work and are deprecated. The driver also replays views straight down or up, and cameras with `horizontalFov`, correctly.

- a00f8ce: The script-tag build can follow a live session and draw over the scene. `UptimizrReplay.replayInScene` now runs on
  `replaySession` and takes its options, such as `live`, `overlay`, `client`, `signal` and `onEvent`, and `getToken`
  in place of `apiKey`. It returns the full session with `dispose()`.

  While a session plays, the camera's own controls are off. Your user can move the camera again whenever playback is
  paused, stopped or complete. A session without events is now a console warning, not an error.

  `createCollectorSource` takes `onMalformedLine`, which reports stored events that were skipped.

### Patch Changes

- a00f8ce: Make the bundles for pages without a build step much smaller. They contained every translation of Zod's error
  messages. The connector bundles shrink from about 500 KB to 150 KB (48 KB gzipped), and the replay bundle from
  549 KB to 231 KB. If you bundle Uptimizr with esbuild yourself, your app gets smaller too.
- Updated dependencies [e1cd371]
- Updated dependencies [7fbb50f]
- Updated dependencies [f088179]
- Updated dependencies [a00f8ce]
  - @uptimizr/overlay@0.2.0
  - @uptimizr/schema@1.3.1
  - @uptimizr/sdk-core@1.3.1

## 1.2.0

### Minor Changes

- db10263: `ReplayPlayer` can follow a session that is still being recorded. Pass `live: true` and hand it new events with `append()`: the playhead stays `liveDelayMs` (default 6000) behind the newest event, `pause()` and `seek()` switch to review, and `goLive()` returns to the live edge. `end()` finishes a session whose `session_end` never arrived. The player also gains `setSpeed()`, `elapsedMs`, `speed` and `on()` listeners, described by the new `ReplayController` type. `seek()` during playback now continues from the new position; before, the next frame undid it.
- 87139a7: Add `createCollectorSource`, which loads a session from the collector and follows it while it is live. It reconnects by itself, loads the session again when events could have been missed, and works without a 3D engine. Reading a session, also with `fetchSessionEvents` and `fetchSessionEventsStream`, now throws a `ReplayAccessError` with a `reason` and a `hint` instead of a plain `Error` when the collector refuses or can't be reached. Endpoints with a trailing slash now work.
- 55ed00b: `follow()` of `createCollectorSource` takes `loadedUntil`: the `ts` of the newest event you hold, if you loaded the session without `backfill()`. With `Infinity` it starts at the live tail and loads nothing older.
- 0af5a86: Add `createReplaySession`, which replays a session in your scene with one call: it loads the events, plays them through a driver, follows the session while it is live, and pauses your own SDK client until `dispose()`. With a projector from `@uptimizr/overlay` it also draws the visitor's cursor, click ripples, the name of the mesh they use and heat so far over the scene. `ReplayDriver` gains an optional `dispose()`.
- 04b1ca0: Add `replaySession` to `@uptimizr/replay/babylon` and `@uptimizr/replay/three`: replay a session in your scene, follow it while it is live and draw the visitor's pointer over it, with one call and without creating a driver or a projector. The replay has your camera until `dispose()`. Its controls are off, and afterwards they and the view your user had are restored.

  The Babylon.js and three.js drivers take `onEvent(event)`, which receives every replayed event as recorded. The positional callbacks (`onPointer`, `onMeshInteraction`, `onCustom` and the others) still work there and are deprecated.

### Patch Changes

- 04b1ca0: - Calling `seek()`, `stop()`, `play()` or `append()` from a driver callback no longer skips, repeats or endlessly replays events. `pause()` in a callback stops the playback at that event.
  - Replay in right-handed Babylon.js scenes (`useRightHandedSystem`) is right for every session: those recorded before and after `@uptimizr/babylon` converted their coordinates, and those from other engines. Overlay marks are no longer mirrored there.
  - The Babylon.js driver applies the recorded field of view, replays with the first of `scene.activeCameras` if there are several, and turns free cameras to the right point while they move.
- Updated dependencies [1a3976f]
- Updated dependencies [fe272ed]
  - @uptimizr/schema@1.3.0
  - @uptimizr/sdk-core@1.3.0
  - @uptimizr/overlay@0.1.0

## 1.1.0

### Minor Changes

- a58491b: Session replay now renders on Babylon Lite over WebGPU, with the lazy Babylon core fallback (ADR 0056), so every dashboard 3D panel is on Lite. Playback, live follow, the follow camera, labels and loading a `.glb` model behave the same on both engines; a paused replay on Lite stops drawing frames until something changes. `@uptimizr/replay/babylon-lite` gains `loadSceneBackdrop(scene, source, options?)`, the Lite counterpart of the Babylon backdrop loader: it loads a `.glb`/`.gltf` (URL, `File` or bytes) into a Lite scene without taking over its camera or clear color, and `dispose()` removes it.

## 1.0.11

### Patch Changes

- Updated dependencies [c51ab93]
  - @uptimizr/sdk-core@1.2.3

## 1.0.10

### Patch Changes

- aedcae7: `createThreeReplayDriver` now accepts a real `THREE.Scene` for `scene` without a cast. The option was typed with a string index signature, which three's `Scene` doesn't have.

## 1.0.9

### Patch Changes

- Updated dependencies [7c3f420]
  - @uptimizr/sdk-core@1.2.2

## 1.0.8

### Patch Changes

- Updated dependencies [58640a8]
  - @uptimizr/sdk-core@1.2.1

## 1.0.7

### Patch Changes

- Updated dependencies [cd217b8]
  - @uptimizr/sdk-core@1.2.0

## 1.0.6

### Patch Changes

- Updated dependencies [63fd90b]
- Updated dependencies [d49401d]
  - @uptimizr/sdk-core@1.1.4

## 1.0.5

### Patch Changes

- ebc3fd6: Correct the packaged documentation against the code, including that `ENABLE_RAW_SESSION_RETENTION` gates access to raw per-session streams, not their storage.
- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.
- Updated dependencies [e3368b7]
- Updated dependencies [ebc3fd6]
- Updated dependencies [0a45b4c]
  - @uptimizr/sdk-core@1.1.3
  - @uptimizr/schema@1.2.2

## 1.0.4

### Patch Changes

- 1c645d6: Refresh runtime dependencies across the workspace: Zod 4.6.7 (every package that validates at a boundary), Fastify 5.12.7 with `@fastify/cors` 11.3.1, `@fastify/helmet` 13.2.0, `@fastify/rate-limit` 11.2.1 and `@fastify/static` 10.1.6 (collector-server), `@modelcontextprotocol/sdk` 1.32.1 (collector-server, mcp), `@duckdb/node-api` 1.5.6-r.1 (db), `pg` 8.23.1 (db-postgres), `mssql` 12.7.6 (db-mssql), `@clickhouse/client` 1.24.1 (db-clickhouse), and Next.js 16.4.0, React 19.3.0, Babylon.js 9.30.0 and WebLLM 0.2.86 (dashboard). No API or behaviour changes.
- Updated dependencies [1c645d6]
  - @uptimizr/schema@1.2.1
  - @uptimizr/sdk-core@1.1.2

## 1.0.3

### Patch Changes

- 375cb7c: Refresh runtime dependencies across the workspace: Zod 4.6.5 (every package that validates at a boundary), Fastify 5.12.5 and `@fastify/static` 10.1.4 (collector-server), `@duckdb/node-api` 1.5.5-r.5 (db), `mssql` 12.7.2 (db-mssql), and Next.js 16.3.5, Babylon.js 9.27.1 and WebLLM 0.2.85 (dashboard). No API or behaviour changes; `pnpm audit` stays clean.
- Updated dependencies [f5fc7b6]
- Updated dependencies [375cb7c]
- Updated dependencies [395aa36]
- Updated dependencies [e1213c8]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
  - @uptimizr/schema@1.2.0
  - @uptimizr/sdk-core@1.1.1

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

## 0.2.6

### Patch Changes

- 0af8209: Update runtime dependencies: Fastify 5.12.1 and @fastify/helmet 13.1.1 (collector-server), Next.js 16.3.3 and Babylon.js 9.23.0 (dashboard), and Zod 4.5.4 (schema, agent-core, mcp, replay, collector-server). Dev-only dependency bumps across the remaining packages are not released.
- Updated dependencies [0af8209]
  - @uptimizr/schema@0.6.1
  - @uptimizr/sdk-core@0.5.1

## 0.2.5

### Patch Changes

- Updated dependencies [0e8b8a8]
- Updated dependencies [6d883d0]
- Updated dependencies [8041ca2]
  - @uptimizr/schema@0.6.0
  - @uptimizr/sdk-core@0.5.0

## 0.2.4

### Patch Changes

- 59fd29b: docs: refresh package and app READMEs to match current source

  Reconcile every package/app README with the actual code — corrected package/connector
  lists, public APIs and options, CLI flags, env vars, ports, the event catalog, and
  cross-links. Also drop "Google Analytics" references in favor of neutral "web analytics"
  wording. Documentation-only; no runtime behavior changes.

- Updated dependencies [59fd29b]
  - @uptimizr/schema@0.5.1
  - @uptimizr/sdk-core@0.4.1

## 0.2.3

### Patch Changes

- Updated dependencies [e39cbc7]
- Updated dependencies [3c0a20b]
- Updated dependencies [3193a21]
  - @uptimizr/schema@0.5.0
  - @uptimizr/sdk-core@0.4.0

## 0.2.2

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

## 0.2.1

### Patch Changes

- Updated dependencies [fa6c472]
- Updated dependencies [76a8060]
- Updated dependencies [32248e0]
  - @uptimizr/schema@0.3.0
  - @uptimizr/sdk-core@0.2.0

## 0.2.0

### Minor Changes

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
