/**
 * Live event-retention test for `@uptimizr/db-clickhouse` (ADR 0052): the
 * lightweight `DELETE` is engine-specific, so it is proven against a real server.
 *
 * **Skipped gracefully** when no ClickHouse server is reachable (unless
 * `CLICKHOUSE_PARITY_REQUIRED` is set, like the parity suite). Uses a throwaway
 * database that it drops on teardown.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import type { ClickhouseClient } from "../client.js";
import { getSessionEvents, insertEvents, pruneEvents } from "../events.js";
import { createProject } from "../projects.js";
import {
  clickhouseReachable,
  discardTestDatabase,
  openTestDatabase,
  testDatabaseName,
} from "./probe.js";

const DATABASE = testDatabaseName("retention");

const DAY = 24 * 60 * 60 * 1000;
const CUTOFF = Date.UTC(2024, 5, 16, 0, 0, 0);

function ev(type: string, ts: number, extra: Record<string, unknown> = {}): AnyEvent {
  return {
    type,
    projectId: "p1",
    sessionId: "s1",
    ts,
    sdkVersion: "0.1.0",
    sceneId: "lobby",
    ...extra,
  } as AnyEvent;
}

const nodeSample = (ts: number): AnyEvent =>
  ev("node_transform", ts, { nodeId: "door", position: [1, 2, 3], rotation: [0, 0, 0, 1] });

const available = await clickhouseReachable();

describe.skipIf(!available)("clickhouse event retention", () => {
  let ch: ClickhouseClient;

  beforeAll(async () => {
    ch = await openTestDatabase(DATABASE);
  });

  beforeEach(async () => {
    await ch.command(`TRUNCATE TABLE IF EXISTS events`);
    await ch.command(`TRUNCATE TABLE IF EXISTS node_samples`);
  });

  afterAll(() => discardTestDatabase(ch, DATABASE));

  it("deletes wide events and node samples before the cutoff, and is idempotent", async () => {
    const project = await createProject(ch, "Demo");
    await insertEvents(ch, [
      ev("frame_perf", CUTOFF - 2 * DAY, { fps: 30 }),
      ev("frame_perf", CUTOFF - 1, { fps: 31 }),
      ev("frame_perf", CUTOFF, { fps: 32 }),
      nodeSample(CUTOFF - DAY),
      nodeSample(CUTOFF + DAY),
    ]);

    await pruneEvents(ch, CUTOFF);
    await pruneEvents(ch, CUTOFF);

    const left = await getSessionEvents(ch, "p1", "s1");
    expect(left.map((e) => [e.type, e.ts])).toEqual([
      ["frame_perf", CUTOFF],
      ["node_transform", CUTOFF + DAY],
    ]);
    // Metadata is not swept.
    const projects = await ch.query<{ n: number }>(
      `SELECT count() AS n FROM projects WHERE id = {id:String}`,
      { id: project.id },
    );
    expect(projects[0]?.n).toBe(1);
  });
});
