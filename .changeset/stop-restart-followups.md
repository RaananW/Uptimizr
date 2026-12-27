---
"@uptimizr/sdk-core": patch
---

Three small fixes to `stop()`. With `offload: "worker"`, the last connector events of a run keep its scene, url and page data when `start()` follows before they are back from the worker. `stop()` no longer waits for a main-thread request that a `flush()` made while the client was stopped. And a custom `transport` that refuses the last batch is no longer given it twice when a connector is attached.
