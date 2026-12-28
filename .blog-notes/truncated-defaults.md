---
kind: fix
packages: ["@uptimizr/collector-server", "@uptimizr/mcp"]
docs:
  - /docs/api/query/
---

An answer cut by a metric's own default row limit now says so. Until now an agent could be told that
the busiest 25 meshes, or a third of all camera paths, were the complete result.
