---
kind: improvement
packages: ["@uptimizr/three", "@uptimizr/playcanvas"]
docs:
  - /docs/guides/mesh-tracking/
---

Hover capture is now cheaper on three.js and PlayCanvas: it casts at most one ray every 100 ms while the
pointer moves, instead of one per move, and still catches a pointer that comes to rest. Tune it with
`hoverDwell.pickIntervalMs`.
