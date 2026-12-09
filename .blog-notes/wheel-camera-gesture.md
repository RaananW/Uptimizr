---
kind: improvement
packages:
  [
    "@uptimizr/sdk-core",
    "@uptimizr/babylon",
    "@uptimizr/babylon-lite",
    "@uptimizr/three",
    "@uptimizr/playcanvas",
    "@uptimizr/r3f",
    "@uptimizr/aframe",
  ]
docs:
  - /docs/guides/events/
---

Zooming with the mouse wheel now counts as a camera gesture on Babylon.js, Babylon Lite, three.js,
PlayCanvas, react-three-fiber and A-Frame, so the navigation mix includes the most common way people
zoom on a desktop. Before, only drags and pinches were recorded.
