/**
 * Live store tests for `@uptimizr/db-clickhouse` (ADR 0020, #328): migrations,
 * the metadata that only a real server can prove (projects, API keys, the scene
 * registry and the agent audit log with its timestamps) and the replay-complete
 * session read. The counterpart of the Postgres and SQL Server store suites.
 * Aggregations, scene regions, project metadata, event retention and paged
 * session reads have suites of their own beside this one.
 *
 * **Skipped gracefully** when no ClickHouse server is reachable (unless
 * `CLICKHOUSE_PARITY_REQUIRED` is set, like the parity suite). Uses a throwaway
 * database that it drops on teardown.
 */

import { setTimeout } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AnyEvent, SceneProxy } from "@uptimizr/schema";
import {
  PARITY_EVENTS,
  PARITY_PROJECT_ID,
  PARITY_T0,
  hashApiKey,
  readDbSettings,
} from "@uptimizr/db";
import { createClickhouseClient, type ClickhouseClient } from "../client.js";
import { listAudit, pruneAudit, recordAudit } from "../audit.js";
import { getSessionEvents, getSessionMeta, insertEvents, streamSessionEvents } from "../events.js";
import { migrateClickhouse } from "../migrations.js";
import {
  createApiKey,
  createProject,
  getProject,
  listApiKeys,
  resolveApiKey,
  revokeApiKey,
} from "../projects.js";
import {
  getSceneRepresentation,
  listSceneRepresentations,
  upsertSceneProxy,
} from "../sceneRegistry.js";
import {
  clickhouseReachable,
  discardTestDatabase,
  openTestDatabase,
  testDatabaseName,
} from "./probe.js";

const DATABASE = testDatabaseName("store");
const SETTINGS = { ...readDbSettings().clickhouse, database: DATABASE };

const PID = PARITY_PROJECT_ID;
/** A second project, so per-project isolation can be asserted. */
const OTHER_PID = "other-project";
/** With milliseconds, which a wrong timestamp scale would lose. */
const CAPTURED_AT = PARITY_T0 + 123;

const T0 = PARITY_T0;

function ev(type: string, ts: number, extra: Record<string, unknown> = {}): AnyEvent {
  return {
    type,
    projectId: PID,
    sessionId: "s1",
    ts,
    sdkVersion: "0.1.0",
    ...extra,
  } as AnyEvent;
}

const CAMERA = { position: [0, 0, 0], direction: [0, 0, 1] };
const END = { durationMs: 1, reason: "manual" };

const SCENE_PROXY: SceneProxy = {
  version: 1,
  sceneId: "lobby",
  kind: "aabb",
  bounds: [-1, -1, -1, 1, 1, 1],
  upAxis: "y",
  unitScale: 1,
  meshes: [{ name: "box", aabb: [-1, -1, -1, 1, 1, 1] }],
  meshCount: 1,
  contentHash: "hash-1",
  capturedAt: CAPTURED_AT,
  sdkVersion: "0.1.0",
};

