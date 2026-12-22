# @uptimizr/overlay

> Uptimizr: analytics for 3D scenes on the web, like web analytics but for 3D applications.
>
> [Live demo](https://demo.uptimizr.com) · [Docs](https://www.uptimizr.com/docs/guides/screen-overlay/) · [GitHub](https://github.com/RaananW/Uptimizr)

Marks on top of a 3D scene, drawn on a transparent 2D canvas: dots, ripples, labels and heat that
stay on their world position while the camera moves. The scene itself is never changed.

```bash
npm install @uptimizr/overlay
```

The [guide](https://www.uptimizr.com/docs/guides/screen-overlay/) has the same material with more
explanation. For a heatmap of what visitors clicked, use `showScreenHeatmap` from
`@uptimizr/heatmap/screen`, which loads the data and draws it with this package. For the pointer and clicks of one visitor, use the
`overlay` option of `replaySession` from [`@uptimizr/replay`](https://www.npmjs.com/package/@uptimizr/replay).

The core knows no engine. A small **projector** connects it to one:

| Engine       | Import                           |
| ------------ | -------------------------------- |
| Babylon.js   | `@uptimizr/overlay/babylon`      |
| Babylon Lite | `@uptimizr/overlay/babylon-lite` |
| three.js     | `@uptimizr/overlay/three`        |
| PlayCanvas   | `@uptimizr/overlay/playcanvas`   |

The engines are optional peer dependencies, and the package has no other dependencies. The projectors only read
your scene. The one for Babylon Lite imports four small functions of the engine, the others import no engine code.

## Usage

```ts
import { createDotLayer, createRippleLayer, createScreenOverlay } from "@uptimizr/overlay";
import { createThreeProjector } from "@uptimizr/overlay/three";

const projector = createThreeProjector({ scene, camera, renderer });
const overlay = createScreenOverlay(projector);

const cursor = createDotLayer();
const clicks = createRippleLayer();
overlay.addLayer(clicks);
overlay.addLayer(cursor, 1); // a higher zIndex is drawn on top

cursor.set([1.5, 0.5, 2]); // a world point
clicks.add([0.5, 0.5]); // the center of the canvas

overlay.setVisible(false);
overlay.dispose();
projector.dispose(); // you created it, so you dispose it
```

With Babylon.js, use `createBabylonProjector({ scene })`, and with Babylon Lite
`createBabylonLiteProjector({ scene })`. They follow the camera the scene renders with; pass `camera` to pin
one. With PlayCanvas, use `createPlayCanvasProjector({ app, camera })`, where `camera` is the entity with the
camera component.

## Points

A layer takes either kind of point, in the form Uptimizr events carry them:

- `[x, y, z]`: a world point in the **canonical** frame (left-handed, y-up), like `hitPoint`. The
  projector converts it for a right-handed engine. To mark a position you read from a three.js object or a
  PlayCanvas entity, negate its `z` first.
- `[x, y]`: a place on the canvas from 0 to 1, with the origin at the top left, like `screen`. It does
  not move with the camera.

A world point behind the camera or outside its frustum is not drawn. Marks are drawn on top of the
scene, so geometry does not hide them.

## Layers

| Layer                 | Draws                             | Methods                          | Options                            |
| --------------------- | --------------------------------- | -------------------------------- | ---------------------------------- |
| `createDotLayer()`    | One dot that moves                | `set(point)`, `clear()`          | `color`, `radius`                  |
| `createRippleLayer()` | Rings that grow and fade          | `add(point)`, `clear()`          | `color`, `radius`, `durationMs`    |
| `createLabelLayer()`  | One line of text above a point    | `set(point, text)`, `clear()`    | `color`, `background`              |
| `createHeatLayer()`   | Heat that adds up at close points | `add(point, weight?)`, `clear()` | `radius`, `opacity`, `max`, `ramp` |

Heat is colored relative to the hottest spot in view, so colors shift as the camera moves. Set `max`
to the summed weight that should get the hottest color to keep them fixed. Every point is projected
again when the view changes: about 1 ms per 1,000 points on a desktop computer, and nothing while the
view is still. Heat with only canvas positions isn't rebuilt when the camera moves.

For your own drawing, implement `OverlayLayer`. `draw(ctx, projector, nowMs)` works in CSS pixels, and
`isDirty(nowMs)` returns `true` while the layer must be drawn again although the view is still.

## Behavior

- **Placement:** the canvas is inserted right after the scene canvas and follows its position, size and
  device pixel ratio. It ignores pointer events and carries `data-uptimizr-overlay`.
- **Redraws** happen after a render in which the camera, viewport or canvas size changed, or while a
  layer is dirty. Apps that render on demand are covered: the overlay checks on animation frames while
  the engine is idle.
- **three.js:** the projector wraps `scene.onAfterRender`, keeps calling your own callback and restores
  it on `dispose()`. Only renders of the given camera to the canvas count as frames. If a
  post-processing chain renders the scene into a target, the overlay still follows, but marks can trail
  the camera by one frame.
- **Babylon Lite:** callbacks can't be removed from a scene. The first projector adds one, which all later ones
  share. After `dispose()` it does nothing and holds no reference to the projector.

Limits: the overlay can't show while the scene canvas alone is in fullscreen (put its container in
fullscreen instead), does not follow a CSS `transform` on the canvas itself, and does not support
WebXR. A scrolling container clips it only if the container is positioned (`position: relative`).

## Develop

```bash
pnpm --filter @uptimizr/overlay build
pnpm --filter @uptimizr/overlay typecheck
pnpm --filter @uptimizr/overlay test
```

## License

[Apache-2.0](./LICENSE) © Uptimizr.
