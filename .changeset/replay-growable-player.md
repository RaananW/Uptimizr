---
"@uptimizr/replay": minor
---

`ReplayPlayer` can follow a session that is still being recorded. Pass `live: true` and hand it new events with `append()`: the playhead stays `liveDelayMs` (default 6000) behind the newest event, `pause()` and `seek()` switch to review, and `goLive()` returns to the live edge. `end()` finishes a session whose `session_end` never arrived. The player also gains `setSpeed()`, `elapsedMs`, `speed` and `on()` listeners, described by the new `ReplayController` type. `seek()` during playback now continues from the new position; before, the next frame undid it.
