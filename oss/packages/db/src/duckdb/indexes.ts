import type { DuckDBConnection } from "@duckdb/node-api";
import type { DuckdbClient } from "./client.js";
import { indexMigrationSql, type MigratedIndex } from "./migrations.js";

export type { MigratedIndex };

/**
 * Run a retention delete with the tables' secondary indexes dropped, then rebuild
 * them from the migrations that declare them. Holds the main connection throughout,
 * so no other write sees the tables without their indexes. A query on the read
 * connection may run meanwhile; it only loses a possible index scan.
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
 * Only the sweeps need this. The tables a request deletes from have their indexes
 * rebuilt at boot instead (`BOOT_REBUILT_INDEXES` in `migrations.ts`).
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
