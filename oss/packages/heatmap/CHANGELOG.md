# @uptimizr/heatmap

## 1.1.2

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/overlay@0.2.2

## 1.1.1

### Patch Changes

- 97c1971: Support right-handed builds of Babylon Lite (the `babylon-lite-rh` bundler condition). The connector recorded them mirrored along Z with the camera looking the wrong way, and replay, overlay and heatmaps assumed a left-handed scene. All four now detect the build and convert. Left-handed builds, the default, behave as before.

  **If your app uses a right-handed build:** update these packages together. Sessions recorded before stay wrong and can't be repaired, so look at dates after the update or use a new scene id. Upload the scene proxy again, and register scene regions again with Z negated (`[minX, minY, -maxZ, maxX, maxY, -minZ]`).

- Updated dependencies [97c1971]
  - @uptimizr/overlay@0.2.1

## 1.1.0

### Minor Changes

- e1cd371: Add `showScreenHeatmap` at `@uptimizr/heatmap/screen`: what visitors clicked, as soft 2D heat over your running scene. It stays on the objects while the camera moves, adds nothing to the scene and works with every engine that has an `@uptimizr/overlay` projector, including three.js. With `kind: "pointer"` it shows screen positions instead, for scenes with a fixed camera. `fetchScreenHeatmap` loads the data alone.

  The package now depends on `@uptimizr/overlay`, and its color ramp comes from there. Exports and colors are unchanged.

### Patch Changes

- Updated dependencies [e1cd371]
- Updated dependencies [7fbb50f]
- Updated dependencies [f088179]
  - @uptimizr/overlay@0.2.0

## 1.0.4

### Patch Changes

- 1a3976f: Draw overlays correctly in right-handed Babylon scenes (`useRightHandedSystem = true`). `showWorldHeatmap`, `showGazeDome`, `showGazeSkydome` and `createBabylonHeatmapDriver` now convert the collector's left-handed data back to the scene's frame. Update together with `@uptimizr/babylon`: data that older versions recorded in a right-handed scene appears mirrored. `showGazeSkydome` also painted the heat in the wrong direction in every scene, upside down and mirrored; it now matches `showGazeDome`.
- 1a3976f: Fix Babylon overlays that were missing or white. `showGazeDome` and `showWorldHeatmap` disappeared whenever the world origin was outside the camera's view, and `showGazeSkydome` was washed out to white instead of showing the heat colors.

## 1.0.3

### Patch Changes

- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.

## 1.0.2

### Patch Changes

- 4a1d9c3: Refresh runtime dependencies: `@fastify/static` 10.1.8 and `@modelcontextprotocol/sdk` 1.32.2 (collector-server, mcp), `mssql` 12.7.13 (db-mssql), and Next.js 16.4.3, React 19.3.1, Babylon.js 9.33.1 and WebLLM 0.2.87 (dashboard). The Babylon Lite heatmap driver now shows and hides its voxel mesh with `setMeshVisible()` instead of writing `mesh.visible`, which Babylon Lite 1.37 made read-only. `setMeshVisible()` also invalidates Lite's cached render bundles, which a plain field write never did. It has been exported since Lite 1.0.1, so the `^1.0.1` peer range is unchanged.

## 1.0.1

### Patch Changes

- 3c3ee66: Make the package scripts cross-platform so a fresh Windows checkout can build. `clean` now uses `rimraf` instead of `rm -rf`, and the dashboard's `build`/`build:static`/`prepack`/`start` no longer rely on a POSIX `VAR=value` prefix. No runtime or published-output change.

## 1.0.0

### Major Changes

- 9dd78e8: Uptimizr 1.0.0 — first stable release. Every package moves to 1.0.0 together; from here on the public API, the versioned event schema, and the collector's HTTP API follow semantic versioning (a breaking change is a major). Highlights since the public beta: six stable live-JS connectors (Babylon.js, Babylon Lite, three.js, react-three-fiber, PlayCanvas, A-Frame/WebXR) with per-engine capture parity and end-to-end coverage; WebXR in-scene hit resolution; three optional multi-writer stores (ClickHouse, PostgreSQL, SQL Server) behind the same `CollectorStore` contract with cross-engine parity tests; the in-browser analytics assistant with a local (WebLLM) or hosted model, tool-calling over the read-only analytics catalog, and streamed replies; and the MCP server for desktop AI clients. No wire-format or API changes are bundled with this bump — it marks the point where they become breaking.

## 0.1.3

### Patch Changes

- 59fd29b: docs: refresh package and app READMEs to match current source

  Reconcile every package/app README with the actual code — corrected package/connector
  lists, public APIs and options, CLI flags, env vars, ports, the event catalog, and
  cross-links. Also drop "Google Analytics" references in favor of neutral "web analytics"
  wording. Documentation-only; no runtime behavior changes.

## 0.1.2

### Patch Changes

- d71b284: Roll up the open Dependabot updates into a single dependency bump. Refresh
  engine peers and tooling (Babylon.js 9.14, Babylon Lite 1.6, three.js 0.185,
  PlayCanvas 2.20, @clickhouse/client 1.22, fastify-type-provider-zod 7,
  fastify 5.9, astro 7, @types/node 26, plus the minor/patch group and CI
  actions). No public API changes. Babylon Lite 1.6 reads WebGPU bitmask
  globals at import time, so the lite connector's vitest run now stubs those
  globals via a setup file.

## 0.1.1

### Patch Changes

- df5b66b: chore: point each package's npm `homepage` at its specific docs page (instead of the GitHub tree URL) and add an `author` field across the public manifests.

## 0.1.0

### Minor Changes

- b2b7b44: Initial public release of Uptimizr — open-source, privacy-first analytics for 3D scenes.

  This first `0.1.0` ships the full open-source data collector: the `@uptimizr/schema` event
  contracts, the `@uptimizr/sdk-core` runtime, engine connectors (`@uptimizr/babylon`,
  `@uptimizr/babylon-lite`, `@uptimizr/three`, `@uptimizr/r3f`, `@uptimizr/aframe`,
  `@uptimizr/playcanvas`, `@uptimizr/react`), session `@uptimizr/replay`, the `@uptimizr/heatmap`
  renderer, the embedded-store `@uptimizr/db` layer, the `@uptimizr/mcp` server, and the
  `@uptimizr/collector-server` ingestion/query API plus the `@uptimizr/dashboard`.
