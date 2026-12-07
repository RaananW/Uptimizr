---
"@uptimizr/replay": minor
---

Add `replaySession` to `@uptimizr/replay/babylon` and `@uptimizr/replay/three`: replay a session in your scene, follow it while it is live and draw the visitor's pointer over it, with one call and without creating a driver or a projector. The replay has your camera until `dispose()`. Its controls are off, and afterwards they and the view your user had are restored.

The Babylon.js and three.js drivers take `onEvent(event)`, which receives every replayed event as recorded. The positional callbacks (`onPointer`, `onMeshInteraction`, `onCustom` and the others) still work there and are deprecated.
