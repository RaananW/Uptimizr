# ADR 0065: Events of the same millisecond keep the order they were sent in

- **Status:** Accepted
- **Date:** 2026-12-29
- **Deciders:** Project owner, engineering

## Context

A session is read in `ts` order, and `ts` has milliseconds. Events often share one: a click emits a pointer
event and a mesh event, and an app's `track()` call in a click handler adds a custom event. [ADR
0063](./0063-paged-session-reads.md) §5 keeps such events in order on DuckDB, through `rowid`, and leaves
their order undefined on the other stores. A replay from those could show an effect before its cause, or
start with something other than `session_start`.

We stored 60 sessions of each shape below with `@uptimizr/db` 2.4.0, six at a time, and compared what came
back with what was sent. Nothing was lost or repeated, and two identical reads agreed, but the order was
wrong:

| Sessions in the wrong order, of 60              | DuckDB | Postgres 16 | SQL Server 2022 | ClickHouse 24.8 |
| ----------------------------------------------- | ------ | ----------- | --------------- | --------------- |
| Three custom events and `session_end` in one ms | 0      | 5           | 4               | 0 [^pages]      |
| `session_start` and `camera_sample` in one ms   | 0      | 1           | 0               | 60              |
| `session_start` and a custom event in one ms    | 0      | 0           | 4               | 60              |
| `pointer_click` and a custom event in one ms    | 0      | 1           | 1               | 60              |
| Three batches in one ms                         | 0      | 7           | 21              | 60              |
| 200 events in one ms                            | 0      | 60          | 60              | 60              |

[^pages]: All 60 when the session was read in pages of two events.

[^s]: In a database of 0.17 million rows.

Forces:

- Several collectors can write to one of these stores, and their clocks differ.
- `events` can be very large. An upgrade must not rewrite them, or lock the table for long.
- Each collector stores batches of different sessions at the same time. The SDK sends the batches of one
  session one after the other ([ADR 0064](./0064-fetch-while-the-page-is-open.md)).
- The relational event tables have no key, and ClickHouse has no sequence.

## Decision

This amends ADR 0063 §5.

1. **`events` and `node_samples` get a column `event_order` on Postgres, SQL Server and ClickHouse.** The
   collector reserves a run of numbers for each batch, and its events take them in the order they were sent.
   The run starts at the clock in microseconds, or after the last number if that is higher. So numbers only
   go up within a process, and stay below 2^53, which JavaScript and JSON can hold.
2. **Rows are read by `ts, inserted_at, event_order`.** `inserted_at` exists already. The database sets it,
   once per batch on Postgres and ClickHouse and once per statement on SQL Server, so it orders the batches
   of a session even if they went through collectors with different clocks. `event_order` orders the events
   of a batch, and batches of one collector that have the same `inserted_at`.
3. **Rows stored before the upgrade have no number**, and get an order that is the same for every read:
   `session_start` first, `session_end` last, and in between the location of the row (`ctid` on Postgres,
   `%%physloc%%` on SQL Server). Within a batch that is close to the order they were sent in. On SQL Server
   it is the rougher guess, because the location sorts by the bytes of the page number. On ClickHouse, a
   session read sorts them by their content instead. Nothing better is left there, because ClickHouse sorts
   a batch by event type when it writes it, and doesn't keep the order of equal rows in larger batches.
4. **DuckDB keeps `rowid`.** Its file format doesn't change.
5. **The session trajectory and the aggregate paths use the same order**, through `Dialect.storedOrder`.
   They read camera samples only, so they leave out the rank of `session_start` and `session_end`. With it,
   the paths took twice as long on 4 million rows in Postgres.
6. **The column is added without rewriting rows.** On Postgres and SQL Server it is nullable and has no
   default, because only the Enterprise editions of SQL Server can add a `NOT NULL` column with a default
   without writing every row. On ClickHouse it is a change of metadata.
7. **On Postgres and SQL Server, a migration that waits doesn't stop ingest.** `ALTER TABLE` needs the table
   to itself, and every query that comes after a waiting one waits behind it. So behind a long report, or a
   `pg_dump` on Postgres, all collectors would stand still. Each attempt therefore gives up after two
   seconds, and the next starts three seconds later. After two minutes the start fails with an error that
   says why. Each column has a transaction of its own, so that no other table is locked meanwhile.
8. **On Postgres, the same goes for the other migrations**, which run at every start in one transaction.
   They used to stop ingest too: `CREATE INDEX IF NOT EXISTS` locked `events` against writes although the
   index was there, and `ALTER TABLE … ADD COLUMN IF NOT EXISTS` on another table then waited for the end of
   a `pg_dump`. Now an index, column or view that exists is skipped, so an up-to-date collector starts
   without waiting for any reader. If a migration that is missing has to wait, the whole transaction is
   rolled back after two seconds and tried again, with the same two-minute limit. On SQL Server, the guards
   never locked the tables.
