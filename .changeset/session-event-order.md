---
"@uptimizr/db": minor
"@uptimizr/db-postgres": minor
"@uptimizr/db-mssql": minor
"@uptimizr/db-clickhouse": minor
"@uptimizr/collector-server": patch
---

Return the events of a session in the order the client sent them, also within a millisecond, on every store.

On Postgres, SQL Server and ClickHouse, events with the same `ts` came back in any order. A replay could show a custom event before the click that triggered it, or start with something other than `session_start`. DuckDB already kept the order. The session trajectory and the aggregate paths now order such samples the same way.

**Upgrading:** the first start adds the column `event_order` to `events` and `node_samples` on these three stores. It rewrites no rows, so it takes a moment on a table of any size. On Postgres and SQL Server it needs each table to itself for that moment: while a long query reads the table, or a `pg_dump` on Postgres, the collector says that it is waiting, tries again every few seconds, and stops with an error after two minutes. Collectors that are already running can store events in the meantime. The previous version keeps working on the upgraded database.

**Starting a collector on Postgres** no longer stops the others. Every start used to lock `events` against writes for a moment, and during a `pg_dump` until the dump was done. Now a start skips the indexes, columns and views that exist, so an up-to-date collector starts at once, also while a dump or a long query is running. If an upgrade has to change a table that is in use, running collectors wait for a few seconds at most. If the table stays in use for two minutes, the start stops with an error. Before, it waited without a limit.

**On SQL Server, replays are read more slowly:** about 6 ms more for each 1,000 events, because the store now sorts them.

Events stored before the upgrade have a stable order now, with `session_start` first and `session_end` last in their millisecond and batches in order of arrival. The original order inside a batch was never recorded, so it can't be restored.

New in `@uptimizr/db`: `reserveEventOrder` numbers the events of a batch, and `diffSessionOrder` checks the order on a store. `Dialect` has the new optional member `storedOrder`, and `sentOrder` makes the `ORDER BY` terms from it. A dialect without it orders by `ts` alone, as before. If you run the built-in Postgres, SQL Server or ClickHouse dialect on tables of your own, add the columns `inserted_at` and `event_order` to `events`, or leave `storedOrder` out of the dialect. `migratePostgres` takes `lockTimeoutMs`.
