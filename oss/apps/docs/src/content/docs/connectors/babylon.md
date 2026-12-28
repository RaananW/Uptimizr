---
title: Babylon.js analytics
description: Add heatmaps, mesh tracking, real-user FPS and session replay to a Babylon.js scene on WebGL or WebGPU with the @uptimizr/babylon connector.
lastUpdated: 2026-12-28
---

The Babylon.js connector. `@babylonjs/core` is a peer dependency — the connector reads your
existing scene and never bundles or mutates it.

## Install

```bash
npm install @uptimizr/babylon @babylonjs/core
```

## Usage

The quickest integration is a single call:

```ts
import { trackScene } from "@uptimizr/babylon";

const tracker = trackScene(scene, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});

// later, on teardown
await tracker.stop("manual");
```

`trackScene` creates the client, registers the Babylon collector, reads device/GPU caps, and starts
the session. The return value exposes the session id, custom events, and lifecycle:

```ts
tracker.track("add_to_cart", { sku: "ABC-123" });
tracker.setScene("level-2");
await tracker.stop("manual");
```

## Choosing the camera

By default the connector records the engine's active camera. For multi-camera scenes
(picture-in-picture, split-screen, render-target rigs) set `camera` explicitly — otherwise the
"active" camera is ambiguous and the view-direction heatmap can collapse to a single direction:

```ts
trackScene(scene, { projectId, endpoint, camera: mainCamera });
```

Each `camera_sample` also carries the camera's projection intrinsics — vertical `fov`, viewport
`aspect`, and the near-plane distance `near` — captured automatically when the engine exposes them.
They let the click-ray heatmap reconstruct a flat pointer's ray origin on the near plane instead of
collapsing it to the camera point (ADR 0043); they're optional, so a camera that doesn't expose
them simply falls back to the camera position.

## Pointer coordinates

A pointer event's `screen` is its position as a fraction of the canvas, `[0, 0]` at the top left and
`[1, 1]` at the bottom right. It is measured in CSS pixels, so it does not depend on the render
resolution: `adaptToDeviceRatio` on a high-DPI display, or a hardware scaling level other than 1,
leaves it unchanged.

## Right-handed scenes

World-space data (camera poses, hit points, controller rays, object transforms, bounding boxes) is
sent in Uptimizr's canonical frame: **left-handed, y-up**. That is Babylon's default, so a normal
scene's coordinates are sent as they are. If your scene sets `scene.useRightHandedSystem = true`, the
connector converts every value. Screen positions and UVs are the same in both.

The setting is read for every sample, so you can set it before or after `trackScene`, as long as you
do it before you load content. `connector.coordinateSystem` on `session_start` records your scene's
own handedness and is read once, when tracking starts. `connector.worldFrame: "canonical"` marks a
session whose data was converted.

Coordinates you pass to Uptimizr yourself:

- `babylonArPlacementCollector` can't see your scene. In a right-handed scene pass it `scene`, so it
  can convert the positions.
