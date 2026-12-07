---
kind: fix
packages: ["@uptimizr/babylon", "@uptimizr/heatmap"]
docs:
  - /docs/connectors/babylon/
  - /docs/guides/overlays/
---

Right-handed Babylon.js scenes (`useRightHandedSystem = true`) no longer show up mirrored in the
dashboard's heatmaps, scene backdrops and replays. Sessions recorded before the update stay mirrored
there, so look at dates after it; the docs list what else to redo.
