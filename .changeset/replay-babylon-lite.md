---
"@uptimizr/replay": minor
"@uptimizr/overlay": minor
---

Replay and follow a session in a Babylon Lite scene with one call: `replaySession` from `@uptimizr/replay/babylon-lite`. It works as it does for Babylon.js and three.js, with an `ArcRotateCamera` or a `FreeCamera`. Until `dispose()` the camera ignores its controls and your own code. The projector for the overlay is also available on its own, as `createBabylonLiteProjector` from `@uptimizr/overlay/babylon-lite`.

`createBabylonLiteReplayDriver` takes `onEvent`, which gets every replayed event, and can move a `FreeCamera`. `camera` is now optional. The positional callbacks (`onPointer`, `onCustom`, …) still work but are deprecated. Samples of an actor's children (`childPath`) no longer move the actor itself.
