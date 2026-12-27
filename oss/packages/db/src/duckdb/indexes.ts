import type { DuckDBConnection } from "@duckdb/node-api";
import type { DuckdbClient } from "./client.js";
import { DUCKDB_MIGRATIONS } from "./migrations.js";

/** A secondary index, with the shipped migration that creates it. */
export interface MigratedIndex {
  name: string;
  migration: string;
}

function indexMigrationSql(id: string): string {
  const migration = DUCKDB_MIGRATIONS.find((m) => m.id === id);
  if (!migration) throw new Error(`unknown DuckDB migration: ${id}`);
  return migration.sql;
}

/**
 * Run a retention delete with the tables' secondary indexes dropped, then rebuild
 * them from the migrations that declare them. Holds the connection throughout, so
 * no other statement sees the tables without their indexes.
 *
 * **Every retention sweep on DuckDB must delete through this** (ADR 0052). After
 * an unclean exit, a process that replays the WAL and closes without an explicit
 * `CHECKPOINT` leaves those rows missing from the ART index. The collector's boot
 * always checkpoints (`migrateDuckdb`), but a DuckDB CLI session or any other tool
 * opening the file does not. A `DELETE` reaching such a row then raises a FATAL
 * error that invalidates the whole database instance (DuckDB 1.5.6), and the
 * sweeps run at every boot. The collector then keeps running and `/health` stays
 * `ok`, but every other request fails, after every restart.
 * Dropping first avoids the index maintenance, and rebuilding repairs the index.
 *
 * They must be separate statements: the drop does not protect a `DELETE` in the
 * same transaction. If the process dies in between, the index migrations restore
 * the indexes on the next boot. A `PRIMARY KEY` index can't be dropped and doesn't
 * need to be: the replay keeps it complete.
 */
export async function deleteWithoutIndexes(
  client: DuckdbClient,
  indexes: readonly MigratedIndex[],
  remove: (con: DuckDBConnection) => Promise<void>,
): Promise<void> {
  await client.exclusive(async (con) => {
    for (const { name } of indexes) await con.run(`DROP INDEX IF EXISTS ${name}`);
    try {
      await remove(con);
    } finally {
      for (const { migration } of indexes) await con.run(indexMigrationSql(migration));
    }
  });
}
