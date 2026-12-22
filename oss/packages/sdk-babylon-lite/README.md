# @uptimizr/babylon-lite

> Uptimizr: analytics for 3D scenes on the web, like web analytics but for 3D applications.
>
> [Live demo](https://demo.uptimizr.com) · [Docs](https://www.uptimizr.com/docs/connectors/babylon-lite/) · [GitHub](https://github.com/RaananW/Uptimizr)

The **Babylon Lite** (`@babylonjs/lite`) connector for [Uptimizr](../../../README.md) — captures
camera pose, pointer/click/button heatmap input, mesh picks, camera gestures, frame performance,
and opt-in attention/footprint/replay channels from a Babylon Lite scene and ships them to an
Uptimizr collector.

Babylon Lite is a brand-new **functional / data-oriented, WebGPU** Babylon engine — a different
paradigm from `@babylonjs/core` (no classes, no scene observables; free functions operate on
context structs). This connector therefore mirrors the **three.js** adapter's shape (the app owns
the canvas + DOM input and picking is explicit), not the class-based `@uptimizr/babylon` adapter.

`@babylonjs/lite` is an **optional peer dependency** — the connector reads from the host page's
Lite instance and never bundles its own.

> Note on licensing: `@babylonjs/lite`'s npm metadata omits/mislabels its license; the package is
> in fact **Apache-2.0** (same as the rest of Babylon.js).

## Install

```bash
npm install @uptimizr/babylon-lite @babylonjs/lite
```

`@babylonjs/lite` is an **optional peer dependency** — the connector reads your
existing Babylon Lite instance and never bundles its own.

## Quick start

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

// The app owns the canvas and drives the render loop, so pass scene + camera + canvas explicitly.
const client = trackScene(scene, camera, canvas, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});

// ... later
await client.stop("manual");
```

For finer control, register `liteCollector` with an sdk-core `UptimizrClient` via `client.use(...)`.
Use `trackSceneAsync` (or pass `graphics: await readGraphicsAsync()`) when you want the real
WebGPU backend resolved before `session_start`.

## What it captures

| Channel      | Schema event                        | Source                                                                                                                             |
| ------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Camera pose  | `camera_sample`                     | `camera.worldMatrix` (position `[12,13,14]`, forward `[8,9,10]`), `camera.fov`, the `aspect` ratio; `target` for `ArcRotateCamera` |
| Frame perf   | `frame_perf`                        | FPS derived from the `deltaMs` Lite passes to `onBeforeRender`                                                                     |
| Pointer move | `pointer_move`                      | DOM `pointermove` on the host canvas (throttled) + async GPU pick                                                                  |
| Clicks       | `pointer_click`                     | DOM `click` + async GPU pick                                                                                                       |
| Buttons      | `pointer_down` / `pointer_up`       | DOM `pointerdown` / `pointerup` (screen + button)                                                                                  |
| Camera moves | `camera_gesture`                    | Pointer down/up camera-pose diff                                                                                                   |
| Mesh picks   | `mesh_interaction` (`kind: "pick"`) | `createGpuPicker` + `pickAsync` on click                                                                                           |
| Visibility   | `mesh_visibility` (opt-in)          | `scene.meshes` bounds + Lite view-projection matrix                                                                                |
| Hover dwell  | `hover_dwell` (opt-in)              | Throttled pointer hover + async GPU pick                                                                                           |
| Gaze         | `camera_sample.hitPoint` (opt-in)   | Async GPU pick at the screen centre                                                                                                |
| Resources    | `resource_sample` (opt-in)          | JS heap size when the browser exposes it                                                                                           |
| Actors       | `node_transform` (opt-in)           | Declared `actors` sampled via `sampling.nodes`                                                                                     |

### Coordinate frame

Babylon Lite is **left-handed, y-up, unit-scale 1**, the same as Uptimizr's canonical wire frame. If your
app is bundled right-handed, with Lite's `babylon-lite-rh` condition, the connector notices and converts
all world-space data. `connector.coordinateSystem` records the engine's own frame. Versions before 1.1.1
recorded right-handed builds mirrored; see
[right-handed builds](https://www.uptimizr.com/docs/connectors/babylon-lite/#right-handed-builds).

### Graphics

Babylon Lite is **WebGPU-only**, so `graphics.api` is always `webgpu` and `shadingLanguage` is
`wgsl`. The synchronous `trackScene` path leaves the real backend (Metal/D3D12/Vulkan) unset;
`trackSceneAsync` / `readGraphicsAsync` resolve it best-effort via an async adapter round-trip.

## Privacy & lifecycle

No cookies, no persistent client IDs. `stop()` clears every timer, detaches all DOM listeners, sets
a `disposed` flag (so the `onBeforeRender` callback no-ops and late `pickAsync` resolutions are
dropped), and disposes the GPU picker the connector created.

## Notes / limitations

- **Async picking:** Lite picking is GPU-based and async, so pointer hit resolution is asynchronous.
  Button transitions (`pointer_down`/`pointer_up`) emit screen + button only (no pick) to bound the
  number of GPU readbacks.
- **Pixel ratio:** picks work at any device pixel ratio without a setting. `pickPixelRatio` is only for a
  `picker` of your own that takes canvas pixels.
- Channels Lite doesn't expose (synchronous device caps, WebGL context-loss DOM events) are omitted
  rather than fabricated.

## License

[Apache-2.0](./LICENSE) © Uptimizr.
