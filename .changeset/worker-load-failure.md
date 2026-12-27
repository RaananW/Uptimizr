---
"@uptimizr/sdk-core": patch
---

Fix `offload: "worker"` delivering nothing when the worker file does not load, for example because its URL is wrong or a `worker-src` policy blocks it. The browser reports that after the worker is created, and `flush()` and `stop()` then never settled. The client now switches to the main thread for sending and aggregation, and keeps the events that were waiting. A worker that stops part-way through a large batch no longer causes the parts already accepted to be sent again.
