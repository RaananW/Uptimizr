---
"@uptimizr/react": minor
"@uptimizr/dashboard": minor
---

The world heatmap panels (pointer, gaze, performance, error and guardian boundary) now render on Babylon Lite over WebGPU, with a render chunk about 13 times smaller than before. Browsers without a WebGPU adapter fall back to Babylon core over WebGL. The fallback loads only when it's needed, so neither engine is in the initial bundle. `@babylonjs/lite` is a new optional peer of `@uptimizr/react`: install it alongside `@babylonjs/core` and `@babylonjs/loaders` (ADR 0056).
