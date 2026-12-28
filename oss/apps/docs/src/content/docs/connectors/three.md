---
title: three.js analytics
description: Add heatmaps, object click tracking, real-user FPS and session replay to a three.js scene with the @uptimizr/three connector.
lastUpdated: 2026-12-28
---

The three.js connector. `three` is a peer dependency — the connector reads your existing three.js
instance and never bundles or mutates it.

New to analytics in three.js? Start with
[the complete guide to analytics for three.js apps](/docs/learn/threejs-analytics/) for what to
measure, and [heatmaps for three.js scenes](/docs/learn/threejs-heatmaps/) for reading the results.
This page is the reference for every option.

## Install

```bash
npm install @uptimizr/three three
```

## Usage

Because three.js has no `scene.activeCamera` and the connector reads FPS and the canvas from the
renderer, `camera` and `renderer` are explicit arguments:

```ts
import { trackScene } from "@uptimizr/three";

const client = trackScene(scene, camera, renderer, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});

// later, on teardown
await client.stop("manual");
```

`trackScene` creates the client, registers the collector, reads device/GPU caps, and starts the
session. It returns the `@uptimizr/sdk-core` `UptimizrClient`, so you can read `client.sessionId`,
emit custom events, or stop it.

## WebGPU

`renderer` can be a `WebGLRenderer` or a `WebGPURenderer`, passed the same way:

```ts
import { WebGPURenderer } from "three/webgpu";
import { trackScene } from "@uptimizr/three";

const renderer = new WebGPURenderer({ antialias: true });
await renderer.init();

const client = trackScene(scene, camera, renderer, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});
```

The session reports `webgpu` as its graphics API and `wgsl` as its shading language, and the
connector reports WebGPU device loss as a `graphics_diagnostic`. The parameter type is
`ThreeRenderer`, a structural type both renderers satisfy, so no cast is needed. Older releases
typed `renderer` as `WebGLRenderer`; on those, pass a `WebGPURenderer` as
`renderer as unknown as WebGLRenderer`.

## Coordinate frame

World-space data is normalized from three's native **right-handed, y-up** frame to the canonical
wire frame (**left-handed, y-up**) at the emission boundary. The session is attributed to the
`three` connector and records three's native frame in `connector.coordinateSystem`.

## Capture

Captures camera pose → view-direction heatmap, pointer move/click (with optional raycast hit) →
screen heatmaps, mesh picks → object engagement, and FPS → performance. Opt-in: mesh visibility,
hover dwell, resource sample, and gaze. Frame perf carries FPS without percentiles or long-frame
counts.

For a `PerspectiveCamera`, each `camera_sample` also carries the vertical `fov` (in radians) and the
`aspect` ratio. [Replay overlays](/docs/guides/replay/) use `aspect` to place the visitor's cursor
correctly in a viewport of another shape.

A press and release within 10 CSS px is a click; a release further away ends an orbit or pan
drag (`OrbitControls` and the like), so it records no `pointer_click` or mesh pick. The drag is still captured as a
`camera_gesture`. This matches Babylon's `Scene.DragMovementThreshold`.

## First-person scenes (pointer lock)

