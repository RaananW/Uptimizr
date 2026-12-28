---
"@uptimizr/collector-server": patch
"@uptimizr/db": patch
"@uptimizr/db-clickhouse": patch
"@uptimizr/db-mssql": patch
"@uptimizr/db-postgres": patch
---

Keep passwords out of error messages after common mistakes in a store's address: an unescaped `/`, `?` or `#` in a ClickHouse password, a `,` or a space instead of `;` before `Password=` in a SQL Server connection string, or a Postgres address without `postgres://`. The collector and the `uptimizr` CLI now refuse such a setting with a message that doesn't repeat it. This can't cover every mistake, so still treat logs as sensitive if a store address was wrong.

`list-keys` and `revoke-key` show the store's host, database and schema only when all of them are plain names. The CLI refuses an argument that contains an API key (`utk_…`), without repeating it. `list-keys` and `revoke-key` also run on Node 22.0 now.

`createDuckdbClient` releases the database file when opening it fails halfway, so the same process can try again.
