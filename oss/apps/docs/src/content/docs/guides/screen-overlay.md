---
title: Draw marks over a scene
description: Draw dots, ripples, labels and heat at world positions over a Babylon.js, Babylon Lite, three.js or PlayCanvas scene with @uptimizr/overlay.
lastUpdated: 2026-12-07
---

`@uptimizr/overlay` draws on a transparent 2D canvas over your scene. Marks stay on their world position
while the camera moves, and nothing is added to the scene itself. Use it to show where visitors clicked, or
to label an object.

To show a heatmap of what your visitors clicked, you don't need to build it from these parts:
[`showScreenHeatmap`](/docs/guides/overlays/#heatmap-over-the-scene) loads the data and draws it in one call.
That page also helps you choose between heat over the scene and voxels inside it. Use `createHeatLayer`, below,
for heat from your own data.

To show the pointer and clicks of one visitor, use the
[`overlay` option of session replay](/docs/guides/replay/#drawing-over-the-scene), which draws with this package.

## Example

```bash
npm install @uptimizr/overlay
```

A **projector** connects the overlay to your engine. This is three.js:

```ts
import { createDotLayer, createRippleLayer, createScreenOverlay } from "@uptimizr/overlay";
import { createThreeProjector } from "@uptimizr/overlay/three";

const projector = createThreeProjector({ scene, camera, renderer });
const overlay = createScreenOverlay(projector);

const cursor = createDotLayer();
const clicks = createRippleLayer();
overlay.addLayer(clicks);
overlay.addLayer(cursor, 1); // a higher number is drawn on top

cursor.set([1.5, 0.5, 2]); // a world position
clicks.add([0.5, 0.5]); // the center of the canvas

// When you are done:
overlay.dispose();
projector.dispose();
```

With Babylon.js, only the projector changes:

```ts
import { createBabylonProjector } from "@uptimizr/overlay/babylon";

const projector = createBabylonProjector({ scene });
```

The same goes for Babylon Lite:

```ts
import { createBabylonLiteProjector } from "@uptimizr/overlay/babylon-lite";

const projector = createBabylonLiteProjector({ scene });
```

Both follow the camera the scene renders with. Pass `camera` to use a specific one.

With PlayCanvas, pass the app and the entity that has the camera component:

```ts
import { createPlayCanvasProjector } from "@uptimizr/overlay/playcanvas";

const projector = createPlayCanvasProjector({ app, camera: cameraEntity });
```

## Positions

| You pass    | It means                                                                              |
| ----------- | ------------------------------------------------------------------------------------- |
| `[x, y, z]` | A world position, as `hitPoint` in an Uptimizr event.                                 |
| `[x, y]`    | A place on the canvas, from 0 to 1 starting at the top left, as `screen` in an event. |

World positions are **left-handed with Y up**, as all Uptimizr events are. The projector converts them for
your engine. To mark a position you read from a three.js object or a PlayCanvas entity, negate its `z` first.
In three.js:

```ts
const p = mesh.getWorldPosition(new THREE.Vector3());
cursor.set([p.x, p.y, -p.z]);
```

## Layers

| Layer                 | Draws                             | Methods                          | Options                            |
| --------------------- | --------------------------------- | -------------------------------- | ---------------------------------- |
| `createDotLayer()`    | One dot that moves                | `set(point)`, `clear()`          | `color`, `radius`                  |
| `createRippleLayer()` | Rings that grow and fade          | `add(point)`, `clear()`          | `color`, `radius`, `durationMs`    |
| `createLabelLayer()`  | One line of text above a point    | `set(point, text)`, `clear()`    | `color`, `background`              |
| `createHeatLayer()`   | Heat that adds up at close points | `add(point, weight?)`, `clear()` | `radius`, `opacity`, `max`, `ramp` |

`overlay.addLayer()` returns a function that removes the layer, and `overlay.setVisible(false)` hides all of
them.

Heat is colored relative to the hottest spot in view, so colors shift as the camera moves. To keep them
fixed, set `max` to the total weight that should get the hottest color.

For your own drawing, pass an object with a `draw(ctx, projector, nowMs)` method. It works in CSS pixels, and
`projector.project([x, y, z])` tells you where a world position is, or `null` if it isn't visible. While the
layer needs to be drawn again although the camera is still, return `true` from `isDirty(nowMs)`.

## Good to know

- Marks are drawn on top of everything, so an object in front doesn't hide them.
- The overlay ignores the pointer, so your controls keep working. It redraws only when the view or a layer
  changes.
- With many heat points, a moving camera costs about 1 ms per 1,000 points and frame on a desktop computer.
- If three.js renders through a post-processing chain, marks can trail the camera by one frame.
- For fullscreen, put the element around the canvas in fullscreen, not the canvas itself.
- WebXR and a CSS `transform` on the canvas itself aren't supported.
