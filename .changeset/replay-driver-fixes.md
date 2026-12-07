---
"@uptimizr/replay": patch
---

- Calling `seek()`, `stop()`, `play()` or `append()` from a driver callback no longer skips, repeats or endlessly replays events. `pause()` in a callback stops the playback at that event.
- Replay in right-handed Babylon.js scenes (`useRightHandedSystem`) is right for every session: those recorded before and after `@uptimizr/babylon` converted their coordinates, and those from other engines. Overlay marks are no longer mirrored there.
- The Babylon.js driver applies the recorded field of view, replays with the first of `scene.activeCameras` if there are several, and turns free cameras to the right point while they move.
