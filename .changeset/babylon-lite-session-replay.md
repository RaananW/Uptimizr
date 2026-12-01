---
"@uptimizr/react": minor
"@uptimizr/dashboard": minor
"@uptimizr/replay": minor
---

Session replay now renders on Babylon Lite over WebGPU, with the lazy Babylon core fallback (ADR 0056), so every dashboard 3D panel is on Lite. Playback, live follow, the follow camera, labels and loading a `.glb` model behave the same on both engines; a paused replay on Lite stops drawing frames until something changes. `@uptimizr/replay/babylon-lite` gains `loadSceneBackdrop(scene, source, options?)`, the Lite counterpart of the Babylon backdrop loader: it loads a `.glb`/`.gltf` (URL, `File` or bytes) into a Lite scene without taking over its camera or clear color, and `dispose()` removes it.
