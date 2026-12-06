---
"@uptimizr/sdk-core": minor
"@uptimizr/babylon-lite": patch
"@uptimizr/web-export": patch
---

Add `client.pause()`, `client.resume()` and `client.isPaused`. Pausing holds capture without ending the session, for example while the app replays a recorded session or runs a cutscene in the same scene. Events queued before the pause are sent. Nothing captured during it is, and open measurements such as a hover are dropped. A scene or window size that changed meanwhile is reported once on `resume()`. Collectors are stopped by `pause()` and started again by `resume()`, with `ctx.resumed` set; a collector whose objects must outlive a pause can return a `pause()` method from `start()`. The web-export connectors use that to keep their engine bridge, and the Babylon Lite connector installs its frame hook only once.
