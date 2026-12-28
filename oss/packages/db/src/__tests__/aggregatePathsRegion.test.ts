import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { buildAggregateTrajectories, duckdbDialect } from "../index.js";
import type { AggregateTrajectoryPointRow, WorldAabb } from "../index.js";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import { migrateDuckdb } from "../duckdb/migrations.js";
import { insertEvents } from "../duckdb/events.js";
import { runDuckdbQuery } from "../duckdb/queries.js";

/**
 * What `region` means for a path (#325). The parity suite checks the clip on
 * every engine; this suite pins the cases its shared fixtures do not contain: a
 * path that leaves the box and comes back, one that never enters, the box edge,
 * and height.
 */

const PID = "paths-region-project";
const T0 = Date.UTC(2024, 5, 16, 10, 0, 0);
const RANGE = { since: T0 - 60_000, until: T0 + 60_000 };

/** A 4 × 3 × 4 room at the origin; paths below walk along X. */
const ROOM: WorldAabb = [0, 0, 0, 4, 3, 4];

function walk(sessionId: string, positions: Array<[number, number, number]>): AnyEvent[] {
  return positions.map(
    (position, i) =>
      ({
        type: "camera_sample",
        projectId: PID,
        sessionId,
        ts: T0 + i * 1000,
        sdkVersion: "0.1.0",
        sceneId: "lobby",
        position,
        direction: [0, 0, 1],
      }) as AnyEvent,
  );
}

describe("buildAggregateTrajectories region", () => {
  let db: DuckdbClient;

  beforeEach(async () => {
    db = await createDuckdbClient(":memory:");
    await migrateDuckdb(db);
  });

  afterEach(async () => {
    await db.close();
  });

  /** `[session, seconds since T0, gx, gz]` per returned point, in query order. */
  async function run(
    opts: { region?: WorldAabb; limit?: number } = {},
  ): Promise<Array<[string, number, number, number]>> {
    const rows = await runDuckdbQuery<AggregateTrajectoryPointRow>(
      db,
      buildAggregateTrajectories(PID, { ...RANGE, cellSize: 1, ...opts }, duckdbDialect),
    );
    return rows.map((r) => [r.session_id, (Number(r.ts) - T0) / 1000, Number(r.gx), Number(r.gz)]);
  }

  it("keeps both visits of a path that leaves the box and comes back", async () => {
    await insertEvents(
      db,
      walk("returns", [
        [1, 1.6, 1],
        [9, 1.6, 1],
        [9, 1.6, 9],
        [2, 1.6, 2],
      ]),
    );
    // The two samples outside are gone; the jump in `ts` marks the time away.
    expect(await run({ region: ROOM })).toEqual([
      ["returns", 0, 1, 1],
      ["returns", 3, 2, 2],
    ]);
  });

  it("returns nothing for a session that never enters", async () => {
    await insertEvents(db, [
      ...walk("inside", [[1, 1.6, 1]]),
      ...walk("outside", [
        [9, 1.6, 9],
        [10, 1.6, 9],
      ]),
    ]);
    expect(await run({ region: ROOM })).toEqual([["inside", 0, 1, 1]]);
  });

  it("does not infer a crossing from samples on either side of the box", async () => {
    await insertEvents(
      db,
      walk("crosses", [
        [-1, 1.6, 2],
        [5, 1.6, 2],
      ]),
    );
    expect(await run({ region: ROOM })).toEqual([]);
  });

  it("includes the box edge and tests height as well as the ground plane", async () => {
    await insertEvents(db, [
      ...walk("edge", [
        [0, 0, 0],
        [4, 3, 4],
      ]),
      ...walk("upstairs", [[2, 6, 2]]),
    ]);
    expect(await run({ region: ROOM })).toEqual([
      ["edge", 0, 0, 0],
      ["edge", 1, 4, 4],
    ]);
  });

  it("spends the row cap on points inside the box", async () => {
    await insertEvents(db, [
      ...walk("a-outside", [
        [9, 1.6, 9],
        [9, 1.6, 9],
      ]),
      ...walk("b-inside", [[1, 1.6, 1]]),
    ]);
    expect(await run({ region: ROOM, limit: 1 })).toEqual([["b-inside", 0, 1, 1]]);
  });

  it("leaves the query unchanged when no region is given", async () => {
    const spec = buildAggregateTrajectories(PID, RANGE, duckdbDialect);
    expect(Object.keys(spec.query_params).filter((key) => key.startsWith("reg"))).toEqual([]);
    await insertEvents(
      db,
      walk("all", [
        [1, 1.6, 1],
        [9, 1.6, 1],
      ]),
    );
    expect(await run()).toHaveLength(2);
  });
});