When the canvas holds the browser [Pointer Lock](https://developer.mozilla.org/docs/Web/API/Pointer_Lock_API)
(e.g. `PointerLockControls`, first-person/FPS navigation), the OS cursor is hidden and the aim point
is the fixed crosshair at the viewport centre. The connector detects pointer lock and reports
pointer/click events from screen centre (`screen = [0.5, 0.5]`), raycasting from the centre — so the
2D pointer heatmap clusters at the centre for locked scenes. Read the cursor-independent gaze /
floor-plan heatmaps instead; cursor (orbit/viewer) scenes are unaffected.
See [Concepts → pointer lock](/docs/concepts/) (ADR 0034).

## WebXR

`trackScene` registers the WebXR collector **by default**. It costs two event listeners while idle
and attaches when `renderer.xr` enters an immersive session, mapping XR input onto the existing
source-neutral events (ADR 0011): controller/gaze **pose** → `pointer_move` with a world-space `ray`
and `source` (`xr-controller`, `hand`, `gaze`, `transient`), **select** → `pointer_click` (+
`mesh_interaction` `kind: select`), **squeeze** → `mesh_interaction` `kind: squeeze`. The headset
pose keeps flowing as `camera_sample`.

To resolve those rays to **in-scene hits** (`hitPoint`/`hitMesh` on the ray samples, and the object
a select/squeeze attaches to), pass a raycast probe. `createXrRaycaster` builds one over the live
scene graph with a single reused `THREE.Raycaster`:

```ts
import { trackScene, createXrRaycaster } from "@uptimizr/three";

const client = trackScene(scene, camera, renderer, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
  xr: {
    sampleMs: 250, // controller/gaze pose cadence
    raycast: createXrRaycaster(scene, { maxDistance: 50 }), // optional: hit resolution
  },
});
```

Without a probe, rays and clicks are still captured; only the hit fields need one. Pass `xr: false`
to disable XR capture entirely. Name the objects you care about (`object3D.name`) so `hitMesh` is
meaningful. Set `cameraType` if the structural guess is wrong: every `PerspectiveCamera` classifies
as `free` (first-person), so pass `cameraType: "arc-rotate"` for orbit-style scenes.

`xrCollector({ renderer, sampleMs?, capture?, raycast? })` is the collector `trackScene` registers,
for a hand-built client.

## Raycast probes

| Helper                                         | Returns                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| `createSceneRaycaster(scene, camera)`          | `(ndcX, ndcY) => { point, name } \| undefined`, the default pointer probe.           |
| `createGazeRaycaster(scene, camera, options?)` | `() => { point, name } \| undefined`. Options: `maxDistance`, `meshes`, `predicate`. |
| `createXrRaycaster(scene, options?)`           | An XR ray probe. Options: `maxDistance`, `predicate`.                                |

Objects named with the `uptimizr-` prefix are skipped. `threeCollector` takes a `raycast` option to
replace the pointer probe (for example, to limit picking to a layer). `trackScene` does not.

`trackScene` also takes `connector: { name?, version? }` to override the session's provenance, which
is how `@uptimizr/r3f` attributes sessions to itself.

### If a raycast throws

A raycast can run your own code: the `raycast` option, `gaze.probe`, `xr.raycast`, a `predicate`, or an
object's own `raycast` method. If that code throws, the event it belongs to is still sent with its position,
but without an object or a hit point, and the exception does not reach your page.
Such a click counts as a dead click, which also lowers the scene health score. A hover is left out when a
failed raycast makes its length uncertain, or when a press or click during it could not be resolved. The first
failure after each start is logged as a console warning, with the error, so check the console if clicks arrive
without an object. WebXR capture logs its own first failure.

The exception does not reach `window.onerror`, so error monitoring and `runtime_error` events do not see it. To
have it reported there, catch it in your own function and report it, for example with `reportError()`.

## Replay and heatmaps in your own scene

- [Session replay](/docs/guides/replay/) plays a visitor's session in your scene, also while it is live, with
  `replaySession` from `@uptimizr/replay/three`.
- [Heatmap over the scene](/docs/guides/overlays/#heatmap-over-the-scene) shows what visitors clicked, with
  `createThreeProjector` from `@uptimizr/overlay/three`.

## Advanced

For a custom transport, a `beforeSend` hook, or registering multiple collectors, compose the pieces
directly:

```ts
import { UptimizrClient } from "@uptimizr/sdk-core";
import { threeCollector, readDeviceCaps } from "@uptimizr/three";

const client = new UptimizrClient({
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});
client.use(threeCollector({ scene, camera, renderer }));
client.start({ device: readDeviceCaps(renderer) });
```

`threeCollector` is also where the `meshVisibility`, `hoverDwell` and `resourceSample` options
objects go; `trackScene` does not accept them. With hover capture on, the connector raycasts for it at
most once per `hoverDwell.pickIntervalMs` (default `100`); see
[hover hesitation](/docs/guides/mesh-tracking/#hover-hesitation-hover_dwell--opt-in). See
[sdk-core (advanced)](/docs/connectors/sdk-core/) for the full client API.
