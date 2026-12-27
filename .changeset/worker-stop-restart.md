---
"@uptimizr/sdk-core": patch
---

Fix two ways `offload: "worker"` lost events around `stop()`. A batch the worker was still sending was cut off, so `flush()` followed at once by `stop()` could lose it, `session_start` included; `stop()` now gives it up to 3 seconds to finish and sends it on the main thread if the worker cannot. And after `stop()`, a later `start()` kept using the stopped worker, so nothing was sent until the page closed; it now opens a new one.
