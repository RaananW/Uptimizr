# ADR 0063: A session is read for replay in pages

- **Status:** Accepted
- **Date:** 2026-12-27
- **Deciders:** Project owner, engineering

## Context

[ADR 0015](./0015-replay-ndjson-streaming.md) promised a replay stream with bounded server memory. The
stores didn't deliver it: `streamSessionEvents` read every row of the session, parsed and validated all
of them, merged in the node samples, and only then yielded the first event (issue #407).

We measured two 30-minute sessions in a DuckDB file with 500,000 other events:

- **Default capture**, 11,881 events: one camera sample a second plus pointer moves.
- **Frame cadence**, 217,081 events: 60 camera samples a second, pointer moves, and five tracked nodes at
  10 samples a second.

Reading them from the real collector as NDJSON, over HTTP on a 24-core machine:

| Session                                  | Before        | In pages of 5,000 rows |
| ---------------------------------------- | ------------- | ---------------------- |
| Frame cadence: first event               | 1.6 to 2.2 s  | 0.10 to 0.14 s         |
| Frame cadence: whole response, 62.5 MB   | 2.6 to 4.1 s  | 2.4 to 3.8 s           |
| Frame cadence: `/health` blocked for     | 1.4 to 2.4 s  | 0.06 to 0.07 s         |
| Frame cadence: peak memory (idle 190 MB) | 730 to 810 MB | 400 to 440 MB          |
| Default capture: whole response          | 0.24 s        | 0.38 s                 |
| Default capture: peak memory             | 272 MB        | 268 MB                 |

At the default capture rates there was no problem. At frame cadence the collector answered nothing else
while it parsed, ingest included, and the memory alone could stop a collector on a small server.

The Postgres store, read in process on Postgres 16, showed the same with a similar session of 217,000
events:

| Frame cadence on Postgres | Before         | In pages of 5,000 rows |
| ------------------------- | -------------- | ---------------------- |
| First event               | 1.2 to 1.5 s   | 0.12 to 0.26 s         |
| Whole read                | 1.4 to 1.6 s   | 1.1 to 1.6 s           |
| Event loop blocked for    | 0.30 to 0.38 s | 0.01 to 0.02 s         |
| Peak process memory       | 320 to 700 MB  | 250 to 290 MB          |

SQL Server and ClickHouse ran the same code and were not measured.

## Decision

1. **Every store reads a session in pages of about 5,000 rows.** One query finds the `ts` of every
   5,000th row across `events` and `node_samples`. Each page is then a plain range of `ts`, read, parsed,
   merged and yielded before the next one is queried. The pager is shared, in `@uptimizr/db`.
2. **No query or connection is held between pages**, so a slow client blocks nobody.
3. **Postgres and SQL Server get an index on `node_samples (project_id, session_id, ts)`.** `events` had
   one, but the index on `node_samples` has `node_id` before `ts`, so every page walked all samples of the
   session. Measured on Postgres, in a table of 4.6 million samples:

   |                                                        | Without the index | With it      |
   | ------------------------------------------------------ | ----------------- | ------------ |
   | One page of a session with 1.8 million samples         | 211 to 494 ms     | 5 to 7 ms    |
   | That session: 100 nodes at 10 Hz for 30 minutes        | 68 to 74 s        | 9 to 11 s    |
   | 100 nodes at 10 Hz for 5 minutes (1.4 to 2.6 s before) | 3.5 to 4.1 s      | 1.8 to 2.4 s |

   The index took 7 to 8 s to build and 159 MB, next to 855 MB of rows and 353 MB for the existing index.
   Storing a batch of 500 samples took 17 to 31 ms with and without it, so its cost to ingest is below
   what this test could show. SQL Server gets the same index for the same reason, but was not measured.

4. **DuckDB and ClickHouse get no new index.** On DuckDB, an index on `(project_id, session_id, ts)`
   changed nothing: the planner used an index scan only when a query filtered on a single indexed column,
   and these filter on two. Reading 10,000 rows out of 2 million, spread over 200 sessions recorded at the
   same time, took 37 ms with and without it. ClickHouse reads by its sort key. For `node_samples` that is
   the session and then the node, so a page reads all samples of the session. For `events` it is project,
   event type and `ts`, without the session. What that costs on a large project was not measured.
5. **On DuckDB, events of the same millisecond keep the order they were stored in**, through `rowid`,
   which didn't slow the page query. The other stores have no such column: there, the order of events
   within a millisecond is not defined and can differ between two reads. On every store, wide events come
   before node samples of the same millisecond.
6. **Payloads are still validated with Zod on read.** An event stored by an older version may no longer fit
   the schema, and validation is what keeps it from reaching a replay client. It cost about 4 µs per
   event, a fifth of the read, and no longer blocks for a whole session at once.

## Consequences

### Positive

- The first event of a long session arrives almost at once, and memory no longer grows with its length.
- The collector keeps serving other requests during a replay read.

### Negative / trade-offs

- A read is many queries instead of two, so the store works a little longer in total: 1.9 to 2.1 s instead
  of 1.7 s for the dense session on DuckDB, without HTTP.
- The first start after the upgrade builds the index on Postgres and SQL Server, and the collector accepts
  no requests until it is done. It prints a line before and after.
- Collectors that are already running can't store node samples during the build. On SQL Server, a batch
  that waits longer than the driver's 15 s is lost, because the SDK's default transport doesn't notice a
  failed batch (issue #531). The build runs in a transaction
  of its own, after the other migrations are committed, because locks are held until their transaction
  ends: in one transaction with the rest, on Postgres with 2 million samples, API key lookups and all
  inserts on another collector waited up to 7.4 s. On its own, a key lookup waited 43 ms at most.
- SQL Server's driver cancels a request after 15 s, which would have stopped the collector from ever
  starting on a large table, so migrations there run without that limit. A wait for a table in use is
  limited to two minutes instead, so that a blocked migration fails and doesn't hang.
- The older index on `node_samples (project_id, session_id, node_id, ts)` looks unused now on both stores,
  and it is the larger one. It stays for now: this change doesn't need it gone, and building it again on a
  large table would mean another pause. Its removal is left for a later change.
- The pages are not one snapshot. If a session is still being recorded, an event that arrives late, with a
  `ts` in a page that was already read, is missing from that read. A retention sweep can likewise remove
  events that a read hasn't reached.
- Many events with the same `ts` all land in one page, however many there are.
- The JSON array response and the session narrative still collect the whole session in the collector. They
  gain the shorter pauses, not the bounded memory.

## Alternatives considered

- **A cursor held open for the whole read.** It would block the DuckDB read connection
  ([ADR 0062](./0062-duckdb-read-connection.md)), or a pooled connection on the other stores, for as long
  as the slowest client takes.
- **Pages by `LIMIT` after the last `ts`.** Events that share a `ts` would be lost or repeated at a page
  boundary, the problem ADR 0015 describes. Choosing the boundaries first avoids it without a
  per-session sequence number.
- **`CREATE INDEX CONCURRENTLY` on Postgres.** It lets inserts continue, but an interrupted build leaves
  an invalid index behind. `IF NOT EXISTS` then skips it, so it would never be built.
- **Smaller or larger pages.** With 2,000 rows a page the dense session took 2.4 to 2.6 s. With 20,000 it
  paused the event loop for up to 0.1 s and used more memory, and was no faster than with 10,000.
