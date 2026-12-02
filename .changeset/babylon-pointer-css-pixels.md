---
"@uptimizr/babylon": patch
---

Fix pointer `screen` coordinates and the pointer-lock centre pick on high-DPI displays and scaled engines. Both now use the canvas size in CSS pixels. With `adaptToDeviceRatio` on a 2× display, `screen` previously topped out at 0.5, squashing the pointer heatmap into the top-left quarter, and the crosshair pick landed at the bottom-right corner instead of the centre.
