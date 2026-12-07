---
"@uptimizr/heatmap": patch
---

Fix Babylon overlays that were missing or white. `showGazeDome` and `showWorldHeatmap` disappeared whenever the world origin was outside the camera's view, and `showGazeSkydome` was washed out to white instead of showing the heat colors.
