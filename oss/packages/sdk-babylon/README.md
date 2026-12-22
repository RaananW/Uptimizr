# @uptimizr/babylon

> Uptimizr: analytics for 3D scenes on the web, like web analytics but for 3D applications.
>
> [Live demo](https://demo.uptimizr.com) · [Docs](https://www.uptimizr.com/docs/connectors/babylon/) · [GitHub](https://github.com/RaananW/Uptimizr)

The Babylon.js connector for Uptimizr. It registers as an
[`@uptimizr/sdk-core`](../sdk-core) **collector** and captures:

- **camera pose** (position + forward direction) → view-direction heatmap
- **pointer move / click / button transitions** (normalized screen + optional raycast hit) → screen heatmaps
- **camera gestures** → navigation-intent analytics
- **mesh picks** → object-engagement analytics
- **FPS** and compile stalls → performance
- **mesh visibility / hover dwell / gaze / resource samples / node transforms** (opt-in) → attention, footprint, and replay fidelity

`@babylonjs/core` is a **peer dependency**: the connector reads from the host
application's Babylon instance and never bundles or mutates the scene. It tears down
all observers and timers on stop.

## Install

```bash
npm install @uptimizr/babylon @babylonjs/core
```

`@babylonjs/core` is a **peer dependency** — the connector reads your existing
Babylon instance and never bundles its own.

## Usage

The quickest integration is a single call:

```ts
import { trackScene } from "@uptimizr/babylon";

const client = trackScene(scene, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});

// ... later, on teardown
await client.stop("manual");
```

`trackScene` creates the client, registers the collector, reads device/GPU caps,
and starts the session. It returns the [`@uptimizr/sdk-core`](../sdk-core)
`UptimizrClient`, so you can read `client.sessionId`, emit custom events, or stop it.

### Advanced: wire it up yourself

For a custom transport, a `beforeSend` hook, or registering multiple collectors,
compose the pieces directly:

```ts
import { UptimizrClient } from "@uptimizr/sdk-core";
import { babylonCollector, readDeviceCaps } from "@uptimizr/babylon";

const client = new UptimizrClient({
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});

client.use(babylonCollector({ scene }));

// device/GPU caps ride along on session_start
client.start({ device: readDeviceCaps(scene) });

// ... later, on teardown
client.stop("manual");
```

### Options

`trackScene` exposes the one-call project/endpoint, sampling, capture, `meshVisibility`, `gaze`, `keyBindings`, and `actors` options. Use `babylonCollector` directly for collector-only tuning such as `hoverDwell`, `resourceSample`, or `cameraGestureSensitivity`:

```ts
babylonCollector({
  scene,
  sampleCameraMs: 1000, // camera-pose sampling interval
  samplePerfMs: 2000, // FPS sampling interval
  pointerMoveThrottleMs: 250, // min gap between pointer_move samples
  capture: {
    camera: true,
    pointerMove: true,
    clicks: true,
    buttons: true,
    cameraGesture: true,
    meshPicks: true,
    perf: true,
  },
});
```

### Capture fidelity

The `sampling` profile sets the per-channel fidelity dial in **Hz** (`0` = off,
`"frame"` = every render tick). It governs continuous channels only — camera pose,
pointer move, and perf; discrete events (clicks, picks, scene changes, custom) are
always captured. An explicit channel overrides the matching `*Ms` knob above; there
is no enforced ceiling, so higher fidelity costs storage/ingest.

```ts
babylonCollector({
  scene,
  sampling: { camera: 10, pointerMove: 60, perf: 0.5 }, // 10 Hz pose, 60 Hz pointer
});
```

### Input source

Pointer and mesh events carry the originating input `source` — `mouse`, `touch`,
or `pen` — derived from the browser `pointerType` Babylon forwards. No extra wiring
is needed; a finger tap and a stylus click are distinguishable downstream (the
pointer/world heatmap query endpoints accept a `source` filter). Unknown pointer
types map to `other`, and the field is omitted when the source is unknown.

### Right-handed scenes

World-space data is sent in the canonical frame (left-handed, y-up). In a scene with
`useRightHandedSystem = true` the connector converts it, reading the setting for every
sample. `babylonArPlacementCollector` needs the `scene` option for that. Sessions from
versions before 1.2.0 hold raw right-handed values: see
[what to do with them](https://www.uptimizr.com/docs/connectors/babylon/#right-handed-data-from-before-120).

### Pointer lock (ADR 0034)

When the rendering canvas holds the browser pointer lock (`engine.enterPointerlock()`,
first-person/FPS navigation), the OS cursor is hidden and `scene.pointerX/Y` freeze
at the lock point. The connector detects this and reports `pointer_move` /
`pointer_down` / `pointer_up` / `pointer_click` from the viewport centre
(`screen = [0.5, 0.5]`), re-picking at the render-target centre (`scene.pick(width/2,
height/2)`) — the crosshair the visitor actually aims with. The 2D pointer heatmap
therefore clusters at the centre for locked scenes; read the cursor-independent
gaze/floor-plan heatmaps and trajectories instead. Cursor (orbit/viewer) scenes are
unaffected. Pointer moves reuse one centre pick per rendered frame.

### Pointer-move picking and hover dwell

On a pointer move the connector does **not** read Babylon's lazy `PointerInfo.pickInfo`:
reading it is what makes Babylon pick, and that pick only admits meshes with
`enablePointerMoveEvents`, an action manager, or `scene.constantlyUpdateMeshUnderPointer`.
Instead the connector runs its own read-only `scene.pick` over the meshes a click can pick
(pickable, visible and enabled, or your `scene.pointerDownPredicate`), and only when the move
is recorded:

- a `pointer_move` that the throttle drops costs no pick; one that is emitted carries
  `hitMesh` / `hitPoint` for ordinary meshes;
- with `capture.hoverDwell` on, hover picks run at most once per `hoverDwell.pickIntervalMs`
  (default `100`), plus once on the next frame after the pointer comes to rest.

The connector never sets `pointerMovePredicate`, `constantlyUpdateMeshUnderPointer` or
`enablePointerMoveEvents`, so your scene's own picking and cursor behaviour are unchanged.

```ts
babylonCollector({
  scene,
  capture: { hoverDwell: true },
  hoverDwell: { minDwellMs: 500, pickIntervalMs: 100 },
});
```

### Capability changes (`capability_change`, #49)

Backend fallbacks and fidelity changes — a WebGPU→WebGL2 downgrade, a quality/LOD
auto-downgrade, or a re-init after a lost device — are **app/engine decisions with
no reliable runtime hook**, so the connector does **not** auto-capture them. Report
them from your app with the engine-neutral
`client.reportCapabilityChange({ kind, from?, to?, reason? })` (sdk-core); `kind`
is one of `graphics-backend` / `quality` / `device-recovery` / `feature` / `other`.
The raw GPU lifecycle (`context_lost` / `context_restored`) is still captured by the
connector — `capability_change` is the higher-level companion that explains
perf/visual-fidelity variance across the user base.

```ts
// e.g. after Babylon's WebGPU engine init throws and you fall back:
client.reportCapabilityChange({ kind: "graphics-backend", from: "webgpu", to: "webgl2" });
```

### Engine diagnostics: WebGPU `device.lost`, shader-compile failures, sampled `gl.getError()` (`graphics_diagnostic`)

When the client is created with `captureGraphicsDiagnostics: true` (off by default),
the connector wires three GPU-health signals into `graphics_diagnostic`:

- **WebGPU `device.lost`** → `category: "device-lost"`, `backend: "webgpu"`. `info` for a
  requested loss (`reason: "destroyed"`), `fatal` otherwise. WebGL is a no-op (its interruption
  is the always-on `context_lost`).
- **Shader compile/link failures** → `category: "shader-compile"`, `error`. WebGL info logs on
  failure; WebGPU shader-module compilation info. **Source redaction:** the info log can embed
  shader source, so raw source is stripped unless you also set `captureShaderSource: true` (off by
  default — shader source is application IP).
- **Sampled WebGL `gl.getError()`** → `category: "validation"` as a low-rate rollup (`count`).
  Never per-frame (a sync GPU stall); no-op on WebGPU.

All `message`/`code` text is length-capped and passes through `beforeSend` for redaction; this stays
opt-in and engine-parity with the three connector.

```ts
const client = new UptimizrClient({ projectId, endpoint, captureGraphicsDiagnostics: true });
// To include raw shader source (IP-sensitive), also set captureShaderSource: true.
```

### Engine diagnostics: context-creation failure (`graphics_diagnostic`, #18)

Also gated by `captureGraphicsDiagnostics`, the connector checks at init whether the
Babylon engine obtained a usable backend. If no WebGL context could be created, it emits
**one** `graphics_diagnostic` with `category: "context-loss"`, `severity: "fatal"`, and
`backend: "unknown"` (a failed context exposes nothing to introspect). It fires before the
first flush, but is queued in order after `session_start` so it always lands.

## Standalone bundle (drop into the Babylon Playground)

Because every `@babylonjs/core` import in this package is a **type-only** import,
the compiled connector has **zero runtime dependency on Babylon** — it reads the
scene by duck typing. That makes it safe to async-load into a page that already
has its own Babylon instance, such as the official
[Babylon.js Playground](https://playground.babylonjs.com).

`pnpm --filter @uptimizr/babylon build` emits a single self-contained ESM file at
`dist/uptimizr-babylon.js` (sdk-core, schema, and Zod inlined; `@babylonjs/core`
left external but never referenced at runtime). Host it anywhere that serves it
over **HTTPS** with permissive CORS (`Access-Control-Allow-Origin: *`), then:

```js
// In a Babylon Playground, after you have a `scene`:
const { trackScene } = await import("https://your-host.example.com/uptimizr-babylon.js");

trackScene(scene, {
  projectId: "your-project",
  endpoint: "https://collect.example.com", // must also be HTTPS (no mixed content)
  sampling: { camera: 10, pointerMove: 60 },
});
```

Two requirements for the round trip to work from a third-party origin:

- The collector must allow the page's origin via `COLLECTOR_CORS_ORIGINS` (e.g.
  add `https://playground.babylonjs.com`).
- Both the bundle URL and the collector endpoint must be **HTTPS** — a
  `http://localhost` endpoint is blocked as mixed content. Use a tunnel
  (cloudflared/ngrok) or a deployed collector.

## Adding another engine

This package is the reference connector. To support another 3D engine, create a sibling
package (e.g. `@uptimizr/three`) that depends only on `@uptimizr/sdk-core` and
`@uptimizr/schema`, and export a `Collector` the same way. See `.github/skills/add-connector`.

## Develop

```bash
pnpm --filter @uptimizr/babylon build
pnpm --filter @uptimizr/babylon typecheck
pnpm --filter @uptimizr/babylon test
```

## License

[Apache-2.0](./LICENSE) © Uptimizr.
