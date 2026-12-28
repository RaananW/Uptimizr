/**
 * Live test of the paged session read for `@uptimizr/db-clickhouse` (ADR 0063): its
 * timestamp conditions are engine-specific, so they are proven against a real server.
 *
 * **Skipped gracefully** when no ClickHouse server is reachable (unless
 * `CLICKHOUSE_PARITY_REQUIRED` is set, like the parity suite). Uses a throwaway
 * database that it drops on teardown.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import type { ClickhouseClient } from "../client.js";
import { getSessionEvents, insertEvents, streamSessionEvents } from "../events.js";
import {
  clickhouseReachable,
  discardTestDatabase,
  openTestDatabase,
  testDatabaseName,
} from "./probe.js";

const DATABASE = testDatabaseName("session_pages");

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

const available = await clickhouseReachable();

describe.skipIf(!available)("clickhouse paged session reads", () => {
  let ch: ClickhouseClient;

  beforeAll(async () => {
    ch = await openTestDatabase(DATABASE);
  });

  beforeEach(async () => {
    await ch.command(`TRUNCATE TABLE IF EXISTS events`);
    await ch.command(`TRUNCATE TABLE IF EXISTS node_samples`);
  });

  afterAll(() => discardTestDatabase(ch, DATABASE));

  it(
    "pages a session without losing or repeating events that share a timestamp (#407)",
    { timeout: 30_000 },
    async () => {
      const base = Date.UTC(2024, 5, 16) + 123;
      const wide = Array.from({ length: 30 }, (_, i) =>
        ev("frame_perf", base + Math.floor(i / 7) * 10, { fps: i }),
      );
      const nodes = Array.from({ length: 20 }, (_, i) =>
        ev("node_transform", base + Math.floor(i / 3) * 10, {
          nodeId: `n${i}`,
          position: [i, 0, 0],
          rotation: [0, 0, 0, 1],
        }),
      );
      await insertEvents(ch, [
        ...wide,
        ...nodes,
        ev("frame_perf", base, { sessionId: "s2", fps: 99 }),
      ]);

      const summary = (events: readonly AnyEvent[]) => events.map((e) => [e.ts, e.type]);
      const whole = await getSessionEvents(ch, "p1", "s1");
      expect(whole).toHaveLength(50);
      expect(whole.map((e) => e.ts)).toEqual(whole.map((e) => e.ts).sort((a, b) => a - b));
      // The rows end on 7 timestamps. Each page takes two queries, after one for its bounds.
      for (const [pageRows, pages] of [
        [1, 8],
        [3, 7],
        [10, 6],
        [50, 2],
      ] as const) {
        const query = vi.spyOn(ch, "query");
        const paged: AnyEvent[] = [];
        for await (const event of streamSessionEvents(ch, "p1", "s1", pageRows)) paged.push(event);
        expect(query).toHaveBeenCalledTimes(1 + 2 * pages);
        query.mockRestore();
        expect(summary(paged)).toEqual(summary(whole));
        expect(new Set(paged.map((e) => JSON.stringify(e))).size).toBe(50);
      }
    },
  );
});
