import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listAudit, pruneAudit, recordAudit } from "../duckdb/audit.js";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import { migrateDuckdb } from "../duckdb/migrations.js";

const DAY = 24 * 60 * 60 * 1000;
const CUTOFF = Date.UTC(2024, 5, 16, 0, 0, 0);
const OLD = CUTOFF - 2 * DAY;
const NEW = CUTOFF + 2 * DAY;

function audit(db: DuckdbClient, at: number, toolOrPath: string): Promise<void> {
  return recordAudit(db, {
    projectId: "p1",
    keyId: "k1",
    surface: "http",
    toolOrPath,
    params: "",
    rowCount: 1,
    durationMs: 5,
    status: 200,
    at: new Date(at),
  });
}

async function paths(db: DuckdbClient): Promise<string[]> {
  return (await listAudit(db, "p1")).map((row) => row.toolOrPath);
}

/**
 * The `AUDIT_RETENTION_DAYS` sweep on a file whose index lost rows (ADR 0052).
 * `eventRetention.test.ts` covers the same failure for events and explains how the
 * unclean exit is staged. This sweep is on by default and runs at boot, so
 * every restart left the collector refusing all keys and failing ingest.
 */
describe("duckdb audit retention on a file after an unclean exit", () => {
  let dir: string;
  let file: string;
  const open = async (): Promise<DuckdbClient> => {
    const db = await createDuckdbClient(file);
    await migrateDuckdb(db);
    return db;
  };
  const plainDelete = (db: DuckdbClient): Promise<void> =>
    db.run(`DELETE FROM agent_audit WHERE "at" < make_timestamp(${CUTOFF * 1000})`);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "uptimizr-audit-retention-"));
    file = join(dir, "store.duckdb");

    const crashing = await open();
    await crashing.run("PRAGMA disable_checkpoint_on_shutdown");
    await audit(crashing, OLD, "/old");
    await audit(crashing, NEW, "/new");
    await crashing.close();

    // A tool, not the collector: it replays the WAL and never checkpoints.
    await (await createDuckdbClient(file)).close();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("proves the staged file really does break a plain DELETE", async () => {
    const db = await open();
    await expect(plainDelete(db)).rejects.toThrow(/Failed to delete all rows from index/);
    await expect(db.all("SELECT 1")).rejects.toThrow(/invalidated/);
    await db.close().catch(() => {});
  });

  it("prunes it, and leaves the store working and the index in place", async () => {
    const db = await open();

    await pruneAudit(db, CUTOFF);
    expect(await paths(db)).toEqual(["/new"]);

    await audit(db, NEW + 1, "/newer");
    expect(await paths(db)).toEqual(["/newer", "/new"]);

    const indexes = await db.all<{ index_name: string }>(
      `SELECT index_name FROM duckdb_indexes() WHERE table_name = 'agent_audit'`,
    );
    expect(indexes.map((row) => row.index_name)).toEqual(["agent_audit_project_at_idx"]);
    // Rebuilt, not just recreated: the index covers every surviving row again.
    await db.run("DELETE FROM agent_audit");
    expect(await paths(db)).toEqual([]);
    await db.close();
  });

  it("recovers a file that already crashed the plain DELETE", async () => {
    const crashed = await open();
    await expect(plainDelete(crashed)).rejects.toThrow();
    await crashed.close().catch(() => {});

    const db = await open();
    await pruneAudit(db, CUTOFF);
    await pruneAudit(db, CUTOFF);
    expect(await paths(db)).toEqual(["/new"]);
    await db.close();
  });
});
