---
"@uptimizr/db": minor
"@uptimizr/db-postgres": minor
"@uptimizr/db-mssql": minor
"@uptimizr/db-clickhouse": minor
"@uptimizr/collector-server": patch
---

Return the events of a session in the order the client sent them, also within a millisecond, on every store.

On Postgres, SQL Server and ClickHouse, events with the same `ts` came back in any order. A replay could show a custom event before the click that triggered it, or start with something other than `session_start`. DuckDB already kept the order. The session trajectory and the aggregate paths now order such samples the same way.

**Upgrading:** the first start adds the column `event_order` to `events` and `node_samples` on these three stores. It rewrites no rows, so it takes a moment on a table of any size. On Postgres and SQL Server it needs each table to itself for that moment: while a long query or a backup reads the table, the collector says that it is waiting, tries again every few seconds, and stops with an error after two minutes. The previous version keeps working on the upgraded database.

Events stored before the upgrade have a stable order now, with `session_start` first and `session_end` last in their millisecond and batches in order of arrival. The original order inside a batch was never recorded, so it can't be restored.

New in `@uptimizr/db`: `reserveEventOrder` numbers the events of a batch, and `diffSessionOrder` checks the order on a store. If you maintain a store or a dialect of your own: `Dialect` has the new required member `storedOrder`, and the built-in Postgres, SQL Server and ClickHouse dialects now read the columns `inserted_at` and `event_order` of `events`. `migratePostgres` takes `lockTimeoutMs`.
