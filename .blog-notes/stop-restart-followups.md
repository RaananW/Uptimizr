---
kind: fix
packages: ["@uptimizr/sdk-core"]
docs:
  - /docs/connectors/sdk-core/
---

With `offload: "worker"`, a client that is restarted in another scene no longer files the last events of
the previous run under the new scene.
