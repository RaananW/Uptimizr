---
kind: fix
packages: ["@uptimizr/sdk-core"]
docs:
  - /docs/connectors/sdk-core/
---

With `offload: "worker"`, a worker file that could not load, because of a wrong URL or a strict
content security policy, used to stop event delivery without any error. The SDK now notices, moves
the work to the main thread and keeps the events already in the queue.
