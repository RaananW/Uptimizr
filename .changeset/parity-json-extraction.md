---
"@uptimizr/db": patch
---

Fixes for aggregations whose result depended on the store.

- **ClickHouse users:** a `POST /api/v1/query` that groups by `cameraMode` or a `device.*` value now returns `null` for sessions that don't report it, as the other stores do. It was an empty string, so check code that compares with `""`.
- On ClickHouse, an `ar_placement` that reports no `surface` was listed under an empty name instead of `unknown` (`/api/v1/ar/placement/surfaces`).
- A `loadMs` or `timeToPlaceMs` with a fraction, as a client of your own may send, was dropped from `/api/v1/load-bounce` on Postgres and SQL Server, and counted as 0 ms in `/api/v1/ar/placement/time-to-place`. DuckDB rounded it, which could move it to the next band. All stores now use the value as sent. The connectors in this repository send whole milliseconds.
- On Postgres, a single `loadMs` or `timeToPlaceMs` of 2^63 or more made these two endpoints fail for the whole project. It is now counted like any other long time.
- On ClickHouse, an `ar_placement` whose payload the store can't parse, because it has an integer of 2^64 or more in it, no longer makes `/api/v1/ar/placement/surfaces` fail.
