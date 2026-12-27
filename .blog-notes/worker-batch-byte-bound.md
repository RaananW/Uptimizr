---
kind: fix
packages: ["@uptimizr/sdk-core"]
docs:
  - /docs/connectors/sdk-core/
---

With `offload: "worker"`, a backlog of large events, such as errors with long stack traces collected
during an outage, is now sent in several requests. Before, it could go out as one request that the
collector refused for its size, and those events were lost.
