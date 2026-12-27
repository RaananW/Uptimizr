/**
 * Live API-key tests for `@uptimizr/db-clickhouse` (#329).
 *
 * Revoking a key writes a newer `ReplacingMergeTree` version of its row, which
 * only a real server can prove. **Skipped gracefully** when no ClickHouse server
 * is reachable (unless `CLICKHOUSE_PARITY_REQUIRED` is set). Uses a throwaway
 * database that it drops on teardown.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClickhouseClient, type ClickhouseClient } from "../client.js";
import { migrateClickhouse } from "../migrations.js";
import {
  createApiKey,
  createProject,
  listApiKeys,
  resolveApiKey,
  revokeApiKey,
} from "../projects.js";

const CH_URL = process.env.CLICKHOUSE_URL ?? "http://localhost:8123";
const CH_USER = process.env.CLICKHOUSE_USER ?? "default";
const CH_PASSWORD = process.env.CLICKHOUSE_PASSWORD ?? "";
const TEST_DB = "uptimizr_ch_api_keys_test";

/** Probe `/ping` so the suite can skip when the server is unreachable. */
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

describe.skipIf(!available)("clickhouse api keys", () => {
  let ch: ClickhouseClient;

  beforeAll(async () => {
    const settings = { url: CH_URL, database: TEST_DB, username: CH_USER, password: CH_PASSWORD };
    const admin = createClickhouseClient({ ...settings, database: "default" });
    await admin.command(`DROP DATABASE IF EXISTS ${TEST_DB}`);
    await admin.close();
    ch = createClickhouseClient(settings);
    await migrateClickhouse(ch, settings);
  });

  afterAll(async () => {
    await ch?.command(`DROP DATABASE IF EXISTS ${TEST_DB}`);
    await ch?.close();
  });

  it("lists keys without the key or its hash, and revokes one by id (#329)", async () => {
    const before = Date.now();
    const project = await createProject(ch, "Demo");
    const other = await createProject(ch, "Other");
    const agent = await createApiKey(ch, project.id, {
      capabilities: ["query", "annotate"],
      label: "weekly-report-agent",
      rateLimit: { max: 60, windowMs: 60_000 },
    });
    const elsewhere = await createApiKey(ch, other.id);

    const listed = await listApiKeys(ch, project.id);
    expect(listed).toEqual([agent.record]);
    expect(Object.keys(listed[0]!).sort()).toEqual([
      "capabilities",
      "createdAt",
      "id",
      "keyPrefix",
      "label",
      "projectId",
      "rateLimit",
      "revokedAt",
    ]);
    expect(Math.abs(listed[0]!.createdAt.getTime() - before)).toBeLessThan(60_000);
    const ids = (await listApiKeys(ch)).map((key) => key.id);
    expect(ids).toContain(agent.record.id);
    expect(ids).toContain(elsewhere.record.id);

    const revoked = await revokeApiKey(ch, agent.record.id);
    expect(revoked).toEqual({ ...agent.record, revokedAt: expect.any(Date) });
    expect(Math.abs(revoked!.revokedAt!.getTime() - before)).toBeLessThan(60_000);
    expect(await resolveApiKey(ch, agent.key)).toBeNull();
    expect(await resolveApiKey(ch, elsewhere.key)).toMatchObject({ projectId: other.id });

    // A second revocation keeps the first time, and the key stays listed.
    expect(await revokeApiKey(ch, agent.record.id)).toEqual(revoked);
    expect(await listApiKeys(ch, project.id)).toEqual([revoked]);
    expect(await revokeApiKey(ch, "nope")).toBeNull();
  });
});
