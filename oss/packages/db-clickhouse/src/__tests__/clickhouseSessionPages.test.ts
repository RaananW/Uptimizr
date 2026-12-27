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
import { createClickhouseClient, type ClickhouseClient } from "../client.js";
import { getSessionEvents, insertEvents, streamSessionEvents } from "../events.js";
import { migrateClickhouse } from "../migrations.js";

const CH_URL = process.env.CLICKHOUSE_URL ?? "http://localhost:8123";
const CH_USER = process.env.CLICKHOUSE_USER ?? "default";
const CH_PASSWORD = process.env.CLICKHOUSE_PASSWORD ?? "";
const TEST_DB = "uptimizr_ch_session_pages_test";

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

async function clickhouseReachable(): Promise<boolean> {
  let reason: unknown;
  try {
    const res = await fetch(`${CH_URL.replace(/\/$/, "")}/ping`, {
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) return true;
    reason = new Error(`HTTP ${res.status}`);
  } catch (error) {
    reason = error;
  }
  if (process.env.CLICKHOUSE_PARITY_REQUIRED) {
    throw new Error(
      `CLICKHOUSE_PARITY_REQUIRED is set but ClickHouse is unreachable at ${CH_URL}`,
      { cause: reason },
    );
  }
  return false;
}

const available = await clickhouseReachable();

describe.skipIf(!available)("clickhouse paged session reads", () => {
  let ch: ClickhouseClient;

  beforeAll(async () => {
    const settings = {
      url: CH_URL,
      database: TEST_DB,
      username: CH_USER,
      password: CH_PASSWORD,
    };
    ch = createClickhouseClient(settings);
    await migrateClickhouse(ch, settings);
  });

  beforeEach(async () => {
    await ch.command(`TRUNCATE TABLE IF EXISTS events`);
    await ch.command(`TRUNCATE TABLE IF EXISTS node_samples`);
  });

  afterAll(async () => {
    if (ch) {
      await ch.command(`DROP DATABASE IF EXISTS ${TEST_DB}`);
      await ch.close();
    }
  });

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
