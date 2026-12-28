---
"@uptimizr/db": patch
---

Two aggregation results no longer depend on the store.

- On ClickHouse, an `ar_placement` that reports no `surface` was listed under an empty name instead of `unknown` (`/api/v1/ar/placement/surfaces`).
- A `loadMs` or `timeToPlaceMs` with a fraction, as a client of your own may send, was dropped from `/api/v1/load-bounce` on Postgres and SQL Server, and counted as 0 ms in `/api/v1/ar/placement/time-to-place`. DuckDB rounded it, which could move it to the next band. All stores now use the value as sent. The connectors in this repository send whole milliseconds.
