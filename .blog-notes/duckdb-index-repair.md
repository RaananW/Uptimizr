---
kind: fix
packages: ["@uptimizr/db"]
docs:
  - /docs/deploy/collector/
---

After a crash, a DuckDB file opened in another tool could make a collector stop working the next time
someone deleted an annotation, a saved analysis, a panel or a subscription, or when a subscription
fired. The collector now repairs such a file each time it starts.
