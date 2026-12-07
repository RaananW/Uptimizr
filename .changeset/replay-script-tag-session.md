---
"@uptimizr/replay": minor
---

The script-tag build can follow a live session and draw over the scene. `UptimizrReplay.replayInScene` now runs on
`replaySession` and takes its options, such as `live`, `overlay`, `client`, `signal` and `onEvent`, and `getToken`
in place of `apiKey`. It returns the full session with `dispose()`.

While a session plays, the camera's own controls are off. Your user can move the camera again whenever playback is
paused, stopped or complete. A session without events is now a console warning, not an error.

`createCollectorSource` takes `onMalformedLine`, which reports stored events that were skipped.
