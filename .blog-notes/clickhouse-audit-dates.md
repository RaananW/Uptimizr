---
kind: fix
packages: ["@uptimizr/db-clickhouse", "@uptimizr/collector-server"]
docs:
  - /docs/deploy/collector/
---

On ClickHouse 26.8 and later, the agent audit log stored dates tens of thousands of years ahead, so time
filters didn't work and old rows were never cleaned up. The dates are right again, also for the rows
that are already stored.
