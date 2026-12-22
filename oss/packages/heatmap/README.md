# @uptimizr/heatmap

> Uptimizr: analytics for 3D scenes on the web, like web analytics but for 3D applications.
>
> [Live demo](https://demo.uptimizr.com) · [Docs](https://www.uptimizr.com/docs/guides/overlays/) · [GitHub](https://github.com/RaananW/Uptimizr)

Show heatmaps on the developer's **own** 3D scene, with the data the dashboard renders:

- **Over the scene** (`@uptimizr/heatmap/screen`): soft 2D heat where visitors clicked, for every engine with
  an `@uptimizr/overlay` projector. Start here.
- **Inside the scene** (`@uptimizr/heatmap/babylon`, `/babylon-lite`): a world-space voxel heatmap and a gaze
  dome. Use these if objects must hide the heat, in WebXR, or for view directions.

## Heatmap over the scene

```bash
npm install @uptimizr/heatmap @uptimizr/overlay
```

```ts
import { fetchScreenHeatmap, showScreenHeatmap } from "@uptimizr/heatmap/screen";
import { createThreeProjector } from "@uptimizr/overlay/three";

const options = {
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sceneId: "lobby", // optional. Also sessionId, source, since, until
  cellSize: 0.1, // clicks this close together, in world units, may become one point
};
const heatmap = await showScreenHeatmap({
  ...options,
  projector: createThreeProjector({ scene, camera, renderer }), // disposed with the heatmap
});

heatmap.render(await fetchScreenHeatmap(options)); // update it
heatmap.setVisible(false);
heatmap.dispose();
```

Clicks come from `GET /api/v1/heatmaps/click-rays`. They are positions in the scene, so the heat stays on the
objects while the camera moves. It adds nothing to the scene and ignores the pointer.

- **`kind: "pointer"`** shows screen positions from `GET /api/v1/heatmaps/pointer` instead. Use it **only with a
  fixed camera** that is the same for every visitor, on a canvas of about the same shape as theirs.
- **At most 1,000 groups** of viewpoint and clicked spot are returned. When there may be more, `onWarning`
  (default `console.warn`) is called and the data has `truncated: true`. Narrow the query, or raise `cellSize`.
- **`style`**: `radius` (24 CSS px), `opacity` (0.75), `max` (by default the hottest spot in view) and `colorRamp`.
- Heat is drawn on top of everything, so clicks on the back of an object shine through.

The [guide](https://www.uptimizr.com/docs/guides/overlays/) has all options.

## Voxels inside the scene

The core is **framework-agnostic** (it turns voxel counts into normalized,
positioned, colored instances); engine adapters live behind subpaths. The Babylon
adapter renders the voxels as a single thin-instanced box, so thousands of cells
stay one draw call.

### Install

```bash
npm install @uptimizr/heatmap @babylonjs/core
```

The engine (`@babylonjs/core` or `@babylonjs/lite`) is an **optional peer
dependency** — install the one your scene already uses. The overlay reads the
collector's `GET /api/v1/heatmaps/world` voxel data and draws into your own scene.

### Usage

```ts
import { showWorldHeatmap } from "@uptimizr/heatmap/babylon";

// One call: fetch + render into your existing Babylon scene.
const overlay = await showWorldHeatmap({
  scene, // your host scene
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sceneId: "lobby", // optional sceneId filter
  cellSize: 0.5, // must match how you want the grid binned
  style: { opacity: 0.85, maxVoxels: 2000 },
});

overlay.setVisible(false); // toggle
overlay.dispose(); // remove from the scene
```

Lower-level, if you manage fetching yourself or want to re-render on a control:

```ts
import { HeatmapOverlay } from "@uptimizr/heatmap";
import { createBabylonHeatmapDriver } from "@uptimizr/heatmap/babylon";

const overlay = new HeatmapOverlay(createBabylonHeatmapDriver({ scene }), {
  opacity: 0.85,
});
overlay.render({ voxels, cellSize: 0.5 }); // call again whenever data changes
```

## Gaze (view-direction) dome

Alongside the world voxel heatmap, the package can draw a **gaze dome** — the
camera view-direction distribution (`GET /api/v1/heatmaps/camera`) reconstructed
as markers on a sphere. Center it on the live camera and the developer literally
stands inside the distribution of where visitors looked. This is the in-scene
(Tier 0) counterpart of the dashboard's `CameraDome3D` viewer.

```ts
import { showGazeDome } from "@uptimizr/heatmap/babylon";

const gaze = await showGazeDome({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sceneId: "lobby", // optional scene filter
  sessionId, // optional: one session instead of the aggregate
  bins: 36, // grid resolution per axis (must match the dashboard)
  followCamera: scene.activeCamera ?? undefined, // dome tracks the viewer
  style: { radius: 8, opacity: 0.9 }, // radius is in the host scene's units
});

gaze.setVisible(false); // toggle
gaze.dispose(); // remove from the scene (also detaches the camera follower)
```

Like the world heatmap, the core is engine-free: `buildGazeInstances(data, style)`
turns `{ azimuthBin, elevationBin, count }` bins into dome `HeatmapInstance`s, so a
non-Babylon host can render gaze with any `HeatmapDriver`.

## Gaze skydome

For a continuous view-direction field instead of discrete markers, the Babylon
adapter can draw the same camera heatmap as an inward-facing equirectangular
skydome:

```ts
import { showGazeSkydome } from "@uptimizr/heatmap/babylon";

const sky = await showGazeSkydome({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sceneId: "lobby",
  followCamera: scene.activeCamera ?? undefined,
  texture: { width: 512, blurBins: 1.5, opacity: 0.9 },
});

sky.setVisible(false);
sky.dispose();
```

The engine-free `buildGazeEquirect(data, options?)` helper returns raw RGBA
pixels for hosts that want to upload the texture themselves.

## Right-handed scenes

Collector data is left-handed and y-up. In a Babylon scene with
`useRightHandedSystem = true`, or with a right-handed build of Babylon Lite, the adapter converts it, so the heat lands where it
was recorded. The engine-free builders return left-handed positions: in your own driver
for a right-handed engine, negate Z.

## Design

- **`buildHeatmapInstances(data, style)`** is pure and engine-free: it normalizes
  counts against the busiest voxel, places each at its world center
  `((v + 0.5) * cellSize)`, sizes it by intensity, and colors it via the ramp.
- **`buildGazeInstances(data, style)`** mirrors it for gaze: it inverts the
  server's spherical binning back to a unit direction and drops a marker at
  `center + direction * radius`, normalized against the busiest bin.
- **`HeatmapDriver`** is the engine extension point — implement
  `{ render, clear, setVisible, dispose }` for another engine and pass it to
  `HeatmapOverlay` (or `GazeOverlay`).
- The default cold→hot ramp runs blue → cyan → green → yellow → red → white-hot. It comes from
  `@uptimizr/overlay`.
- There is **no scene registry at this tier**: `cellSize` and the
  gaze `radius` have no inherent units, so the host supplies them (or exposes them
  as controls).

`@babylonjs/core` and `@babylonjs/lite` are **optional peer dependencies** — only
needed for the Babylon adapter you import.

## Develop

```bash
pnpm --filter @uptimizr/heatmap build
pnpm --filter @uptimizr/heatmap typecheck
pnpm --filter @uptimizr/heatmap test
```

## License

[Apache-2.0](./LICENSE) © Uptimizr.
