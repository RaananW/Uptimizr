---
"@uptimizr/sdk-core": patch
---

Fix `stop()` and a later `start()`. With `offload: "worker"`, a batch the worker was still sending was cut off, so `flush()` followed at once by `stop()` could lose it, `session_start` included, and a restarted client kept using the stopped worker, so nothing was sent until the page closed. `stop()` now sends `session_end` at once and then waits up to 3 seconds for the workers, one that never answers included, and `start()` opens new ones. In every mode, `start()` right after a `stop()` that was not awaited is no longer ignored when a connector is attached, and calling `stop()` twice no longer sends `session_end` twice.
