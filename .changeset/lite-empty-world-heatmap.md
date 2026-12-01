---
"@uptimizr/react": patch
---

Fix the world heatmap panels falling back to Babylon core when a scene is registered but the panel has no hits yet. On Babylon Lite, emptying a marker that never had instances threw, so a fresh project's world, error and guardian boundary heatmaps rendered on the WebGL fallback instead of WebGPU.
