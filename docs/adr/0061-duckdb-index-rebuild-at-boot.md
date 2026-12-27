# ADR 0061: DuckDB metadata indexes are rebuilt at every boot

- **Status:** Accepted
- **Date:** 2026-12-27
- **Deciders:** Project owner, engineering

## Context

[ADR 0052](./0052-bounded-event-retention.md) describes a DuckDB failure. After an unclean exit, a
process that replays the WAL and closes without a `CHECKPOINT` leaves those rows out of the secondary
indexes. The DuckDB CLI does this. A later `DELETE` that reaches such a row raises a FATAL error that
invalidates the whole database. The collector process keeps running and `/health` stays `ok`, but
every API key is refused and ingest fails.

The two retention sweeps are safe, because they drop the indexes around their delete. ADR 0052 still
lists the audit sweep (`pruneAudit`) as exposed; [#512](https://github.com/RaananW/Uptimizr/pull/512)
has since closed that gap. Every other delete was still a plain `DELETE`. We staged the failure for each table on DuckDB 1.5.6:

| Statement                                                                                          | Result                      |
| -------------------------------------------------------------------------------------------------- | --------------------------- |
| `DELETE` on `annotations`, `saved_analyses`, `panel_specs`, `subscriptions`, `subscription_events` | FATAL, database invalidated |
| `UPDATE` on `panel_specs`, `subscriptions`                                                         | works                       |
| `DELETE`, `UPDATE` or upsert on `projects`, `api_keys`, `glossary`, `scene_regions`                | works                       |

The last group has only `PRIMARY KEY` and `UNIQUE` indexes, which the replay keeps complete.
`subscription_events` is the worst case: the scheduler trims it on every firing, with nobody asking.

## Decision

1. **`migrateDuckdb` drops and rebuilds the secondary indexes of those five tables on every boot**,
   from the migrations that declare them and at their place in the migration order, so that a later
   migration which changes rows is safe too. Everything that opens the store runs it, so plain deletes
   are then safe for the life of the process: DuckDB locks the file, so no other tool can damage the
   indexes while the collector runs.
2. **`events`, `node_samples` and `agent_audit` are left out.** They grow without a bound, and their
   only deletes are the sweeps, which already rebuild their indexes.
3. **A test lists every secondary index in the store** and fails when one has neither repair.

## Consequences

### Positive

- One repair covers every delete from those five tables, including ones added later by a request, the
  scheduler or a migration.
- An affected file heals on the next start, with nothing for the operator to do.

### Negative / trade-offs

- `events`, `node_samples` and `agent_audit` stay exposed to any delete that is not a sweep. A migration
  that deletes their rows, or updates a column in one of their indexes, must drop those indexes first
  and recreate them after, each in its own statement.
- Every boot pays for the rebuild, because a damaged file can't be told from a healthy one. With
  10,000 rows in each of the five tables it took about 0.1 s.

## Alternatives considered

- **Rebuild every index at boot.** With one million rows in each of `events` and `node_samples` this
  added 1.7 to 2 s to a boot that otherwise takes under 0.1 s, and the time grows with the table. It
  would buy nothing, because only the sweeps delete from those tables.
- **Drop the indexes around each delete**, as the sweeps do. The drop has to be its own transaction,
  so the firing log's insert and trim would no longer be atomic, and every firing would rebuild an
  index.
- **Remove the indexes.** The tables are small enough not to need them, but a shipped migration is
  never edited ([ADR 0007](./0007-migrations.md)), so each boot would create and drop them anyway.
