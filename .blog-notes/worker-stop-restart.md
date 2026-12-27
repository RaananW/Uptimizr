---
kind: fix
packages: ["@uptimizr/sdk-core"]
docs:
  - /docs/connectors/sdk-core/
---

With `offload: "worker"`, stopping the client no longer cuts off a batch that is still being sent, and
a client that is stopped and started again delivers its events right away.
