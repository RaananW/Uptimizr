import { describe, expect, it } from "vitest";
import { recordAudit } from "../audit.js";
import type { ClickhouseClient } from "../client.js";

describe("recordAudit", () => {
  // No server needed, so this also holds on a machine that only has an old ClickHouse. A bare
  // number means milliseconds before ClickHouse 26.8 and seconds from 26.8 on.
  it("sends the time as a string of Unix seconds, with its milliseconds", async () => {
    const sent: Record<string, unknown>[] = [];
    const client = {
      insert: async (_table: string, rows: readonly Record<string, unknown>[]) => {
        sent.push(...rows);
      },
    } as unknown as ClickhouseClient;
    for (const ms of [123, 120, 0]) {
      await recordAudit(client, {
        projectId: "p",
        keyId: "k",
        surface: "http",
        toolOrPath: "/api/v1/meshes/top",
        params: "{}",
        durationMs: 1,
        status: 200,
        at: new Date(Date.UTC(2026, 0, 1, 12, 0, 0, ms)),
      });
    }
    expect(sent.map((row) => row.at)).toEqual([
      "1767268800.123",
      "1767268800.120",
      "1767268800.000",
    ]);
  });
});
