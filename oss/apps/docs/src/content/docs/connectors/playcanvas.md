---
title: PlayCanvas analytics
description: Add heatmaps, entity tracking, real-user FPS and session replay to a PlayCanvas app with the @uptimizr/playcanvas connector.
lastUpdated: 2026-12-28
---

The PlayCanvas connector. `playcanvas` is a peer dependency — the connector reads your existing
PlayCanvas instance and never bundles or mutates it.

## Install

```bash
npm install @uptimizr/playcanvas playcanvas
```

## Usage

Because PlayCanvas supports multiple camera entities with no single "active" camera, and the
connector reads FPS and the canvas from `app.graphicsDevice`, the camera `Entity` is an explicit
argument:

```ts
import { trackScene } from "@uptimizr/playcanvas";

const client = trackScene(app, cameraEntity, {
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});

// later, on teardown
await client.stop("manual");
```

`trackScene` returns the `@uptimizr/sdk-core` `UptimizrClient`. Read `client.sessionId`, emit custom
events, or stop the session early.

## Coordinate frame

World-space data is normalized from PlayCanvas' native **right-handed, y-up** frame to the canonical
wire frame (**left-handed, y-up**) at the emission boundary; the session is attributed to the
`playcanvas` connector.

## Capture

Captures camera pose, pointer move/click (with optional raycast hit), mesh picks, FPS, and
**asset load timing** (`asset_load`, on by default — see below). Opt-in: mesh visibility, hover
dwell, resource sample, and gaze. Frame perf carries FPS without percentiles or long-frame counts.
It tears down all DOM listeners, timers, `frameend` handlers, and asset-registry listeners on stop.

Each `camera_sample` also carries the vertical `fov` (in radians) and the
`aspect` ratio. [Replay overlays](/docs/guides/replay/) use `aspect` to place the visitor's cursor
correctly in a viewport of another shape.

A press and release within 10 CSS px is a click; a release further away ends an orbit or pan
drag, so it records no `pointer_click` or mesh pick. The drag is still captured as a
`camera_gesture`. This matches Babylon's `Scene.DragMovementThreshold`.

### Asset load timing (`asset_load`)

The connector hooks the PlayCanvas [`app.assets`](https://developer.playcanvas.com/api/pc.AssetRegistry.html)
registry load lifecycle (`load:start` → `load` / `error`) and emits one `asset_load` per observed
load, carrying the asset's **name**, load **duration** (`loadMs`), and **byte size** (`bytes`, when
the engine knows it). Privacy (ADR 0003): only the asset's app-defined `name` is recorded — never the
file URL — and loads the connector didn't observe from the start (already-cached assets) are skipped
rather than reported with a fabricated duration. Disable with `capture: { assetLoad: false }`.

## First-person scenes (pointer lock)

When the canvas holds the browser [Pointer Lock](https://developer.mozilla.org/docs/Web/API/Pointer_Lock_API)
(first-person/FPS navigation), the OS cursor is hidden and the aim point is the fixed crosshair at the
viewport centre. The connector detects pointer lock and reports pointer/click events from screen centre
(`screen = [0.5, 0.5]`), raycasting from the centre — so the 2D pointer heatmap clusters at the centre
for locked scenes. Read the cursor-independent gaze / floor-plan heatmaps instead; cursor
(orbit/viewer) scenes are unaffected. See [Concepts → pointer lock](/docs/concepts/) (ADR 0034).

## Raycast probes

| Helper                                             | Returns                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `createSceneRaycaster(app, cameraEntity)`          | `(ndcX, ndcY) => { point, name } \| undefined`, the default pointer probe.           |
| `createGazeRaycaster(app, cameraEntity, options?)` | `() => { point, name } \| undefined`. Options: `maxDistance`, `meshes`, `predicate`. |

`playcanvasCollector` takes a `raycast` option to replace the pointer probe. `trackScene` does not.

If that `raycast`, `gaze.probe` or `gaze.predicate` throws, the event it belongs to is still sent with its
position, but without an entity or a hit point, and the exception does not reach your page.
Such a click counts as a dead click, which also lowers the scene health score. A hover is left out when a
failed raycast makes its length uncertain, or when a press or click during it could not be resolved. The first
failure after each start is logged as a console warning, with the error, so check the console if clicks arrive
without an entity.

The exception does not reach `window.onerror`, so error monitoring and `runtime_error` events do not see it. To
have it reported there, catch it in your own function and report it, for example with `reportError()`.

`trackScene` also takes `cameraType` to override the detected navigation model on `session_start`:
PlayCanvas camera entities carry no orbit-vs-free-fly distinction, so pass
`cameraType: "arc-rotate"` for orbit viewers.

## Replay and heatmaps in your own scene

- [Session replay](/docs/guides/replay/) plays a visitor's session in your scene, also while it is live, with
  `replaySession` from `@uptimizr/replay/playcanvas`.
- [Heatmap over the scene](/docs/guides/overlays/#heatmap-over-the-scene) shows what visitors clicked, with
  `createPlayCanvasProjector` from `@uptimizr/overlay/playcanvas`.

## Advanced

```ts
import { UptimizrClient } from "@uptimizr/sdk-core";
import { playcanvasCollector, readDeviceCaps } from "@uptimizr/playcanvas";

const client = new UptimizrClient({
  projectId: "your-project",
  endpoint: "https://collect.example.com",
});
client.use(playcanvasCollector({ app, camera: cameraEntity }));
client.start({ device: readDeviceCaps(app) });
```

`playcanvasCollector` is also where the `meshVisibility`, `hoverDwell` and `resourceSample` options
objects go; `trackScene` does not accept them. With hover capture on, the connector raycasts for it at
most once per `hoverDwell.pickIntervalMs` (default `100`); see
[hover hesitation](/docs/guides/mesh-tracking/#hover-hesitation-hover_dwell--opt-in). See
[sdk-core (advanced)](/docs/connectors/sdk-core/) for the full client API.
