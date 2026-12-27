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
while it parsed, ingest included, and the memory alone could stop a collector on a small server. The
Postgres store showed the same: 380 to 510 MB above idle, with the event loop blocked for 0.8 to 1 s.
SQL Server and ClickHouse ran the same code and were not measured.

## Decision

1. **Every store reads a session in pages of about 5,000 rows.** One query finds the `ts` of every
   5,000th row across `events` and `node_samples`. Each page is then a plain range of `ts`, read, parsed,
   merged and yielded before the next one is queried. The pager is shared, in `@uptimizr/db`.
2. **No query or connection is held between pages**, so a slow client blocks nobody.
3. **No new index.** On DuckDB, an index on `(project_id, session_id, ts)` changed nothing: the planner
   used an index scan only when a query filtered on a single indexed column, and these filter on two.
   Reading 10,000 rows out of 2 million, spread over 200 sessions recorded at the same time, took 37 ms
   with and without it. Postgres and SQL Server already have this index. ClickHouse orders
   `node_samples` by session, but `events` by project, event type and `ts`, so it has no session key there.
   That is unchanged, and how much it costs on a large project was not measured.
4. **Payloads are still validated with Zod on read.** An event stored by an older version may no longer fit
   the schema, and validation is what keeps it from reaching a replay client. It cost about 4 µs per
   event, a fifth of the read, and no longer blocks for a whole session at once.

## Consequences

### Positive

- The first event of a long session arrives almost at once, and memory no longer grows with its length.
- The collector keeps serving other requests during a replay read.

### Negative / trade-offs

- A read is many queries instead of two, so the store works a little longer in total: 1.9 to 2.1 s instead
  of 1.7 s for the dense session on DuckDB, without HTTP.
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
- **Smaller or larger pages.** With 2,000 rows a page the dense session took 2.4 to 2.6 s. With 20,000 it
  paused the event loop for up to 0.1 s and used more memory, and was no faster than with 10,000.
