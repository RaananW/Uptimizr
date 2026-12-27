---
"@uptimizr/db": minor
"@uptimizr/db-postgres": minor
"@uptimizr/db-mssql": minor
"@uptimizr/db-clickhouse": minor
"@uptimizr/collector-server": patch
---

Read a session for replay in pages instead of all at once, on every store. The first events of a long session arrive right away, the collector no longer holds the whole session in memory, and it keeps answering other requests while it reads. No query stays open while a slow client consumes the stream. `@uptimizr/db` exports the shared pager (`readSessionPages`) for store implementations.

**Plan a pause on Postgres and SQL Server if you track nodes.** The first start after the upgrade builds a new index on `node_samples`, and the collector accepts no requests until that is done: about 8 seconds for 4.6 million samples on Postgres in our test, where the index took 159 MB of disk. Other running collectors can't store node samples in the meantime, and on SQL Server an event batch with node samples that waits longer than 15 seconds is lost, so upgrade in a quiet period. Raise your supervisor's startup limit, because an interrupted build starts again from the beginning. The collector prints a line before and after the build. See "Upgrades that build an index" in the collector docs.

`migratePostgres` and `migrateMssql` take an `onProgress` callback for those lines, and say when they wait for another instance. SQL Server migrations no longer stop at the driver's 15-second limit; they fail if they wait more than two minutes for a table in use (`lockTimeoutMs`).