/** Asserts that the server stamped `date` just now, on the same clock scale as ours. */
function expectRecent(date: Date | null | undefined): void {
  expect(Math.abs((date?.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
}

const available = await clickhouseReachable();

describe.skipIf(!available)("clickhouse store", () => {
  let ch: ClickhouseClient;

  beforeAll(async () => {
    ch = await openTestDatabase(DATABASE);
  });

  beforeEach(async () => {
    for (const table of [
      "events",
      "node_samples",
      "projects",
      "api_keys",
      "scene_representations",
      "agent_audit",
    ]) {
      await ch.command(`TRUNCATE TABLE ${table}`);
    }
  });

  afterAll(() => discardTestDatabase(ch, DATABASE));

  it("re-runs migrations idempotently, also from concurrent boots", async () => {
    await Promise.all([migrateClickhouse(ch, SETTINGS), migrateClickhouse(ch, SETTINGS)]);
    await migrateClickhouse(ch, SETTINGS);
    const tables = await ch.query<{ name: string }>(
      `SELECT name FROM system.tables WHERE database = {database:String} ORDER BY name`,
      { database: DATABASE },
    );
    expect(tables.map((t) => t.name)).toEqual([
      "agent_audit",
      "annotations",
      "api_keys",
      "events",
      "events_daily",
      "glossary",
      "node_samples",
      "panel_specs",
      "perf_daily",
      "projects",
      "saved_analyses",
      "scene_regions",
      "scene_representations",
      "subscription_events",
      "subscriptions",
    ]);
  });

  it("orders rows stored before event_order, and new ones after them (ADR 0065)", async () => {
    const at = (type: string, ts: number, n: number, extra: Record<string, unknown> = {}) =>
      ev(type, ts, { sceneId: `n${n}`, ...extra });
    const custom = (n: number) => at("custom", T0, n, { name: "c" });
    const old = [
      [at("session_start", T0, 0), custom(1), at("camera_sample", T0, 2, CAMERA)],
      [at("camera_sample", T0, 3, CAMERA), custom(4), at("session_end", T0, 5, END)],
    ];
    for (const batch of old) {
      await insertEvents(ch, batch);
      await setTimeout(5);
    }
    // What the previous version leaves behind.
    await ch.command("ALTER TABLE events DROP COLUMN event_order");
    await ch.command("ALTER TABLE node_samples DROP COLUMN event_order");
    const { event_order: before } = (
      await ch.query<{ event_order?: number }>("SELECT * FROM events LIMIT 1")
    )[0]!;
    expect(before).toBeUndefined();

    await migrateClickhouse(ch, SETTINGS);
    const read = async () =>
      (await getSessionEvents(ch, PID, "s1")).map((e) => (e as { sceneId?: string }).sceneId);
    const stored = await read();
    // The ends of the session and the order of its batches are certain, the rest is not.
    expect(stored[0]).toBe("n0");
    expect([...stored.slice(1, 3)].sort()).toEqual(["n1", "n2"]);
    expect([...stored.slice(3, 5)].sort()).toEqual(["n3", "n4"]);
    expect(stored[5]).toBe("n5");
    expect(await read()).toEqual(stored);

    await insertEvents(ch, [custom(6), at("pointer_click", T0, 7, { screen: [0, 0] }), custom(8)]);
    expect(await read()).toEqual([...stored, "n6", "n7", "n8"]);
    expect(
      (await ch.query<{ n: number }>("SELECT count(*) AS n FROM events WHERE event_order > 0"))[0]!
        .n,
    ).toBe(3);
  });

  it("issues and resolves API keys (hashed, never plaintext)", async () => {
    const project = await createProject(ch, "Demo");
    expect(project.orgId).toBeNull();
    expectRecent(project.createdAt);
    expect(await getProject(ch, project.id)).toEqual(project);
    expect(await getProject(ch, "nope")).toBeNull();

    const { key, record } = await createApiKey(ch, project.id);
    expect(key.startsWith("utk_")).toBe(true);
    expect(record).toMatchObject({
      projectId: project.id,
      capabilities: ["query"],
      label: null,
      rateLimit: null,
      revokedAt: null,
    });
    expect(record.keyPrefix).toBe(key.slice(0, record.keyPrefix.length));

    const stored = await ch.query<{ key_hash: string }>("SELECT * FROM api_keys");
    expect(stored).toHaveLength(1);
    expect(stored[0]?.key_hash).toBe(hashApiKey(key));
    expect(JSON.stringify(stored)).not.toContain(key);

    expect(await resolveApiKey(ch, key)).toEqual({
      projectId: project.id,
      keyId: record.id,
      capabilities: ["query"],
      label: null,
      rateLimit: null,
    });
    expect(await resolveApiKey(ch, "utk_unknown")).toBeNull();

    const ingest = await createApiKey(ch, project.id, { capabilities: ["ingest"] });
    expect(await resolveApiKey(ch, ingest.key)).toMatchObject({ capabilities: ["ingest"] });
  });

  it("issues an agent key with a capability set, label and per-key rate limit (#309)", async () => {
    const project = await createProject(ch, "Demo");
    const { key, record } = await createApiKey(ch, project.id, {
      // Deliberately out of canonical order — normalized on the way in.
      capabilities: ["annotate", "query:raw", "query"],
      label: "weekly-report-agent",
      rateLimit: { max: 60, windowMs: 60_000 },
    });
    expect(record.capabilities).toEqual(["query", "annotate", "query:raw"]);
    expect(await resolveApiKey(ch, key)).toEqual({
      projectId: project.id,
      keyId: record.id,
      capabilities: ["query", "annotate", "query:raw"],
      label: "weekly-report-agent",
      rateLimit: { max: 60, windowMs: 60_000 },
    });
  });

  it("lists keys without the key or its hash, and revokes one by id (#329)", async () => {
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
    expectRecent(listed[0]!.createdAt);
    const ids = (await listApiKeys(ch)).map((key) => key.id);
    expect(ids).toContain(agent.record.id);
    expect(ids).toContain(elsewhere.record.id);

    // Revoking writes a newer `ReplacingMergeTree` version of the row.
    const revoked = await revokeApiKey(ch, agent.record.id);
    expect(revoked).toEqual({ ...agent.record, revokedAt: expect.any(Date) });
    expectRecent(revoked!.revokedAt);
    expect(await resolveApiKey(ch, agent.key)).toBeNull();
    expect(await resolveApiKey(ch, elsewhere.key)).toMatchObject({ projectId: other.id });

    // A second revocation keeps the first time, and the key stays listed.
    expect(await revokeApiKey(ch, agent.record.id)).toEqual(revoked);
    expect(await listApiKeys(ch, project.id)).toEqual([revoked]);
    expect(await revokeApiKey(ch, "nope")).toBeNull();
  });

  it("grandfathers a legacy key that predates the capability set (#309)", async () => {
    const project = await createProject(ch, "Demo");
    // A row exactly as the pre-#309 code wrote it: singular `capability` only. The
    // column's `DEFAULT capability` is what reads it as a set.
    await ch.insert("api_keys", [
      {
        id: "legacy-1",
        project_id: project.id,
        key_hash: hashApiKey("utk_legacy_plaintext"),
        key_prefix: "utk_legacy__",
        capability: "ingest",
        version: 1,
      },
    ]);
    expect(await resolveApiKey(ch, "utk_legacy_plaintext")).toEqual({
      projectId: project.id,
      keyId: "legacy-1",
      capabilities: ["ingest"],
      label: null,
      rateLimit: null,
    });
  });

  it("records, reads and expires agent audit rows (#309)", async () => {
    const project = await createProject(ch, "Demo");
    const { record } = await createApiKey(ch, project.id);
    const base = Date.UTC(2026, 0, 1, 12, 0, 0, 123);
    for (let i = 0; i < 3; i += 1) {
      await recordAudit(ch, {
        projectId: project.id,
        keyId: record.id,
        surface: "http",
        toolOrPath: "/api/v1/meshes/top",
        params: `{"limit":${i}}`,
        rowCount: i,
        durationMs: 5 + i,
        status: 200,
        at: new Date(base + i * 60_000),
      });
    }

    const all = await listAudit(ch, project.id);
    expect(all.map((row) => row.params)).toEqual(['{"limit":2}', '{"limit":1}', '{"limit":0}']);
    expect(all[0]).toMatchObject({ keyId: record.id, surface: "http", rowCount: 2, status: 200 });
    expect(all.map((row) => row.at.getTime())).toEqual([base + 120_000, base + 60_000, base]);
    // What the server itself makes of the time, not only our own way back.
    const [stored] = await ch.query<{ at: string }>(
      "SELECT formatDateTime(max(at), '%F %T', 'UTC') AS at FROM agent_audit",
    );
    expect(stored?.at).toBe("2026-01-01 12:02:00");

    expect(await listAudit(ch, project.id, { limit: 1 })).toHaveLength(1);
    expect(
      (await listAudit(ch, project.id, { since: base + 60_000, until: base + 120_000 })).map(
        (row) => row.params,
      ),
    ).toEqual(['{"limit":1}']);
    expect(await listAudit(ch, OTHER_PID)).toEqual([]);

    await pruneAudit(ch, base + 120_000);
    expect(await listAudit(ch, project.id)).toHaveLength(1);
    // Idempotent: a second sweep over the same cutoff changes nothing.
    await pruneAudit(ch, base + 120_000);
    expect(await listAudit(ch, project.id)).toHaveLength(1);
  });

  // A server or user can set any of these, and the default differs between versions.
  it.each(["basic", "best_effort", "best_effort_us"])(
    "stores the time of an audit row when date_time_input_format is %s",
    async (format) => {
      const url = new URL(SETTINGS.url);
      url.searchParams.set("clickhouse_setting_date_time_input_format", format);
      const client = createClickhouseClient({ ...SETTINGS, url: url.href });
      try {
        const [setting] = await client.query<{ format: string }>(
          "SELECT getSetting('date_time_input_format') AS format",
        );
        expect(setting?.format).toBe(format);
        const at = new Date(Date.UTC(2026, 0, 1, 12, 0, 0, 123));
        await recordAudit(client, {
          projectId: PID,
          keyId: "key_1",
          surface: "http",
          toolOrPath: "/api/v1/meshes/top",
          params: "{}",
          durationMs: 1,
          status: 200,
          at,
        });
        expect((await listAudit(ch, PID)).map((row) => row.at)).toEqual([at]);
      } finally {
        await client.close();
      }
    },
  );

  it("reads and expires rows that ClickHouse 26.8+ stored 1000 times too late", async () => {
    const base = Date.UTC(2026, 0, 1, 12, 0, 0, 123);
    const entry = {
      projectId: PID,
      keyId: "key_1",
      surface: "http" as const,
      toolOrPath: "/api/v1/meshes/top",
      durationMs: 1,
      status: 200,
    };
    // What earlier releases left in the column there, written so that every version stores it.
    const storeWrong = (params: string, ms: number) =>
      ch.command(
        `INSERT INTO agent_audit (id, project_id, key_id, at, tool_or_path, params)
         SELECT {params:String}, {projectId:String}, 'key_1',
                fromUnixTimestamp64Milli(toInt64(${ms} * 1000)), '/api/v1/meshes/top', {params:String}`,
        { params, projectId: PID },
      );
    await storeWrong("wrong-1", base);
    await recordAudit(ch, { ...entry, params: "right-2", at: new Date(base + 60_000) });
    await storeWrong("wrong-3", base + 120_000);
    await recordAudit(ch, { ...entry, params: "right-4", at: new Date(base + 180_000) });
    await ch.command("OPTIMIZE TABLE agent_audit FINAL");

    const read = async (opts?: Parameters<typeof listAudit>[2]) =>
      (await listAudit(ch, PID, opts)).map((row) => [row.params, row.at.getTime() - base]);
    expect(await read()).toEqual([
      ["right-4", 180_000],
      ["wrong-3", 120_000],
      ["right-2", 60_000],
      ["wrong-1", 0],
    ]);
    expect(await read({ limit: 1 })).toEqual([["right-4", 180_000]]);
    expect(await read({ since: base + 60_000, until: base + 180_000 })).toEqual([
      ["wrong-3", 120_000],
      ["right-2", 60_000],
    ]);

    await pruneAudit(ch, base + 120_000);
    expect(await read()).toEqual([
      ["right-4", 180_000],
      ["wrong-3", 120_000],
    ]);
  });

  it("stamps an audit row without a time with the current one", async () => {
    await recordAudit(ch, {
      projectId: PID,
      keyId: "key_1",
      surface: "mcp-http",
      toolOrPath: "top_meshes",
      params: "{}",
      durationMs: 1.9,
      status: 200,
    });
    const [row] = await listAudit(ch, PID);
    expectRecent(row?.at);
    expect(row).toMatchObject({ surface: "mcp-http", rowCount: null, durationMs: 1 });
  });

  it("returns a replay-complete session timeline (read + stream) with exact payloads", async () => {
    await insertEvents(ch, PARITY_EVENTS);
    const timeline = await getSessionEvents(ch, PID, "s1");
    const expected = PARITY_EVENTS.filter((e) => e.sessionId === "s1").sort((a, b) => a.ts - b.ts);
    expect(timeline).toEqual(expected);

    const streamed: AnyEvent[] = [];
    for await (const event of streamSessionEvents(ch, PID, "s1")) streamed.push(event);
    expect(streamed).toEqual(timeline);

    const meta = await getSessionMeta(ch, PID, "s1");
    expect(meta).toMatchObject({
      sessionId: "s1",
      scene: { cameraType: "arc-rotate" },
      user: { id: "anon-1" },
      device: { engine: "webgpu" },
    });
    expect(meta?.startedAt).toMatch(/^2024-06-16 10:00:00/);
    expect(await getSessionMeta(ch, PID, "missing")).toBeNull();
  });

  it("stores and reads back a scene proxy, keeping the label on relabel-less upserts", async () => {
    const saved = await upsertSceneProxy(ch, PID, SCENE_PROXY, "Lobby");
    expect(saved).toMatchObject({ sceneId: "lobby", kind: "proxy", label: "Lobby", upAxis: "y" });
    expect(saved.bounds).toEqual([-1, -1, -1, 1, 1, 1]);
    expect(saved.capturedAt?.getTime()).toBe(CAPTURED_AT);
    expectRecent(saved.updatedAt);

    const again = await upsertSceneProxy(ch, PID, { ...SCENE_PROXY, contentHash: "hash-2" });
    expect(again).toMatchObject({ label: "Lobby", contentHash: "hash-2" });

    const fetched = await getSceneRepresentation(ch, PID, "lobby");
    expect(fetched?.proxy?.meshes[0]?.name).toBe("box");
    expect(await getSceneRepresentation(ch, PID, "nope")).toBeNull();
    expect(await getSceneRepresentation(ch, OTHER_PID, "lobby")).toBeNull();

    const list = await listSceneRepresentations(ch, PID);
    expect(list).toEqual([
      expect.objectContaining({ sceneId: "lobby", label: "Lobby", contentHash: "hash-2" }),
    ]);
    expect(list[0]?.capturedAt?.getTime()).toBe(CAPTURED_AT);
  });
});
