---
"@uptimizr/replay": minor
---

Add `<uptimizr-replay-controls>` at `@uptimizr/replay/controls`, a control bar for a replay: play and pause, speed, a timeline with marks for interactions, custom events, scene changes and errors, a **LIVE** button, and one that closes the replay. It needs no framework, works with the keyboard and a strict Content-Security-Policy, and is light or dark like your page.

In the script-tag build, it is `UptimizrReplay.createReplayControls(replay)`.

`ReplaySession` and `ReplayPlayer` now have `events` and `startTs`, and report `playing` when playback starts or stops. `ReplaySession` also has `isDisposed`, and reports `dispose` after it has given everything back.
