---
"@uptimizr/collector-server": patch
"@uptimizr/db": patch
"@uptimizr/db-clickhouse": patch
"@uptimizr/db-mssql": patch
---

Keep secrets out of error messages in more cases. When the ClickHouse URL or the SQL Server connection string is malformed, for example because of an unescaped `/` in the password or a wrong separator, the collector and the `uptimizr` CLI no longer print it with the password. `list-keys` and `revoke-key` show the store's host and database only when both are plain names. Every CLI command now refuses an API key that was pasted in place of an id, without repeating it. `list-keys` and `revoke-key` also run on Node 22.0 now.

`createDuckdbClient` releases the database file when opening it fails halfway, so the same process can try again.
