import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { buildEventTypeCounts, duckdbDialect } from "../index.js";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import {
  getSessionEvents,
  getSessionMeta,
  insertEvents,
  pruneEvents,
  streamSessionEvents,
} from "../duckdb/events.js";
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
  let release = (): void => {};

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "uptimizr-read-connection-"));
    db = await createDuckdbClient(join(dir, "store.duckdb"));
    await migrateDuckdb(db);
  });

  afterEach(async () => {
    release();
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

  it("answers every query and session read while a write holds the main connection", async () => {
    const start = { ...batch(0, 1)[0], type: "session_start" } as AnyEvent;
    const node = {
      ...batch(1, 1)[0],
      type: "node_transform",
      nodeId: "door",
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
    } as AnyEvent;
    await insertEvents(db, [start, node, ...batch(2, 3)]);
    let released = false;
    const write = db
      .exclusive(() => new Promise<void>((resolve) => (release = resolve)))
      .then(() => (released = true));

    // A read that used the main connection would wait for the write, and time out.
    const spec = buildEventTypeCounts("p1", {}, duckdbDialect);
    expect(await runDuckdbQuery(db, spec)).not.toHaveLength(0);
    expect(await getSessionEvents(db, "p1", "s1")).toHaveLength(5);
    const streamed: AnyEvent[] = [];
    for await (const event of streamSessionEvents(db, "p1", "s1", 2)) streamed.push(event);
    expect(streamed).toHaveLength(5);
    expect(await getSessionMeta(db, "p1", "s1")).not.toBeNull();
    expect(released).toBe(false);

    release();
    await write;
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
