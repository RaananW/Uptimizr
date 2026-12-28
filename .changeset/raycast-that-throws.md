---
"@uptimizr/three": patch
"@uptimizr/r3f": patch
"@uptimizr/aframe": patch
"@uptimizr/playcanvas": patch
"@uptimizr/babylon": patch
"@uptimizr/babylon-lite": patch
"@uptimizr/sdk-core": minor
---

Keep capturing when the app's own code throws.

- An exception during one of the connector's picks, from a custom `raycast`, `gaze.probe`, `xr.raycast` or `predicate`, from an object's own `raycast` method in three.js, or from `scene.pointerDownPredicate` in Babylon.js, lost the `pointer_click`, `pointer_move`, `pointer_down`, `pointer_up` or `camera_sample` it belonged to. With `capture.gaze` on it could also keep the connector from starting, so that it captured nothing at all. The event is now sent with its position and without a hit, and a hover whose length or outcome it makes uncertain is left out. The exception is logged as a warning, the first one after each start, and no longer reaches `window.onerror`. Babylon.js also calls `scene.pointerDownPredicate` and `scene.pointerUpPredicate` itself on a press and release; an exception there still reaches the page and costs the event.
- An `actors` resolver that threw kept the connector from starting. In three.js one exception at `"frame"` cadence ended all sampling that runs per frame. It now costs only that actor that sample, and the first error of each actor is logged. This also fixes `@uptimizr/babylon-lite`.

`@uptimizr/sdk-core` exports `createPickGuard` and `PICK_FAILED` for custom collectors.
