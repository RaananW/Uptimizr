# @uptimizr/overlay

## 0.2.2

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.

## 0.2.1

### Patch Changes

- 97c1971: Support right-handed builds of Babylon Lite (the `babylon-lite-rh` bundler condition). The connector recorded them mirrored along Z with the camera looking the wrong way, and replay, overlay and heatmaps assumed a left-handed scene. All four now detect the build and convert. Left-handed builds, the default, behave as before.

  **If your app uses a right-handed build:** update these packages together. Sessions recorded before stay wrong and can't be repaired, so look at dates after the update or use a new scene id. Upload the scene proxy again, and register scene regions again with Z negated (`[minX, minY, -maxZ, maxX, maxY, -minZ]`).

## 0.2.0

### Minor Changes

- 7fbb50f: Add `createPlayCanvasProjector({ app, camera })` at `@uptimizr/overlay/playcanvas`, to draw marks over a PlayCanvas scene.
- f088179: Replay and follow a session in a Babylon Lite scene with one call: `replaySession` from `@uptimizr/replay/babylon-lite`. It works as it does for Babylon.js and three.js, with an `ArcRotateCamera` or a `FreeCamera`. Until `dispose()` the camera ignores its controls and your own code. The projector for the overlay is also available on its own, as `createBabylonLiteProjector` from `@uptimizr/overlay/babylon-lite`.

  `createBabylonLiteReplayDriver` takes `onEvent`, which gets every replayed event, and can move a `FreeCamera`. `camera` is now optional. The positional callbacks (`onPointer`, `onCustom`, …) still work but are deprecated. Samples of an actor's children (`childPath`) no longer move the actor itself.

### Patch Changes

- e1cd371: A heat layer that has only canvas positions is no longer rebuilt when the camera moves.
