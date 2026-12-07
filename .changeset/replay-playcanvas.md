---
"@uptimizr/replay": minor
---

Add `replaySession` to `@uptimizr/replay/playcanvas`: replay a session in your PlayCanvas app, follow it while it is live and draw the visitor's pointer over it, with one call. Pass the scripts that move your camera as `controls`. They are off until `dispose()`, which also restores the view your user had.

The PlayCanvas driver takes `onEvent(event)`, which receives every replayed event as recorded. The positional callbacks (`onPointer`, `onMeshInteraction`, `onCustom` and the others) still work and are deprecated. The driver also replays views straight down or up, and cameras with `horizontalFov`, correctly.
