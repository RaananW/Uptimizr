---
kind: feature
packages: ["@uptimizr/replay"]
docs:
  - /docs/guides/replay/
---

`ReplayPlayer` can now follow a session while the visitor is still in your scene: hand it new events with
`append()` and it plays them smoothly a few seconds behind. Look back at any moment, then call `goLive()`
to catch up again.
