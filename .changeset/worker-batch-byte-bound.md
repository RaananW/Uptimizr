---
"@uptimizr/sdk-core": patch
---

Fix `offload: "worker"` losing a backlog of large events. The worker posted up to 1,000 events in one request, however large, so after an outage a batch could pass the collector's 1 MiB body limit and be dropped with a `413`. The worker now splits a batch over about 900 KB and posts the parts in order. When a part fails, only that part and what follows it are retried.
