---
title: Babylon Lite analytics
description: Add heatmaps, mesh tracking, real-user FPS and session replay to a Babylon Lite scene with the @uptimizr/babylon-lite connector.
lastUpdated: 2026-12-27
---

The **Babylon Lite** connector. Babylon Lite is a functional / data-oriented, WebGPU-only Babylon
engine — no classes, no scene observables. Because the app owns the canvas and drives the render
loop, this connector mirrors the three.js adapter's shape: pass the scene, camera, and canvas
explicitly.

`@babylonjs/lite` is an optional peer dependency — the connector reads your existing instance and
never bundles its own.

## Install

```bash
npm install @uptimizr/babylon-lite @babylonjs/lite
```

## Usage

```ts
import {
  createEngine,
  createSceneContext,
  createArcRotateCamera,
  attachControl,
} from "@babylonjs/lite";
import { trackScene } from "@uptimizr/babylon-lite";

const engine = await createEngine(canvas);
const scene = createSceneContext(engine);
const camera = createArcRotateCamera(-Math.PI / 2, Math.PI / 2.5, 16, { x: 0, y: 1, z: 0 });
attachControl(camera, canvas, scene);

// The app owns the canvas and render loop, so pass scene + camera + canvas explicitly.
const client = trackScene(scene, camera, canvas, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});

// later, on teardown
await client.stop("manual");
```

`trackScene` returns the `@uptimizr/sdk-core` `UptimizrClient`. Read `client.sessionId`, emit custom
events with `client.track(...)`, or stop the session early.

`trackSceneAsync(scene, camera, canvas, options)` is the same call, awaited. It resolves the real
WebGPU backend (Metal/D3D12/Vulkan) with `readGraphicsAsync()` before `session_start`, and falls
back to the `webgpu`/`wgsl` baseline on failure:

```ts
import { trackSceneAsync } from "@uptimizr/babylon-lite";

const client = await trackSceneAsync(scene, camera, canvas, { projectId, endpoint });
```

## Coordinate frame & graphics

Babylon Lite is **left-handed, y-up, unit-scale 1** by default, the same as Uptimizr's canonical wire
frame, so its coordinates are sent as they are. It is **WebGPU-only**, so `graphics.api` is always `webgpu` and the shading language is `wgsl`.

### Right-handed builds

Babylon Lite is right-handed when you bundle your app with its
[`babylon-lite-rh` condition](https://doc.babylonjs.com/lite/07-right-handed-system). The connector notices
this by itself and converts every world-space value, so there is nothing to set.
`connector.coordinateSystem` on `session_start` then says `"right"`, which is your engine's frame and not
that of the data. [Scene regions](/docs/guides/multi-scene/#naming-places-inside-a-scene-regions) are boxes in
the left-handed frame: turn a box from your scene into `[minX, minY, -maxZ, maxX, maxY, -minZ]`.

`@uptimizr/babylon-lite` versions before 1.1.1 recorded such apps wrongly: positions were mirrored along Z,
and the camera looked the wrong way. Stored sessions can't be repaired, because nothing in them tells a
right-handed build from a left-handed one. After you update:

- Update `@uptimizr/replay`, `@uptimizr/overlay` and `@uptimizr/heatmap` at the same time, if you use them.
  Older versions show the new data mirrored in your scene.
- Look at dates after the update, or send new data under a new [scene id](/docs/guides/multi-scene/).
- Upload your scene proxy again, if you use one, and register your regions again.

Left-handed builds, the default, were never affected.

## Capture

The Lite connector captures camera pose (`camera_sample`), pointer move/click and buttons,
camera gestures, mesh picks via GPU picking (`mesh_interaction`), and frame perf. Opt-in:
`capture.meshVisibility`, `capture.hoverDwell`, `capture.resourceSample` and `capture.gaze`. It has
no named-bone API, so scene-actor capture is Tier 1 (node/root transforms) only. Frame perf carries
FPS without percentiles or long-frame counts, and there is no `keyBindings` or `capture.contextLoss`.

Each `camera_sample` also carries the vertical `fov` (in radians) and the `aspect` ratio.
[Replay overlays](/docs/guides/replay/) use `aspect` to place the visitor's cursor correctly in a viewport of
another shape.

A press and release within 10 CSS px is a click; a release further away ends an orbit or pan
drag, so it records no `pointer_click` or mesh pick. The drag is still captured as a
`camera_gesture`. This matches Babylon's `Scene.DragMovementThreshold`.

Hover dwell is tracked from pointer-move picks, which follow the pointer-move throttle. A move
the throttle drops is picked once at the end of the throttle window, so a pointer that comes to rest
on a mesh, or leaves one, is always resolved. A press or click settles a move that is still waiting,
so a mesh clicked right after the pointer reaches it is not reported as hesitation. Each episode is
timed from the move itself.

If a GPU pick fails, for example because the device was lost, the click or move is still sent with its
screen position, but without a mesh or a hit point. Such a click counts as a dead click, which also lowers
the scene health score. A hover is left out when a failed pick makes its length uncertain, or when a press or
click during it could not be picked. The first failure after each start is logged as a console warning, with
the error, so check the console if clicks arrive without a mesh, above all when you pass your own `picker`.

## Replay and heatmaps in your own scene

- [Session replay](/docs/guides/replay/) plays a visitor's session in your scene, also while it is live, with
  `replaySession` from `@uptimizr/replay/babylon-lite`.
- [Heatmap over the scene](/docs/guides/overlays/#heatmap-over-the-scene) shows what visitors clicked, with
  `createBabylonLiteProjector` from `@uptimizr/overlay/babylon-lite`.

## Lite-specific options

| Option           | Accepted by                   | Default          | Effect                                                                                  |
| ---------------- | ----------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| `pickPixelRatio` | `trackScene`, `liteCollector` | `1`              | Multiplies the CSS-pixel coordinates given to your own `picker`. No effect without one. |
| `picker`         | `trackScene`, `liteCollector` | GPU picker       | Override the async probe, a `LitePickProbe`.                                            |
| `graphics`       | `trackScene`                  | sync baseline    | Pre-resolved `Graphics` block, e.g. `await readGraphicsAsync()`.                        |
| `connector`      | `trackScene`                  | `babylon-lite`   | Override the provenance `{ name?, version? }`.                                          |
| `frameHook`      | `liteCollector`               | `onBeforeRender` | Override the per-frame hook registration, `(scene, cb) => void`.                        |

`createScenePicker(scene)` returns the default `LitePickProbe`: `pick(pixelX, pixelY)` resolves to
`{ point, mesh }` or `undefined`, and `dispose()` releases the GPU picker.

For finer control, register `liteCollector` with an sdk-core `UptimizrClient` via `client.use(...)`
— see [sdk-core (advanced)](/docs/connectors/sdk-core/). It is also where the `meshVisibility`,
`hoverDwell` and `resourceSample` options objects go; `trackScene` does not accept them.
