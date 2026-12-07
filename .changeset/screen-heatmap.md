---
"@uptimizr/heatmap": minor
---

Add `showScreenHeatmap` at `@uptimizr/heatmap/screen`: what visitors clicked, as soft 2D heat over your running scene. It stays on the objects while the camera moves, adds nothing to the scene and works with every engine that has an `@uptimizr/overlay` projector, including three.js. With `kind: "pointer"` it shows screen positions instead, for scenes with a fixed camera. `fetchScreenHeatmap` loads the data alone.

The package now depends on `@uptimizr/overlay`, and its color ramp comes from there. Exports and colors are unchanged.
