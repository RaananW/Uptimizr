---
kind: fix
packages: ["@uptimizr/babylon-lite", "@uptimizr/replay", "@uptimizr/overlay", "@uptimizr/heatmap"]
docs:
  - /docs/connectors/babylon-lite/
---

Babylon Lite apps bundled with the right-handed `babylon-lite-rh` condition were recorded mirrored. Recording, replay
and heatmaps now work in them, without any setting. Update the packages together; older sessions stay mirrored.
