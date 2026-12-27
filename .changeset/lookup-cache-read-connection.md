---
"@uptimizr/collector-server": minor
"@uptimizr/db": minor
---

Ingest no longer waits behind dashboard queries on the DuckDB store. Analytics queries and session reads now run on a second connection to the same file, exposed as `DuckdbClient.read`. On every store, the collector also remembers a valid API key and project for 5 seconds instead of looking them up on every request, so a revoked key can keep working for up to 5 seconds. Unknown keys and projects are never remembered, and minting a live token always checks the key again.
