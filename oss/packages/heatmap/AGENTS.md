# AGENTS.md — @uptimizr/heatmap

> Packaged agent guide. For the human reference see [README.md](./README.md); for design
> rationale see the project ADRs at https://github.com/RaananW/Uptimizr/tree/main/docs/adr.

## What this package is

Draws heatmaps on the developer's **own** 3D scene (the Tier 0 "dev-integrated overlay" of ADR 0010), from
the data the dashboard renders:

- `@uptimizr/heatmap/screen`: clicks as soft 2D heat **over** the scene, for every engine with an
  `@uptimizr/overlay` projector (ADR 0058 §7). The default choice.
- `@uptimizr/heatmap/babylon` and `/babylon-lite`: a world-space voxel heatmap
  (`GET /api/v1/heatmaps/world`) and a **gaze dome** (camera view directions,
  `GET /api/v1/heatmaps/camera`) **inside** the scene.

The core is framework-agnostic (it turns voxel/bin counts into normalized, positioned, colored
instances); engine adapters live behind subpaths. The Babylon adapter renders voxels as a single
thin-instanced box, so thousands of cells stay one draw call.

## Install

```bash
pnpm add @uptimizr/heatmap
pnpm add @uptimizr/overlay # for the projector that /screen needs
# @babylonjs/core is an optional peer dependency — only for the Babylon adapter.
```

## Canonical usage

```ts
import { showScreenHeatmap } from "@uptimizr/heatmap/screen";
import { createThreeProjector } from "@uptimizr/overlay/three";

const heatmap = await showScreenHeatmap({
  projector: createThreeProjector({ scene, camera, renderer }),
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sceneId: "lobby",
  cellSize: 0.1,
});
heatmap.dispose(); // also disposes the projector
```

Voxels inside a Babylon scene:

```ts
import { showWorldHeatmap } from "@uptimizr/heatmap/babylon";

const overlay = await showWorldHeatmap({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sceneId: "lobby",
  cellSize: 0.5,
  style: { opacity: 0.85, maxVoxels: 2000 },
});
overlay.setVisible(false);
overlay.dispose();
```

Gaze dome: `showGazeDome({ scene, endpoint, apiKey, bins, followCamera, style })`.

## Rules for agents

- The pure builders `buildHeatmapInstances(data, style)` and `buildGazeInstances(data, style)` are
  engine-free — keep them free of engine imports so non-Babylon hosts can render.
- `HeatmapDriver` `{ render, clear, setVisible, dispose }` is the engine extension point.
- `HeatmapInstance` positions are canonical (left-handed, y-up; ADR 0018). The driver converts them
  for a right-handed host scene; the builders never do.
- `showScreenHeatmap` with `kind: "pointer"` is only right for a **fixed camera** that is the same for every
  visitor. For any other scene, keep the default, `"clicks"`.
- Don't drop `truncated` from `fetchScreenHeatmap`: the click-rays endpoint returns at most 1,000 rows, and a
  heatmap that is cut off must say so.
- The color ramp lives in `@uptimizr/overlay` and is re-exported here.
- There is **no scene registry at this tier** (ADR 0010 §4a): the host supplies `cellSize` and the
  gaze `radius` (they have no inherent units). Do not assume a unit scale.
- Treat `@babylonjs/core` as an optional peer dependency.

## More

- Package reference: [README.md](./README.md)
- Integration guide: https://github.com/RaananW/Uptimizr/blob/main/docs/integration.md