9. **On Postgres, a view is changed under a new name**, in a new migration. The old name is skipped once it
   exists. Collectors up to 2.7 also write the old definition again at every start, so during an upgrade they
   would undo a change under the same name. A test fails if a view is defined twice or its definition is
   edited.

## Consequences

### Positive

- All 24 combinations of the table above are at 0 of 60 for events stored after the upgrade, also in pages
  of two.
- A parity case covers equal `ts` on all four stores: concurrent writers, several batches, pages that end
  inside a millisecond, two collectors whose clocks differ, a batch stored twice, the trajectory and the
  paths.
- The previous version keeps working on an upgraded database, because it names the columns it writes. So
  collectors can be upgraded one by one, and downgraded.
- The cost, measured with the released packages and this change on the same machine:

  | Before → after, medians                       | Postgres 16  | SQL Server 2022   | ClickHouse 24.8 |
  | --------------------------------------------- | ------------ | ----------------- | --------------- |
  | Rows in `events` and `node_samples`           | 5.0 million  | 1.3 million       | 7.5 million     |
  | First start, with the migration               | 32 ms        | 315 ms            | 518 ms          |
  | Later starts                                  | 21 ms        | 214 ms            | 298 ms          |
  | Size of the tables after the migration        | unchanged    | unchanged         | unchanged       |
  | Storing a batch of 100 events                 | 5.9 → 5.8 ms | 67 → 70 ms        | 31 → 31 ms      |
  | Replay of a session of 20,000 events          | 80 → 82 ms   | 152 → 280 ms [^s] | 280 → 262 ms    |
  | Trajectory, 5,000 points                      | 14 → 15 ms   | 27 → 34 ms [^s]   | 30 → 47 ms      |
  | Aggregate paths of the project, 20,000 points | 759 → 866 ms | 203 → 322 ms [^s] | 94 → 115 ms     |

  The column takes 8 bytes per new row on Postgres and SQL Server, about 1% of an event there, and about 4
  bytes on ClickHouse. No index was added. SQL Server used to get the order of a replay page from its index
  and now sorts the page, which adds about 6 ms to each 1,000 events.

### Negative / trade-offs

- **The order inside an old batch stays unknown.** Read after the upgrade, sessions stored by the previous
  version were in the wrong order in 2, 0, 0, 1, 3 and 60 of 60 cases on Postgres, 0, 0, 0, 1, 4 and 60 on
  SQL Server, and 0, 0, 0, 60, 60 and 60 on ClickHouse, in the order of the table above. The trajectory on
  ClickHouse has no order at all for old camera samples of one millisecond, because sorting by content would
  read the whole `payload` column of the project.
- **Batches that overtake each other are ordered by arrival.** That can happen when a page closes: the last
  batch leaves by beacon while the one before is still on its way.
- **A database clock that is set back** can swap two batches that share a millisecond. On SQL Server, which
  stores a batch with a statement for every 48 events, it can also swap parts of one batch.
- **An upgrade on Postgres can fail behind a long read.** If the tables that a migration changes stay in use
  for two minutes, the start stops with an error. It used to wait for as long as the read took.
- **A batch that is stored twice** comes back as one copy after the other.
- **`node_transform` samples come after all other events of their millisecond**, on every store, because
  they are in another table (ADR 0063 §5).
- **`%%physloc%%` is undocumented.** Only old rows depend on it.
- **Nearest-row reads have no tie-breaker**: click gaze rays, flow, reachability, navigation, backtracking,
  XR rotation and scene retention. `ASOF JOIN` on DuckDB and ClickHouse takes one inequality, so the order
  can't be added there. Adding it on Postgres and SQL Server alone would make the stores disagree. When two
  candidates share the nearest `ts`, either can be picked.
- Two more reads don't need one. The metadata of a session comes from its first `session_start`, and the
  examples of the custom event vocabulary are any recent ones.
- **The built-in dialects need the column.** Whoever runs them on tables of their own has to add
  `inserted_at` and `event_order`, or remove `storedOrder` from the dialect. It is optional: without it,
  rows are ordered by `ts` alone.

## Alternatives considered

- **A sequence or an identity column in the database.** Exact across collectors, but adding an identity
  column writes every row again on Postgres and SQL Server, and ClickHouse has neither, so it would need a
  second design.
- **Only the position in the batch, after `inserted_at`.** One small integer, but two batches of a session
  with the same `inserted_at` would be mixed event by event. ClickHouse and SQL Server have milliseconds
  there.
- **`event_order` before `inserted_at`.** Simpler, but wrong when the batches of a session go through two
  collectors whose clocks differ.
- **A sequence number from the client.** It would also order batches that overtake each other. But it is a
  change to the event schema and every SDK, and old SDKs would still need this. It can be added on top.
- **Filling the column for old rows.** It would rewrite the whole table to store an order that is a guess.
- **`_part_offset` for old rows on ClickHouse.** Version 24.8 can't read it from a part that lost rows to a
  `DELETE`, which is what `EVENT_RETENTION_DAYS` does.
