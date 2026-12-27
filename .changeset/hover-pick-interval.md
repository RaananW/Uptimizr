---
"@uptimizr/three": minor
"@uptimizr/playcanvas": minor
---

Bound the raycasts that hover-dwell capture runs on three.js and PlayCanvas. With `capture.hoverDwell` on, the connectors cast a ray on every pointer move. They now cast at most one per `hoverDwell.pickIntervalMs` (new option, default `100`), plus one on the next frame once the pointer comes to rest, so `dwellMs` is accurate to about that interval. This matches the Babylon.js connector. react-three-fiber and A-Frame get the default through `@uptimizr/three`.
