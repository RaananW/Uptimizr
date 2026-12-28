---
"@uptimizr/three": patch
"@uptimizr/r3f": patch
"@uptimizr/aframe": patch
"@uptimizr/playcanvas": patch
"@uptimizr/babylon": patch
"@uptimizr/sdk-core": minor
---

Keep the event when the app's own pick code throws. An exception from a custom `raycast`, `gaze.probe`, `xr.raycast` or `predicate`, from an object's own `raycast` method in three.js, or from `scene.pointerDownPredicate` in Babylon.js lost the `pointer_click`, `pointer_move`, `pointer_down`, `pointer_up` or `camera_sample` it belonged to. With `capture.gaze` on it could also keep the connector from starting, so that it captured nothing at all. The event is now sent with its position and without a hit, the first failure after each start is logged as a warning, and a hover whose length or outcome it makes uncertain is left out. `@uptimizr/sdk-core` exports what the connectors share for this: `createPickGuard`, `PICK_FAILED` and `createHoverTracker`.
