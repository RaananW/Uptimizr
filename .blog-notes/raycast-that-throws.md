---
kind: fix
packages:
  [
    "@uptimizr/three",
    "@uptimizr/r3f",
    "@uptimizr/aframe",
    "@uptimizr/playcanvas",
    "@uptimizr/babylon",
    "@uptimizr/babylon-lite",
  ]
docs:
  - /docs/connectors/three/#if-a-raycast-throws
  - /docs/connectors/playcanvas/#raycast-probes
  - /docs/connectors/babylon/#if-a-pick-throws
  - /docs/guides/mesh-tracking/#engine-support
---

A bug in your own raycast or predicate no longer costs you the click. The event still arrives, without the
object it hit, and the first error is logged so you can find it. A scene actor resolver that throws no longer
stops the rest of the capture either.
