---
kind: fix
packages:
  - "@uptimizr/collector-server"
  - "@uptimizr/db"
  - "@uptimizr/db-postgres"
  - "@uptimizr/db-mssql"
  - "@uptimizr/db-clickhouse"
docs:
  - /docs/guides/replay/
  - /docs/deploy/collector/
---

A replay from Postgres, SQL Server or ClickHouse now has events of the same millisecond in the order they
happened, such as a click and the custom event it triggers. Before, they could come back swapped. DuckDB
already kept the order.
