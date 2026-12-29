---
kind: fix
packages: ["@uptimizr/collector-server"]
docs:
  - /docs/api/query/
---

A summary now gives every row a name of its own. Ask an agent which input sources your meshes are used
with, and it reads `door · mouse` and `door · touch` instead of `door` twice.
