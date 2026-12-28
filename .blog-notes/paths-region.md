---
kind: improvement
packages: ["@uptimizr/collector-server"]
docs:
  - /docs/api/query/
---

You can now ask which routes visitors took through one part of a scene. `GET /api/v1/paths` accepts
`region`, as a box or as the name of a region you registered, and returns only the steps inside it.
