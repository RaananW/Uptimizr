---
"@uptimizr/react": minor
"@uptimizr/dashboard": minor
---

The flow Sankey now renders on Babylon Lite over WebGPU, with the lazy Babylon core fallback (ADR 0056). On the core fallback, switching a 3D panel's structure (the world heatmap's Spheres/Cubes, the flow's Two-stage view, a new cell size) no longer leaves a blank panel: every rebuild now gets a fresh canvas instead of the one whose WebGL context the previous engine released.
