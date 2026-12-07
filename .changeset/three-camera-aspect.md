---
"@uptimizr/three": minor
---

Record the camera's aspect ratio: `camera_sample` now carries `aspect` for perspective cameras, as it already does in `@uptimizr/babylon`. Replay overlays use it to place the visitor's cursor correctly in a viewport of another shape. This also applies to `@uptimizr/r3f` and `@uptimizr/aframe`, which capture through this package.
