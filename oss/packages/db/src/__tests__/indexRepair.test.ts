import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PanelSpecV1, Subscription } from "@uptimizr/schema";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import {
  BOOT_REBUILT_INDEXES,
  DUCKDB_MIGRATIONS,
  indexMigrationSql,
  migrateDuckdb,
} from "../duckdb/migrations.js";
import { createPanelSpec, deletePanelSpec, listPanelSpecs } from "../duckdb/panelSpecs.js";
import {
  createAnnotation,
  createSavedAnalysis,
  deleteAnnotation,
  deleteSavedAnalysis,
} from "../duckdb/projectMetadata.js";
import {
  createSubscription,
  deleteSubscription,
  listSubscriptionEvents,
  recordSubscriptionEvent,
} from "../duckdb/subscriptions.js";
import { MAX_SUBSCRIPTION_EVENTS } from "../subscriptions.js";

const author = { authorKind: "user", authorKeyId: "key_1" } as const;

const SUBSCRIPTION = {
  name: "FPS drop",
  metric: "perf_summary",
  filters: { scene: "lobby" },
  evaluate: { every: "5m", window: "1h" },
  predicate: { kind: "threshold", column: "p50_fps", op: "<", value: 30 },
  cooldown: "1h",
  delivery: [{ kind: "sse" }],
  enabled: true,
} as Subscription;

const PANEL = {
  v: 1,
  title: "Top meshes",
  chart: "bar",
  span: 1,
  query: { v: 1, metric: "top_meshes", range: "inherit", limit: 10 },
} as PanelSpecV1;

const at = (seq: number): Date => new Date(Date.UTC(2024, 5, 16) + seq * 1000);

const fire = (db: DuckdbClient, subscriptionId: string, seq: number): Promise<void> =>
  recordSubscriptionEvent(db, {
    subscriptionId,
    projectId: "p1",
    at: at(seq),
    payload: { seq },
  });

/**
 * Deletes on a file whose secondary indexes lost rows (ADR 0061). Rows replayed
 * from a WAL by a process that closes without an explicit `CHECKPOINT` are missing
 * from the index, and deleting one is a FATAL that invalidates the whole database.
 * `disable_checkpoint_on_shutdown` leaves the WAL behind, as a crash would.
 */
