---
"@uptimizr/heatmap": patch
---

Draw overlays correctly in right-handed Babylon scenes (`useRightHandedSystem = true`). `showWorldHeatmap`, `showGazeDome`, `showGazeSkydome` and `createBabylonHeatmapDriver` now convert the collector's left-handed data back to the scene's frame. Update together with `@uptimizr/babylon`: data that older versions recorded in a right-handed scene appears mirrored. `showGazeSkydome` also painted the heat in the wrong direction in every scene, upside down and mirrored; it now matches `showGazeDome`.
