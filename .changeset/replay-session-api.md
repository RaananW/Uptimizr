---
"@uptimizr/replay": minor
---

Add `createReplaySession`, which replays a session in your scene with one call: it loads the events, plays them through a driver, follows the session while it is live, and pauses your own SDK client until `dispose()`. With a projector from `@uptimizr/overlay` it also draws the visitor's cursor, click ripples, the name of the mesh they use and heat so far over the scene. `ReplayDriver` gains an optional `dispose()`.
