---
kind: improvement
packages:
  - "@uptimizr/collector-server"
  - "@uptimizr/db"
  - "@uptimizr/db-postgres"
  - "@uptimizr/db-mssql"
  - "@uptimizr/db-clickhouse"
docs:
  - /docs/guides/replay/
---

Replaying a long, densely recorded session now starts almost at once. The collector reads it in pages on
every store, so it needs far less memory and keeps answering other requests in the meantime.
