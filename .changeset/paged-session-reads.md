---
"@uptimizr/db": minor
"@uptimizr/db-postgres": minor
"@uptimizr/db-mssql": minor
"@uptimizr/db-clickhouse": minor
"@uptimizr/collector-server": patch
---

Read a session for replay in pages instead of all at once, on every store. The first events of a long session arrive right away, the collector no longer holds the whole session in memory, and it keeps answering other requests while it reads. No query stays open while a slow client consumes the stream. `@uptimizr/db` exports the shared pager (`readSessionPages`) for store implementations.

Postgres and SQL Server get a new index on `node_samples`. The first start after the upgrade builds it, and the collector accepts no requests until that is done: about 8 seconds for 4.6 million samples on Postgres in our test. SQL Server migrations no longer stop at the driver's 15-second limit.
