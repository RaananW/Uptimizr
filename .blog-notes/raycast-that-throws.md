---
kind: fix
packages:
  [
    "@uptimizr/three",
    "@uptimizr/r3f",
    "@uptimizr/aframe",
    "@uptimizr/playcanvas",
    "@uptimizr/babylon",
  ]
docs:
  - /docs/connectors/three/#if-a-raycast-throws
  - /docs/connectors/playcanvas/#raycast-probes
  - /docs/connectors/babylon/#if-a-pick-throws
---

A bug in your own raycast or predicate no longer costs you the click. The event still arrives, without the
object it hit, and the first error is logged so you can find it.
