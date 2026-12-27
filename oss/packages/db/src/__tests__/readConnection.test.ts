import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { buildEventTypeCounts, duckdbDialect } from "../index.js";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import { getSessionEvents, insertEvents, pruneEvents } from "../duckdb/events.js";
import { migrateDuckdb } from "../duckdb/migrations.js";
import { runDuckdbQuery } from "../duckdb/queries.js";

const BASE = Date.UTC(2024, 5, 16);
const SLOW = `SELECT sum(a.range * b.range) AS n FROM range(10000) a, range(10000) b`;

function batch(from: number, count: number): AnyEvent[] {
  return Array.from(
    { length: count },
    (_, i) =>
      ({
        type: "frame_perf",
        projectId: "p1",
        sessionId: "s1",
        ts: BASE + from + i,
        sdkVersion: "0.1.0",
        sceneId: "lobby",
        fps: 60,
      }) as AnyEvent,
  );
}

/** Queries run on a connection of their own, next to the writer (ADR 0062). */
describe("duckdb read connection", { timeout: 30_000 }, () => {
  let dir: string;
  let db: DuckdbClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "uptimizr-read-connection-"));
    db = await createDuckdbClient(join(dir, "store.duckdb"));
    await migrateDuckdb(db);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("ingests while a query is still running", async () => {
    const finished: string[] = [];
    const query = db.read(SLOW).then(() => finished.push("query"));
    await insertEvents(db, batch(0, 10)).then(() => finished.push("ingest"));
    await query;
    expect(finished).toEqual(["ingest", "query"]);
  });

  it("sees every write that was awaited before the read", async () => {
    for (let i = 0; i < 5; i += 1) {
      await insertEvents(db, batch(i * 10, 10));
      expect(await getSessionEvents(db, "p1", "s1")).toHaveLength((i + 1) * 10);
    }
  });

  it("keeps answering while a retention sweep drops and rebuilds the indexes", async () => {
    await insertEvents(db, batch(0, 5000));
    let sweeping = true;
    const queries = (async () => {
      let answered = 0;
      while (sweeping) {
        const spec = buildEventTypeCounts("p1", {}, duckdbDialect);
        const rows = await runDuckdbQuery<{ count: number }>(db, spec);
        expect(rows).toHaveLength(1);
        answered += 1;
      }
      return answered;
    })();
    for (let i = 1; i <= 5; i += 1) {
      await pruneEvents(db, BASE + i * 100);
      await insertEvents(db, batch(5000 + i * 100, 100));
    }
    sweeping = false;
    expect(await queries).toBeGreaterThan(0);
    // 5,000 − 500 swept + 500 new.
    expect(await getSessionEvents(db, "p1", "s1")).toHaveLength(5000);
  });

  it("goes on after a query fails", async () => {
    await expect(db.read("SELECT * FROM nope")).rejects.toThrow(/nope/);
    expect(await db.read("SELECT 1 AS n")).toEqual([{ n: 1 }]);
  });

  it("finishes a running query before it closes", async () => {
    const query = db.read(SLOW);
    await db.close();
    expect(await query).toHaveLength(1);
    db = await createDuckdbClient(join(dir, "store.duckdb"));
  });
});
