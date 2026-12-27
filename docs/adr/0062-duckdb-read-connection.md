# ADR 0062: DuckDB queries run on their own connection, and key lookups are cached

- **Status:** Accepted
- **Date:** 2026-12-27
- **Deciders:** Project owner, engineering

## Context

The DuckDB client ([ADR 0020](./0020-open-core-storage-boundary.md)) had one connection and ran every
operation in one queue: analytics queries, ingest, an API-key lookup for every authenticated request,
and a project lookup for every ingest batch. So an ingest batch waited behind every query already in
the queue (issue #406).

We measured it against the real collector: a file with 500,000 events, a batch of 30 events posted
every 50 ms, and dashboards that each load 40 query endpoints, six at a time as a browser does. The
ranges cover two interleaved rounds on a busy 24-core machine.

| Ingest latency            | Before       | Lookup cache only | Cache and read connection |
| ------------------------- | ------------ | ----------------- | ------------------------- |
| No dashboard, p50         | 8–12 ms      | 8–11 ms           | 7–11 ms                   |
| 1 dashboard loading, p50  | 109–111 ms   | 132–248 ms        | 10–11 ms                  |
| 1 dashboard loading, p95  | 231–300 ms   | 302–610 ms        | 37–91 ms                  |
| 3 dashboards loading, p50 | 404–919 ms   | 252–704 ms        | 8–10 ms                   |
| 3 dashboards loading, p95 | 955–3,025 ms | 571–1,648 ms      | 23–159 ms                 |

The time to load the dashboards varied too much between runs to claim a change. Peak memory stayed
between 600 and 770 MB in every variant.

## Decision

1. **The DuckDB client owns two connections to one instance.** The main connection takes every write
   and the small metadata reads, still one at a time, so there is still a single writer. The read
   connection takes the analytics queries and session reads, one at a time among themselves, through
   `DuckdbClient.read`.
2. **One read connection, not a pool.** With two dashboards loading, one, two and three read
   connections all kept ingest p50 at 9 to 22 ms. More of them sometimes loaded a dashboard faster,
   but not reliably, and three used about 130 MB more memory than one.
3. **The collector remembers a valid API key and project for 5 seconds**, in front of the store, so it
   applies to every engine. Concurrent requests share one lookup. An unknown key or project is never
   remembered, so one that was just created works at once. Keys are held by hash.
4. **`POST /api/v1/live/token` skips that cache.** A live token outlives the key that minted it, so a key
   revoked a moment ago must not get a new one.

## Consequences

### Positive

- Ingest no longer waits for queries.
- A dashboard load costs one key lookup instead of one per request. The benchmark shows no reliable
  latency gain from this on DuckDB, where a lookup is cheap. On Postgres, SQL Server and ClickHouse it
  saves a network round trip per request.

### Negative / trade-offs

- **A revoked key keeps working for up to 5 seconds** on each collector. This is documented with
  `uptimizr revoke-key`. On DuckDB it makes no difference, because revoking needs the collector stopped.
- A query can now run while a write is in progress. Each statement still sees a consistent snapshot of
  committed data, but a batch's events and its `node_samples` are committed one after the other, so a
  session read can briefly see the first without the second.
- Queries can also run during a retention sweep ([ADR 0052](./0052-bounded-event-retention.md)), while
  the indexes are dropped. Ingest still waits for the sweep.

## Alternatives considered

- **Only the cache.** It removes the lookups from the queue but leaves the queries in it, which are what
  ingest waits for.
- **A configurable cache time.** Not needed yet: 5 seconds is short enough for revoking a key, and long
  enough to cover a dashboard load.
- **Cache unknown keys and projects too.** It would save lookups for bad requests, but a project created
  a moment ago would be refused, and the cache would grow with every made-up id.