// Every test opens the file several times, and a CI disk can be many times slower.
describe("duckdb index repair at boot", { timeout: 30_000 }, () => {
  let dir: string;
  let file: string;
  const open = async (): Promise<DuckdbClient> => {
    const db = await createDuckdbClient(file);
    await migrateDuckdb(db);
    return db;
  };
  /** Write rows, crash, then open the file in a tool that never checkpoints. */
  const damage = async <T>(write: (db: DuckdbClient) => Promise<T>): Promise<T> => {
    const crashing = await open();
    await crashing.run("PRAGMA disable_checkpoint_on_shutdown");
    const written = await write(crashing);
    await crashing.close();
    await (await createDuckdbClient(file)).close();
    return written;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "uptimizr-index-repair-"));
    file = join(dir, "store.duckdb");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const annotation = { targetKind: "mesh", targetId: "door", text: "odd mesh" } as const;
  const deletes: [string, () => Promise<(db: DuckdbClient) => Promise<boolean>>][] = [
    [
      "annotations",
      async () => {
        const { id } = await damage((db) => createAnnotation(db, "p1", { ...author, annotation }));
        return (db) => deleteAnnotation(db, "p1", id);
      },
    ],
    [
      "saved_analyses",
      async () => {
        const analysis = { title: "Lobby", query: { metric: "perf_summary" }, conclusion: "fine" };
        const { id } = await damage((db) => createSavedAnalysis(db, "p1", { ...author, analysis }));
        return (db) => deleteSavedAnalysis(db, "p1", id);
      },
    ],
    [
      "panel_specs",
      async () => {
        const { id } = await damage((db) => createPanelSpec(db, "p1", { ...author, spec: PANEL }));
        return (db) => deletePanelSpec(db, "p1", id);
      },
    ],
    [
      "subscriptions",
      async () => {
        const { id } = await damage(async (db) => {
          const sub = await createSubscription(db, "p1", SUBSCRIPTION);
          await fire(db, sub.id, 0);
          return sub;
        });
        return (db) => deleteSubscription(db, "p1", id);
      },
    ],
  ];

  it.each(deletes)("lets a request delete from %s", async (table, stage) => {
    const remove = await stage();
    const db = await open();
    expect(await remove(db)).toBe(true);
    expect(await db.all(`SELECT * FROM ${table}`)).toEqual([]);
    await db.close();
  });

  it.each(deletes)("needs the repair: %s breaks without it", async (_table, stage) => {
    const remove = await stage();
    const db = await createDuckdbClient(file);
    await expect(remove(db)).rejects.toThrow();
    await expect(db.all("SELECT 1")).rejects.toThrow(/invalidated/);
    await db.close().catch(() => {});
  });

  it("trims the firing log", async () => {
    // One insert: recording them one by one is a commit to disk for each.
    await damage((db) =>
      db.run(
        `INSERT INTO subscription_events (id, subscription_id, project_id, "at")
         SELECT 'evt_' || i, 'sub_1', 'p1', make_timestamp($start + i * 1000000)
           FROM range(${MAX_SUBSCRIPTION_EVENTS}) r(i)`,
        { start: at(0).getTime() * 1000 },
      ),
    );

    const db = await open();
    await fire(db, "sub_1", MAX_SUBSCRIPTION_EVENTS);

    const left = await listSubscriptionEvents(db, "p1", "sub_1", { limit: 1000 });
    expect(left).toHaveLength(MAX_SUBSCRIPTION_EVENTS);
    expect(left.at(-1)!.at).toEqual(at(1));
    await db.close();
  });

  // The read connection opens before the repair and doesn't take part in it (ADR 0062).
  it("repairs the indexes for a client that has already read, and deletes beside a query", async () => {
    const remove = await deletes[2]![1]();
    const db = await createDuckdbClient(file);
    const panels = () => db.read<{ n: number }>("SELECT count(*) AS n FROM panel_specs");
    expect(await panels()).toEqual([{ n: 1 }]);
    await migrateDuckdb(db);

    const finished: string[] = [];
    const query = db
      .read("SELECT sum(a.range * b.range) AS n FROM range(10000) a, range(10000) b")
      .then(() => finished.push("query"));
    expect(await remove(db)).toBe(true);
    finished.push("delete");
    await query;
    expect(finished).toEqual(["delete", "query"]);
    expect(await panels()).toEqual([{ n: 0 }]);
    await db.close();
  });

  it("recovers a file that a delete already invalidated", async () => {
    const remove = await deletes[2]![1]();
    const broken = await createDuckdbClient(file);
    await expect(remove(broken)).rejects.toThrow();
    await broken.close().catch(() => {});

    const db = await open();
    expect(await remove(db)).toBe(true);
    expect(await listPanelSpecs(db, "p1")).toEqual([]);
    await db.close();
  });

  it("restores an index when the previous boot died before rebuilding it", async () => {
    const remove = await deletes[2]![1]();
    const dying = await createDuckdbClient(file);
    await dying.run("PRAGMA disable_checkpoint_on_shutdown");
    await dying.run("DROP INDEX panel_specs_project_created_idx");
    await dying.close();
    await (await createDuckdbClient(file)).close();

    const db = await open();
    expect(await remove(db)).toBe(true);
    await db.close();
  });

  it("repairs the indexes before a later migration changes rows", async () => {
    const analysis = { title: "Lobby", query: { metric: "perf_summary" }, conclusion: "fine" };
    await damage((db) => createSavedAnalysis(db, "p1", { ...author, analysis }));

    const migrations = DUCKDB_MIGRATIONS as { id: string; sql: string }[];
    migrations.push({
      id: "9999_test_cleanup",
      sql: "DELETE FROM saved_analyses WHERE title = 'Lobby'",
    });
    try {
      const db = await open();
      expect(await db.all("SELECT * FROM saved_analyses")).toEqual([]);
      await db.close();
    } finally {
      migrations.pop();
    }
  });

  it("names every index as its migration does", () => {
    for (const { name, migration } of BOOT_REBUILT_INDEXES) {
      expect(indexMigrationSql(migration)).toContain(`CREATE INDEX IF NOT EXISTS ${name}\n`);
    }
  });

  // A new table with a secondary index fails here until it is given a repair:
  // `BOOT_REBUILT_INDEXES`, or `deleteWithoutIndexes` for every delete on it.
  it("covers every secondary index in the store", async () => {
    const db = await open();
    const rows = await db.all<{ index_name: string; table_name: string }>(
      `SELECT index_name, table_name FROM duckdb_indexes()`,
    );
    const swept = ["events", "node_samples", "agent_audit"];
    const unswept = rows.filter((row) => !swept.includes(row.table_name));
    expect(unswept.map((row) => row.index_name).sort()).toEqual(
      BOOT_REBUILT_INDEXES.map((index) => index.name).sort(),
    );
    await db.close();
  });
});
