import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import { getSessionEvents, insertEvents, streamSessionEvents } from "../duckdb/events.js";
import { migrateDuckdb } from "../duckdb/migrations.js";
import { readSessionPages, type SessionPageSource } from "../sessionPages.js";

const BASE = Date.UTC(2024, 5, 16);

function event(at: number, extra: Record<string, unknown> = {}): AnyEvent {
  return {
    type: "frame_perf",
    projectId: "p1",
    sessionId: "s1",
    ts: BASE + at,
    sdkVersion: "0.1.0",
    fps: 60,
    ...extra,
  } as AnyEvent;
}

function node(at: number, nodeId = "door"): AnyEvent {
  return event(at, {
    type: "node_transform",
    nodeId,
    fps: undefined,
    position: [at, 0, 0],
    rotation: [0, 0, 0, 1],
  });
}

async function collect(stream: AsyncIterable<AnyEvent>): Promise<AnyEvent[]> {
  const events: AnyEvent[] = [];
  for await (const item of stream) events.push(item);
  return events;
}

const summary = (events: readonly AnyEvent[]) => events.map((e) => [e.ts - BASE, e.type]);

/** A session is read for replay in bounded pages (#407, ADR 0063). */
describe("paged session reads", { timeout: 30_000 }, () => {
  let db: DuckdbClient;

  beforeEach(async () => {
    db = await createDuckdbClient(":memory:");
    await migrateDuckdb(db);
  });

  afterEach(() => db.close());

  it("returns the same ordered events for every page size", async () => {
    // Groups of equal timestamps, in both tables, that no page size lines up with.
    const events = Array.from({ length: 60 }, (_, i) => event(Math.floor(i / 7) * 10, { fps: i }));
    const nodes = Array.from({ length: 40 }, (_, i) => node(Math.floor(i / 3) * 10, `n${i}`));
    await insertEvents(db, [...events, ...nodes]);
    await insertEvents(db, [event(5, { sessionId: "s2" }), event(5, { projectId: "p2" })]);

    const whole = await getSessionEvents(db, "p1", "s1");
    expect(whole).toHaveLength(100);
    for (const pageRows of [1, 3, 7, 50, 101]) {
      const paged = await collect(streamSessionEvents(db, "p1", "s1", pageRows));
      expect(summary(paged)).toEqual(summary(whole));
      expect(new Set(paged.map((e) => JSON.stringify(e))).size).toBe(100);
    }
  });

  it("puts wide events before node samples of the same millisecond, on every page", async () => {
    await insertEvents(db, [node(10), event(10), node(0), event(0), event(20), node(20)]);
    for (const pageRows of [1, 2, 3, 100]) {
      expect(summary(await collect(streamSessionEvents(db, "p1", "s1", pageRows)))).toEqual([
        [0, "frame_perf"],
        [0, "node_transform"],
        [10, "frame_perf"],
        [10, "node_transform"],
        [20, "frame_perf"],
        [20, "node_transform"],
      ]);
    }
  });

  it("keeps events of the same millisecond in the order they were stored", async () => {
    const count = 5_050;
    const at = (i: number) => Math.floor(i / 4);
    await insertEvents(
      db,
      Array.from({ length: count }, (_, i) => event(at(i), { fps: i })),
    );
    await insertEvents(
      db,
      Array.from({ length: count }, (_, i) => node(at(i), `n${i}`)),
    );
    const inOrder = Array.from({ length: count }, (_, i) => i);
    for (const pageRows of [100, 5_000]) {
      const read = await collect(streamSessionEvents(db, "p1", "s1", pageRows));
      const wide = read.flatMap((e) => (e.type === "frame_perf" ? [e.fps] : []));
      const nodes = read.flatMap((e) => (e.type === "node_transform" ? [e.nodeId] : []));
      expect(wide).toEqual(inOrder);
      expect(nodes).toEqual(inOrder.map((i) => `n${i}`));
    }
  });

  it("reads one session that spans several default pages", async () => {
    await insertEvents(
      db,
      Array.from({ length: 12_000 }, (_, i) => (i % 3 === 0 ? node(i) : event(i))),
    );
    const events = await getSessionEvents(db, "p1", "s1");
    expect(events.map((e) => e.ts - BASE)).toEqual(Array.from({ length: 12_000 }, (_, i) => i));
  });

  it("yields nothing for an unknown session", async () => {
    expect(await getSessionEvents(db, "p1", "nope")).toEqual([]);
  });

  it("skips a stored payload that no longer fits the schema", async () => {
    await insertEvents(db, [event(0), event(1), event(2)]);
    await db.run(`UPDATE events SET payload = '{"type":"retired"}' WHERE epoch_ms(ts) = $ts`, {
      ts: BASE + 1,
    });
    expect(summary(await collect(streamSessionEvents(db, "p1", "s1", 1)))).toEqual([
      [0, "frame_perf"],
      [2, "frame_perf"],
    ]);
  });

  it("holds no query open while the caller is slow", async () => {
    await insertEvents(
      db,
      Array.from({ length: 10 }, (_, i) => event(i)),
    );
    const stream = streamSessionEvents(db, "p1", "s1", 2);
    await stream.next();
    // The reader is parked mid-session; other reads and writes still go through.
    expect(await db.read("SELECT 1 AS one")).toEqual([{ one: 1 }]);
    await insertEvents(db, [event(20)]);
    expect((await collect(stream)).map((e) => e.ts - BASE)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 20,
    ]);
  });

  it("reads a page only when the caller gets to it", async () => {
    const ranges: unknown[] = [];
    const source: SessionPageSource = {
      pageEnds: async () => [BASE, BASE, BASE + 5],
      events: async (range) => {
        ranges.push(range);
        return [event(ranges.length)];
      },
      nodeSamples: async () => [],
    };
    const stream = readSessionPages(source, 1);
    await stream.next();
    expect(ranges).toEqual([{ after: undefined, until: BASE }]);
    await collect(stream);
    expect(ranges).toEqual([
      { after: undefined, until: BASE },
      { after: BASE, until: BASE + 5 },
      { after: BASE + 5, until: undefined },
    ]);
  });
});
