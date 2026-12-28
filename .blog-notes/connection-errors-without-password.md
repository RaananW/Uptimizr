---
kind: fix
packages:
  - "@uptimizr/collector-server"
  - "@uptimizr/db-clickhouse"
  - "@uptimizr/db-mssql"
  - "@uptimizr/db-postgres"
docs:
  - /docs/deploy/collector/
---

After common mistakes in a Postgres, SQL Server or ClickHouse address, such as an unescaped `/` in the
password or a wrong separator, the collector and the `uptimizr` CLI no longer print the password along
with the error.
