---
"@uptimizr/collector-server": minor
"@uptimizr/db": minor
"@uptimizr/db-postgres": minor
"@uptimizr/db-mssql": minor
"@uptimizr/db-clickhouse": minor
---

Add `uptimizr list-keys [projectId]` and `uptimizr revoke-key <keyId>` on all four stores. `list-keys` prints each key's id, prefix, label, capabilities, rate limit and dates, never the key or its hash. `revoke-key` revokes a key by its id. The store packages export `listApiKeys` and `revokeApiKey` (`duckdbListApiKeys` and `duckdbRevokeApiKey` in `@uptimizr/db`). On DuckDB, a new key's creation time is now stored in UTC instead of the host's time zone.
