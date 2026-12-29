# @uptimizr/godot

## 0.3.11

### Patch Changes

- Updated dependencies [4b8af9f]
- Updated dependencies [cd7d961]
  - @uptimizr/sdk-core@1.6.0
  - @uptimizr/schema@1.4.0
  - @uptimizr/web-export@0.3.11

## 0.3.10

### Patch Changes

- Updated dependencies [1027d77]
- Updated dependencies [ad093d8]
- Updated dependencies [81cd55b]
- Updated dependencies [211b237]
- Updated dependencies [3589a6e]
  - @uptimizr/sdk-core@1.5.0
  - @uptimizr/web-export@0.3.10

## 0.3.9

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/schema@1.3.2
  - @uptimizr/sdk-core@1.4.1
  - @uptimizr/web-export@0.3.9

## 0.3.8

### Patch Changes

- Updated dependencies [b6aaa20]
- Updated dependencies [e300b9c]
- Updated dependencies [3ecd94d]
  - @uptimizr/sdk-core@1.4.0
  - @uptimizr/web-export@0.3.8

## 0.3.7

### Patch Changes

- a00f8ce: Make the bundles for pages without a build step much smaller. They contained every translation of Zod's error
  messages. The connector bundles shrink from about 500 KB to 150 KB (48 KB gzipped), and the replay bundle from
  549 KB to 231 KB. If you bundle Uptimizr with esbuild yourself, your app gets smaller too.
- Updated dependencies [a00f8ce]
  - @uptimizr/schema@1.3.1
  - @uptimizr/sdk-core@1.3.1
  - @uptimizr/web-export@0.3.7

## 0.3.6

### Patch Changes

- Updated dependencies [1a3976f]
- Updated dependencies [fe272ed]
  - @uptimizr/schema@1.3.0
  - @uptimizr/sdk-core@1.3.0
  - @uptimizr/web-export@0.3.6

## 0.3.5

### Patch Changes

- Updated dependencies [c51ab93]
  - @uptimizr/sdk-core@1.2.3
  - @uptimizr/web-export@0.3.5

## 0.3.4

### Patch Changes

- Updated dependencies [7c3f420]
  - @uptimizr/sdk-core@1.2.2
  - @uptimizr/web-export@0.3.4

## 0.3.3

### Patch Changes

- Updated dependencies [58640a8]
  - @uptimizr/sdk-core@1.2.1
  - @uptimizr/web-export@0.3.3

## 0.3.2

### Patch Changes

- Updated dependencies [cd217b8]
  - @uptimizr/sdk-core@1.2.0
  - @uptimizr/web-export@0.3.2

## 0.3.1

### Patch Changes

- Updated dependencies [63fd90b]
- Updated dependencies [d49401d]
  - @uptimizr/sdk-core@1.1.4
  - @uptimizr/web-export@0.3.1

## 0.3.0

### Minor Changes

- 6bf2cc8: `runtime_error` capture on web exports is now off by default, as ADR 0013 requires, because error text can carry PII. Opt in with `capture: { errors: true }`. Capture now de-duplicates consecutive identical errors and stops at 50 per session, and `trackWebExport`, `trackUnity`, `trackGodot` and `trackUnreal` accept `beforeSend` for redaction.

### Patch Changes

- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.
- Updated dependencies [e3368b7]
- Updated dependencies [ebc3fd6]
- Updated dependencies [6bf2cc8]
- Updated dependencies [0a45b4c]
  - @uptimizr/sdk-core@1.1.3
  - @uptimizr/schema@1.2.2
  - @uptimizr/web-export@0.3.0

## 0.2.5

### Patch Changes

- Updated dependencies [1c645d6]
  - @uptimizr/schema@1.2.1
  - @uptimizr/sdk-core@1.1.2
  - @uptimizr/web-export@0.2.5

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
  - @uptimizr/web-export@0.2.4

## 0.2.3

### Patch Changes

- 1123bfe: Ship AGENTS.md and llms.txt in the tarball (ADR 0017)
- Updated dependencies [1123bfe]
  - @uptimizr/web-export@0.2.3

## 0.2.2

### Patch Changes