- [Scene regions](/docs/guides/multi-scene/#naming-places-inside-a-scene-regions) are boxes in the
  canonical frame. Turn a box from a right-handed scene into
  `[minX, minY, -maxZ, maxX, maxY, -minZ]`.

### Right-handed data from before 1.2.0

`@uptimizr/babylon` versions before 1.2.0 sent the raw coordinates of right-handed scenes, so their
heatmaps and replays are mirrored along Z in the dashboard. Updating fixes new sessions only. Stored
events are not changed, and a heatmap that covers both old and new sessions shows both: the old heat
mirrored, the new heat in the right place. Left-handed scenes are only affected in one place: the
positions of [guardian boundary](/docs/guides/events/#guardian--boundary-touch-heatmap-room-scale-vr-comfort)
contacts from before 1.2.0 are mirrored there.

After you update a right-handed scene:

- Look at dates after the update: pick a time range in the dashboard, or pass `since` to the API. You
  can also send new data under a new [scene id](/docs/guides/multi-scene/) or project.
- Upload the [scene proxy](#scene-proxy-3d-heatmap-backdrop) again, or the backdrop stays mirrored.
- Register your regions again with the converted boxes.
- Update `@uptimizr/heatmap` in the same release if you draw
  [overlays in your scene](/docs/guides/overlays/). An older version draws the new data mirrored.

Old events go away by themselves if [`EVENT_RETENTION_DAYS`](/docs/deploy/privacy/) is set.

## First-person scenes (pointer lock)

When the rendering canvas holds the browser [Pointer Lock](https://developer.mozilla.org/docs/Web/API/Pointer_Lock_API)
(`engine.enterPointerlock()`, first-person/FPS navigation), the OS cursor is hidden and the aim point
is the fixed crosshair at the viewport centre. The connector detects pointer lock and reports
`pointer_move` / `pointer_down` / `pointer_up` / `pointer_click` from screen centre
(`screen = [0.5, 0.5]`), re-picking at the canvas centre — the crosshair the visitor actually
aims with. The 2D pointer heatmap therefore clusters at the centre for locked scenes; read the
cursor-independent gaze / floor-plan heatmaps instead. Cursor (orbit/viewer) scenes are unaffected.
See [Concepts → pointer lock](/docs/concepts/) (ADR 0034).

## Capture fidelity

Continuous channels are sampled at conservative defaults (≈1 Hz camera, ≈4 Hz pointer, ≈0.5 Hz
perf). Raise or lower them per channel with `sampling` (rates in Hz, `"frame"` for every tick, or
`0` to disable):

```ts
trackScene(scene, {
  projectId,
  endpoint,
  sampling: {
    camera: 10, // 10 Hz camera pose
    pointerMove: 60, // 60 Hz pointer movement
    perf: 0.5, // a perf sample every 2 s
  },
});
```

Discrete events (clicks, mesh interactions, scene changes, custom events) are always captured at
100% and cannot be rate-limited.

Quick repeat clicks all count. Babylon reports the second click of a quick pair as a double tap
instead of a tap, but only when an observer asks for double taps, so the connector does not, and
leaves your scene's tap handling unchanged. If your scene listens for double taps itself, the
connector records each one as a `pointer_click` too.

### If a pick throws

A pick can run your own code: `scene.pointerDownPredicate`, `gaze.predicate` or the `raycast` option of
[`xr`](#webxr). If that code throws during one of the connector's picks, the event it belongs to is still sent
with its position, but without a mesh or a hit point, and the exception does not reach your page.
Such a click counts as a dead click, which also lowers the scene health score. A hover is left out when a
failed pick makes its length uncertain, or when a press or click during it could not be picked. The first
failure after each start is logged as a console warning, with the error, so check the console if clicks arrive
without a mesh. WebXR capture logs its own first failure.

Babylon also calls `scene.pointerDownPredicate` itself on a press, before any observer runs. If it throws there,
Babylon stops handling the press: the exception reaches your page, and there is no `pointer_down`. In the same
way, a `scene.pointerUpPredicate` that throws costs the `pointer_up` and the `pointer_click`. Either one also
costs the `mesh_interaction` of the click.

An exception during one of the connector's own picks does not reach `window.onerror`, so error monitoring and
`runtime_error` events do not see it. To have it reported there, catch it in your own function and
report it, for example with `reportError()`.

## Opt-in channels

Off by default for privacy and cost — enable as needed:

```ts
trackScene(scene, {
  projectId,
  endpoint,
  capture: { meshVisibility: true, hoverDwell: true, resourceSample: true, gaze: true },
  meshVisibility: { meshes: ["product-hero"], windowMs: 5000 },
});
```

- `capture.meshVisibility` — per-object dwell summaries (`mesh_visibility`), tuned by the
  `meshVisibility` options.
- `capture.hoverDwell` — hover hesitation episodes (`hover_dwell`). Works on any mesh a click can
  pick; the connector runs its own bounded, read-only pick for it, so meshes don't need
  `enablePointerMoveEvents`, an action manager or `scene.constantlyUpdateMeshUnderPointer`.
- `capture.resourceSample` — GPU/memory footprint (`resource_sample`).
- `capture.gaze` — world-space gaze hit points (`camera_sample.hitPoint`).

`trackScene` turns these on with their defaults. The `hoverDwell` and `resourceSample` options
objects are `babylonCollector` options, and `captureErrors` is an `UptimizrClient` option; see the
[configuration reference](/docs/guides/configuration/) for where each option goes.

## Scene proxy (3D heatmap backdrop)

To draw 3D heatmaps against a recognizable backdrop without shipping your real geometry, register a
lightweight proxy (per-mesh bounding boxes):

```ts
import { scanSceneProxy } from "@uptimizr/babylon";

const proxy = scanSceneProxy(scene, { sceneId: "lobby" });
// PUT it to /api/v1/scenes/lobby/representation (see the HTTP API docs)
```

For a custom transport or a `beforeSend` hook, see [sdk-core (advanced)](/docs/connectors/sdk-core/).

## WebGPU

`trackScene` takes the scene, not the engine, so a `WebGPUEngine` needs no change:

```ts
import { WebGPUEngine, Scene } from "@babylonjs/core";
import { trackScene } from "@uptimizr/babylon";

const engine = new WebGPUEngine(canvas);
await engine.initAsync();
const scene = new Scene(engine);

const tracker = trackScene(scene, { projectId, endpoint });
```

The session reports `webgpu` as its graphics API and `wgsl` as its shading language, which the
**Rendering technology** panel and `GET /api/v1/perf/by-device` split on. Babylon's public API
doesn't expose the native backend under WebGPU, so `graphics.backend` is left unset; on WebGL it's
inferred from the ANGLE renderer string. With `captureGraphicsDiagnostics` on, the connector also
reports WebGPU device loss and uncaptured errors; see
[Engine diagnostics](/docs/guides/events/#engine-diagnostics-opt-in-gpu-health). If your app falls
back to WebGL when WebGPU init fails, report it with
[`reportCapabilityChange`](/docs/guides/events/#capability-changes-fallbacks--recovery). For the
wider picture, see [Analytics for WebGPU apps](/docs/learn/webgpu-analytics/).

## Replay and heatmaps in your own scene

- [Session replay](/docs/guides/replay/) plays a visitor's session in your scene, also while it is live, with
  `replaySession` from `@uptimizr/replay/babylon`.
- [Heatmap over the scene](/docs/guides/overlays/#heatmap-over-the-scene) shows what visitors clicked, with
  `createBabylonProjector` from `@uptimizr/overlay/babylon`.

## WebXR

XR capture is opt-in on Babylon: there is no scene-global XR handle, so you pass the experience
returned by `createDefaultXRExperienceAsync()`. Controller/gaze **pose** becomes `pointer_move` with
a world-space `ray`, the **trigger** becomes `pointer_click`, and trigger/squeeze become
`mesh_interaction` when a probe resolves a hit. The headset pose keeps flowing as `camera_sample`.

```ts
const xr = await scene.createDefaultXRExperienceAsync();

const client = trackScene(scene, {
  projectId,
  endpoint,
  xr: { experience: xr, sampleMs: 250 },
});
```

| `xr` option  | Default | Effect                                                                                                    |
| ------------ | ------- | --------------------------------------------------------------------------------------------------------- |
| `experience` | —       | **Required.** The `WebXRDefaultExperience`.                                                               |
| `sampleMs`   | `250`   | Controller pose sampling interval.                                                                        |
| `capture`    | all on  | `pointerMove`, `clicks`, `meshPicks`, `tracking` (tracking loss/recovery as `capability_change`).         |
| `raycast`    | —       | `(origin, direction) => { point, name } \| undefined`, in your scene's world frame. Needed for mesh hits. |

The same options go to `babylonXrCollector({ experience, ... })` on a hand-built client, and
`babylonBoundaryCollector` adds [guardian proximity](/docs/guides/events/#guardian--boundary-touch-heatmap-room-scale-vr-comfort).

## AR placement (WebXR "view in your room")

Retail AR placement is app-driven, so `babylonArPlacementCollector` turns three
`Observable`s from your placement UI into exactly **one** `ar_placement` event per
settle — never per frame. It counts re-placement attempts, times how long placement
took, records the final scale, and classifies the surface coarsely from the WebXR
hit-test normal (`floor` / `wall` / `table` / `ceiling` / `unknown`):

```ts
import { UptimizrClient } from "@uptimizr/sdk-core";
import { babylonCollector, babylonArPlacementCollector } from "@uptimizr/babylon";

const client = new UptimizrClient({ projectId, endpoint });
client.use(babylonCollector({ scene }));
client.use(
  babylonArPlacementCollector({
    mesh: "Sofa",
    onPlacementStartObservable, // { mesh } — user entered placement mode
    onPlaceObservable, // { position, normal? } — one fire per (re-)place
    onSettleObservable, // { position, scale?, final? } — the commit
    hitTest: xrHitTest, // optional Babylon WebXRHitTest feature
    scene, // required if the scene is right-handed
  }),
);
client.start();
```

Signals are coarse and on-device only ([privacy](/docs/deploy/privacy/)): no plane
polygons, no room dimensions, no PII — only the coarse surface bucket, counts, and
durations leave the client. The data powers the dashboard's **AR placement funnel**
panel and the `/api/v1/ar/placement/*` endpoints.
