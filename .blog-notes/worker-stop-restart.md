---
kind: fix
packages: ["@uptimizr/sdk-core"]
docs:
  - /docs/connectors/sdk-core/
---

A client that is stopped and started again right away, as when a component remounts, now records the
new run too. With `offload: "worker"`, stopping also no longer cuts off a batch that is still being sent.
