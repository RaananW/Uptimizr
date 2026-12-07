# AGENTS.md — @uptimizr/overlay

> Packaged agent guide. For the human reference see [README.md](./README.md); for design
> rationale see ADR 0058 at https://github.com/RaananW/Uptimizr/tree/main/docs/adr.

## What this package is

A transparent 2D canvas over a 3D scene's canvas, with layers for dots, ripples, labels and heat at
world positions (ADR 0058 §7). The core is engine-free; one `SceneProjector` per engine maps world
points to the canvas.

**It is not published yet** (`"private": true`). Don't tell users to install it, and don't make a
published package depend on it before its first version is on npm.

## Canonical usage

```ts
import { createDotLayer, createScreenOverlay } from "@uptimizr/overlay";
import { createBabylonProjector } from "@uptimizr/overlay/babylon";

const projector = createBabylonProjector({ scene });
const overlay = createScreenOverlay(projector);
const cursor = createDotLayer();
overlay.addLayer(cursor);

const at = event.hitPoint ?? event.screen;
if (at) cursor.set(at);

overlay.dispose();
projector.dispose();
```

three.js: `createThreeProjector({ scene, camera, renderer })` from `@uptimizr/overlay/three`.

## Rules for agents

- World points are **canonical** (left-handed, y-up; ADR 0018), as events carry them. Never convert
  them before passing them in; the projector does.
- Three numbers are a world point, two are a place on the canvas from 0 to 1.
- Keep the core free of engine imports, and the projectors free of **runtime** engine imports. Both
  engines stay optional peer dependencies.
- A projector leaves the host's scene as it found it after `dispose()`.
- `project()` runs for every heat point on every redraw: no DOM reads and no extra allocations there.
- `isDirty()` must not change state, and must stay `true` until the draw that removes the last mark.
- A new projector shares `src/projectors/view.ts` and joins the test that puts one canonical point on
  the same pixel in every engine.

## More

- Package reference: [README.md](./README.md)
