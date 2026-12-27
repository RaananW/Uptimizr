---
kind: fix
packages:
  - "@uptimizr/collector-server"
  - "@uptimizr/db-clickhouse"
  - "@uptimizr/db-mssql"
docs:
  - /docs/deploy/collector/
---

If your ClickHouse URL or SQL Server connection string has a mistake in it, the collector and the
`uptimizr` CLI no longer print the password along with the error.
