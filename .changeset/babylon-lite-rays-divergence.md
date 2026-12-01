---
"@uptimizr/react": minor
"@uptimizr/dashboard": minor
---

The click rays and gaze-vs-click divergence panels now render on Babylon Lite over WebGPU, with the same lazy Babylon core fallback as the world heatmap panels (ADR 0056). On Lite, hovering a divergence marker names its layer. The Lite panels on a page now share one WebGPU engine and device, each drawing to its own canvas, instead of one device per panel, which saves GPU memory and shares pipelines and buffers between panels.
