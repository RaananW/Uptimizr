---
title: In-scene heatmap overlays
description: Show click heatmaps, world heatmaps and gaze domes on your own running 3D scene with @uptimizr/heatmap.
lastUpdated: 2026-12-08
---

Beyond the dashboard viewers, you can show analytics **on your own running scene** with
`@uptimizr/heatmap`. An overlay needs an API key that can read your data, so build it into an internal or
development view, not the page your visitors load.

## Which one to use

| You want to see                                       | Use                                        | How it is drawn                       |
| ----------------------------------------------------- | ------------------------------------------ | ------------------------------------- |
| What people click                                     | `showScreenHeatmap`                        | Soft 2D heat over the canvas          |
| Where people point and click, with depth              | `showWorldHeatmap`                         | Voxel blocks inside the scene         |
| Which way people look                                 | `showGazeDome`, `showGazeSkydome`          | A dome around the camera              |
| Where on the screen people point, with a fixed camera | `showScreenHeatmap` with `kind: "pointer"` | Soft 2D heat that stays on the canvas |

Start with `showScreenHeatmap`. It is easy to read, adds nothing to your scene and works with every engine
that has an [overlay projector](/docs/guides/screen-overlay/#example), including three.js. Use the world
heatmap if objects must hide the heat behind them, or in WebXR, where a 2D canvas can't be shown.

## Heatmap over the scene

```bash
npm install @uptimizr/heatmap @uptimizr/overlay
```

A **projector** from `@uptimizr/overlay` connects the heatmap to your engine. This is three.js:

```ts
import { showScreenHeatmap } from "@uptimizr/heatmap/screen";
import { createThreeProjector } from "@uptimizr/overlay/three";

const heatmap = await showScreenHeatmap({
  projector: createThreeProjector({ scene, camera, renderer }),
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  sceneId: "showroom",
  cellSize: 0.1, // clicks this close together, in world units, may become one point
});

heatmap.setVisible(false);
heatmap.dispose(); // also disposes the projector
```

With another engine, only the projector changes. For Babylon.js:

```ts
import { createBabylonProjector } from "@uptimizr/overlay/babylon";

const projector = createBabylonProjector({ scene });
```

For Babylon Lite:

```ts
import { createBabylonLiteProjector } from "@uptimizr/overlay/babylon-lite";

const projector = createBabylonLiteProjector({ scene });
```

And for PlayCanvas:

```ts
import { createPlayCanvasProjector } from "@uptimizr/overlay/playcanvas";

const projector = createPlayCanvasProjector({ app, camera: cameraEntity });
```

The points visitors clicked are positions in the scene, so the heat stays on the objects while the camera
moves. It ignores the pointer: your controls keep working, and clicks are captured as before.

### Keep it up to date

`fetchScreenHeatmap` loads the data without drawing it. Pass it the same options and render the result:

```ts
import { fetchScreenHeatmap } from "@uptimizr/heatmap/screen";

const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
const options = { endpoint, apiKey, sceneId: "showroom", cellSize: 0.1 };
heatmap.render(await fetchScreenHeatmap({ ...options, since: dayAgo }));
```

### Pointer positions, for a fixed camera only

`kind: "pointer"` shows where on the canvas the pointer was, for moves as well as clicks. That includes
clicks that hit nothing.

```ts
await showScreenHeatmap({ projector, endpoint, apiKey, kind: "pointer", source: "mouse" });
```

:::caution
Use it only if every visitor sees the scene through the same camera, and that camera never moves. With an
orbit or first-person camera, the same place on the canvas showed something different to each visitor, so the
heat means nothing. Use clicks there.
:::

Positions are recorded as fractions of the visitor's canvas and are stretched over yours. The collector
doesn't store the canvas shape with them, so they can't be corrected for it: a position from a phone in
portrait lands on a different object on a wide screen. Give your canvas about the aspect ratio it has
for your visitors, and use `source` (`"mouse"` or `"touch"`) to keep computers and phones apart. Clicks don't have
this problem, because they are positions in the scene.

### Options of `showScreenHeatmap`

| Option            | Default        | Effect                                                                                                                |
| ----------------- | -------------- | --------------------------------------------------------------------------------------------------------------------- |
| `projector`       | —              | Required. Create one for this heatmap: it is disposed with it, and also if loading fails.                             |
| `endpoint`        | —              | Required. The collector's URL.                                                                                        |
| `apiKey`          | —              | Required. A key with `query`.                                                                                         |
| `kind`            | `"clicks"`     | `"clicks"` or `"pointer"`, as above.                                                                                  |
| `sceneId`         | all            | Only this scene id.                                                                                                   |
| `sessionId`       | all            | Only this session.                                                                                                    |
| `source`          | all            | Only this input source, such as `"mouse"` or `"touch"`.                                                               |
| `since`, `until`  | all            | Time range, in epoch milliseconds.                                                                                    |
| `cellSize`        | `0.5`          | For clicks: about the size of the smallest part you want to tell apart, in world units.                               |
| `bins`            | `100`          | For pointer positions: the grid resolution per axis, up to 500.                                                       |
| `style.radius`    | `24`           | How far the heat of one point reaches, in CSS pixels.                                                                 |
| `style.opacity`   | `0.75`         | Opacity of the hottest areas.                                                                                         |
| `style.max`       | hottest spot   | How much heat gets the hottest color. By default it is the hottest spot in view, so colors shift as the camera moves. |
| `style.colorRamp` | blue to white  | Maps 0 to 1 to a color.                                                                                               |
| `onWarning`       | `console.warn` | Called with a message when the heatmap is incomplete.                                                                 |
| `fetchImpl`       | `fetch`        | Custom `fetch`.                                                                                                       |

### What to keep in mind

- **Busy scenes are cut off at 1,000 rows.** The collector groups clicks by viewpoint and clicked spot, and
  returns the 1,000 most frequent groups. If there may be more, `onWarning` is called, and the result of
  `fetchScreenHeatmap` has `truncated: true`. Clicks from unusual viewpoints are then missing. Choose a shorter
  time range or a single scene, or raise `cellSize`, which puts more clicks into each group.
- **`cellSize` must fit your scene.** With the default of 0.5, all clicks on a product that is 0.3 units wide
  can end up in one point.
- **Nothing hides the heat.** Clicks on the back of an object shine through its front.
- **Only clicks on something count,** because an empty background has no position.
- **Old right-handed Babylon.js sessions** appear mirrored, as described
  [here](/docs/connectors/babylon/#right-handed-data-from-before-120).

## Heatmaps inside a Babylon.js scene

Each of these helpers adds one mesh to the scene.

```bash
npm install @uptimizr/heatmap
```

```ts
import { showWorldHeatmap, showGazeDome, showGazeSkydome } from "@uptimizr/heatmap/babylon";

// World-space pointer heatmap (GET /api/v1/heatmaps/world) as voxel blocks.
const world = await showWorldHeatmap({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  cellSize: 0.5, // must match how the grid is binned
  style: { opacity: 0.85, maxVoxels: 2000 },
});

// Gaze dome (GET /api/v1/heatmaps/camera): view-direction distribution as
// markers on a sphere, optionally centered on the live camera.
const gaze = await showGazeDome({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  bins: 36, // grid resolution per axis
  followCamera: scene.activeCamera ?? undefined,
  style: { radius: 8, opacity: 0.9 }, // radius is in the host scene's units
});

// Gaze skydome (same camera query, continuous form): splats the bins into an
// equirectangular heat texture on an inward-facing dome centered on the camera,
// so you can stand inside the field — especially natural in WebXR.
const sky = await showGazeSkydome({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  bins: 36,
  followCamera: scene.activeCamera ?? undefined,
  radius: 50, // larger than your scene; you view it from inside
  texture: { width: 256, blurBins: 1.5, opacity: 0.95 },
});

world.setVisible(false); // toggle any overlay
gaze.dispose(); // remove from the scene when done
sky.dispose();
```

All three helpers return an overlay handle (`render` / `clear` / `setVisible` / `dispose`). There is
no scene registry at this tier, so `cellSize` and the gaze `radius` have **no inherent units** —
supply values that fit your scene (or expose them as controls).

The gaze data has two in-scene forms: `showGazeDome` drops discrete markers on a sphere, while
`showGazeSkydome` paints the **continuous** equirectangular heat field of the same bins (its
engine-free builder, `buildGazeEquirect`, is exported for non-Babylon hosts). The dashboard's
view-direction dome panel offers the same **Markers / Skydome** toggle.

The helpers also work in a right-handed Babylon scene (`scene.useRightHandedSystem = true`): they
convert the collector's left-handed data back to your scene's frame. They need data recorded with
`@uptimizr/babylon` 1.2.0 or later;
[older right-handed sessions](/docs/connectors/babylon/#right-handed-data-from-before-120) appear
mirrored. `style.center` of `showGazeDome` is a position in your own scene.

For a no-bundler page, the package also ships an ESM build you can load from a
`<script type="module">` (or a CDN like jsDelivr/unpkg) instead of installing from npm.

### Options

| Option                        | Helpers                  | Default | Effect                                                               |
| ----------------------------- | ------------------------ | ------- | -------------------------------------------------------------------- |
| `endpoint`, `apiKey`, `scene` | all                      | —       | Required. `scene` is the engine scene to draw into.                  |
| `sceneId`, `since`, `until`   | all                      | —       | Scope the query to a scene id and time range.                        |
| `cellSize`                    | `showWorldHeatmap`       | `0.5`   | World-units voxel size.                                              |
| `source`, `limit`             | `showWorldHeatmap`       | —       | Input-source filter and voxel cap.                                   |
| `bins`                        | the gaze helpers         | `36`    | Grid resolution per axis.                                            |
| `sessionId`                   | the gaze helpers         | —       | Scope to one session.                                                |
| `followCamera`                | the gaze helpers         | —       | Keep the dome centred on this camera.                                |
| `radius`, `segments`          | `showGazeSkydome`        | —       | Dome size and sphere tessellation.                                   |
| `texture`                     | `showGazeSkydome`        | —       | `width`, `height`, `colorRamp`, `blurBins`, `alphaFloor`, `opacity`. |
| `style`                       | world heatmap, gaze dome | —       | See below.                                                           |
| `name`, `renderingGroupId`    | all                      | —       | Mesh name and Babylon rendering group.                               |
| `fetchImpl`                   | all                      | `fetch` | Custom `fetch`.                                                      |

`style` takes `colorRamp`, `scaleByIntensity`, `minScale`, `fill`, `opacity` and `maxVoxels` for the
world heatmap, and `colorRamp`, `radius`, `center` and `scaleByIntensity` for the dome.

## Babylon Lite

`@uptimizr/heatmap/babylon-lite` exports `showWorldHeatmap`, `showGazeDome` and
`createBabylonLiteHeatmapDriver` for a Lite `SceneContext`. There is no `showGazeSkydome` and no
`renderingGroupId` on this entry.

```ts
import { showWorldHeatmap } from "@uptimizr/heatmap/babylon-lite";

const world = await showWorldHeatmap({ scene, endpoint, apiKey, cellSize: 0.5 });
```

In a [right-handed build of Lite](/docs/connectors/babylon-lite/#right-handed-builds) the heat is converted to your
scene's frame.

## Building your own overlay

The package root is engine-free, and the `/babylon` entry adds `createBabylonHeatmapDriver`. Use
these to fetch the data or draw through your own `HeatmapDriver`. The instances a driver gets are in
the collector's left-handed, y-up frame: in a right-handed engine, negate Z.

| Export                                        | What it does                                         |
| --------------------------------------------- | ---------------------------------------------------- |
| `fetchWorldHeatmap(options)`                  | Fetch `GET /api/v1/heatmaps/world` as `HeatmapData`. |
| `fetchGazeHeatmap(options)`                   | Fetch `GET /api/v1/heatmaps/camera` as `GazeData`.   |
| `new HeatmapOverlay(driver, style?)`          | A `HeatmapHandle` drawing voxels through a driver.   |
| `GazeOverlay`                                 | The same for gaze markers.                           |
| `buildHeatmapInstances`, `buildGazeInstances` | The pure instance builders.                          |
| `buildGazeEquirect(data, options?)`           | The equirectangular heat texture behind the skydome. |
| `defaultColorRamp`                            | The default `ColorRamp`.                             |

## See also

- [Draw marks over a scene](/docs/guides/screen-overlay/): dots, ripples, labels and heat from your own data.
- [Performance & diagnostics → gaze](/docs/guides/performance/#world-space-gaze-gaze--opt-in) — capture the data this
  dome visualizes.
- [Session replay](/docs/guides/replay/) — re-drive a full session instead of an aggregate overlay.