- Updated dependencies [2f1a753]
  - @uptimizr/sdk-core@1.1.0
  - @uptimizr/schema@1.1.0
  - @uptimizr/web-export@0.2.2

## 0.2.1

### Patch Changes

- 7b1a9dc: Fix the engine round-trip harness on Windows, where it could not start at all. The
  playground's Vite dev server watched `e2e/.tmp/`, which holds the harness DuckDB store;
  DuckDB keeps an exclusive lock on that file for the length of a run and Windows raises
  `EBUSY` when watching a locked file, so the server died on boot and every e2e spec
  failed. Separately, `serveUnityBuild` rejected path traversal by testing for a
  `distDir + "/"` prefix, which never matches the backslash paths `resolve` returns on
  Windows — so every Unity build asset returned 403 — and `.prettierignore` did not cover
  Unity's generated `Library/`, `Temp/`, `Obj/` and `Logs/`, so building the sample project
  broke `format:check`. Harness only — no change to either published connector.
- 7b1a9dc: Let the Godot web-export tooling run off Linux. `pnpm godot:fetch` threw outright on any
  other platform and looked for Godot's data directory at `~/.local/share/godot`, so the
  connector's real-engine verification was Linux-only. It now resolves the `win64` /
  `windows_arm64` release assets and uses each platform's real Godot data directory
  (`%APPDATA%\Godot` on Windows, `~/Library/Application Support/Godot` on macOS), which is
  also where the editor looks for the export templates it installs. macOS ships a `.app`
  bundle rather than a bare binary, so `GODOT_BIN` remains the route there, now with an
  error message that says so. The template range-fetch was already host-independent.
  Tooling only — no change to the published connector code.
- 3c3ee66: Make the package scripts cross-platform so a fresh Windows checkout can build. `clean` now uses `rimraf` instead of `rm -rf`, and the dashboard's `build`/`build:static`/`prepack`/`start` no longer rely on a POSIX `VAR=value` prefix. No runtime or published-output change.
- Updated dependencies [3c3ee66]
  - @uptimizr/schema@1.0.1
  - @uptimizr/sdk-core@1.0.1
  - @uptimizr/web-export@0.2.1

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

- 99db045: Ship the Godot 4 engine-side bridge as a copy-in asset, unlocking the connector's bridged
  tier (ADR 0045, #113). Adds working `bridge/UptimizrGodot.gd` (GDScript) and
  `bridge/UptimizrGodot.cs` (C#) autoloads that use `JavaScriptBridge` to read the active
  `Camera3D` world pose (forward `-basis.z`, up `basis.y`, fov in radians), FPS, left-click
  raycast picks (named collider + world hit point), and an opt-in scene proxy, then push them
  over `window.__uptimizr_godot__`. The shim asserts the bridge protocol version, guards on
  `OS.has_feature("web")` (no-op off the Web export), pushes world-space values in Godot's
  native right-handed/y-up/meters frame (the connector negates Z), and stays privacy-safe
  (ADR 0003): only poses, FPS, and developer-named objects — no invented IDs, no raw input.
  The public TypeScript surface is unchanged; the JS-only tier still works with no engine code.
- 99db045: Fix `bridge/UptimizrGodot.gd` failing to compile under Godot 4's default warning settings:
  `JavaScriptBridge.create_object(...)` is vararg, so `var nodes := ...` inferred `Variant` and
  tripped `inference_on_variant` (an error by default), which made the autoload silently never
  load — the bridged tier then captured nothing. The two declarations now carry an explicit
  `JavaScriptObject` type. Caught by the new automated proof of the bridged tier (#252): a
  headless Godot 4.7.2 Web export of the reference sample project
  (`examples/godot-web-export`) driven by Playwright, which asserts `camera_sample`,
  `mesh_interaction`, `frame_perf`, and the scene proxy reach the collector with Godot's
  right-handed frame normalized. The README now states the tier's verification status and
  points at the sample as the reference integration.
- Updated dependencies [4c5f44f]
- Updated dependencies [9dd78e8]
- Updated dependencies [28e5af5]
  - @uptimizr/sdk-core@1.0.0
  - @uptimizr/schema@1.0.0
  - @uptimizr/web-export@0.2.0
