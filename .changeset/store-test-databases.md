---
---

The live store suites of `@uptimizr/db-postgres`, `@uptimizr/db-mssql` and `@uptimizr/db-clickhouse` use a database of their own per run, so several runs can share a server, and ClickHouse has a live store suite for API keys, the scene registry and the audit log. Tests and docs only; nothing is released.
