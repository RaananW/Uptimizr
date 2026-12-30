/**
 * Live store tests for `@uptimizr/db-postgres` (ADR 0020, #84): metadata
 * (projects, API keys, scene registry), replay-complete session reads (wide
 * events + `node_samples`, ADR 0027), the `jsonb` payload round trip, concurrent
 * idempotent migrations, and a cross-engine smoke that executes **every**
 * `build*` aggregation of `@uptimizr/db` — including the ones outside
 * `PARITY_CASES` and the filtered / spatial option variants — on Postgres and
 * DuckDB over the same fixtures and asserts identical rows.
 *
 * Skipped gracefully when no Postgres server is reachable (`POSTGRES_URL` /
 * `DATABASE_URL`; defaults to the local docker-compose instance). Works in a
 * throwaway schema dropped on teardown.
 */

import { setTimeout } from "node:timers/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyEvent, PanelSpecV1, SceneProxy } from "@uptimizr/schema";
// The aggregation module specifically, not the package barrel: the barrel also
// re-exports pure helpers whose names begin with `build` but which emit no
// `QuerySpec` (`buildSessionNarrative`, ADR 0051 §7), and this sweep is about
// SQL parity.
import * as aggregations from "@uptimizr/db/query";
import {
  PARITY_EVENTS,
  PARITY_PROJECT_ID,
  PARITY_RANGE,
  PARITY_T0,
  buildEventTypeCounts,
  buildListSessions,
  createDuckdbClient,
  ENGINE_FORMATTED_COLUMNS,
  diffParity,
  duckdbDialect,
  duckdbInsertEvents,
  hashApiKey,
  migrateDuckdb,
  postgresDialect,
  readDbSettings,
  runDuckdbQuery,
  type Dialect,
  type DuckdbClient,
  type PostgresSettings,
  type QuerySpec,
} from "@uptimizr/db";
import { createPostgresClient, type PostgresClient } from "../client.js";
import { migratePostgres } from "../migrations.js";
import {
  getSessionEvents,
  getSessionMeta,
  insertEvents,
  pruneEvents,
  streamSessionEvents,
} from "../events.js";
import {
  createApiKey,
  createProject,
  getProject,
  listApiKeys,
  resolveApiKey,
  revokeApiKey,
} from "../projects.js";
import { listAudit, pruneAudit, recordAudit } from "../audit.js";
import {
  getSceneRepresentation,
  listSceneRepresentations,
  upsertSceneProxy,
} from "../sceneRegistry.js";
import { getSceneRegions, listSceneRegions, putSceneRegions } from "../sceneRegions.js";
import {
  createAnnotation,
  createSavedAnalysis,
  deleteAnnotation,
  deleteGlossaryEntry,
  deleteSavedAnalysis,
  listAnnotations,
  listGlossary,
  listSavedAnalyses,
  putGlossaryEntry,
} from "../projectMetadata.js";
import {
  createPanelSpec,
  deletePanelSpec,
  listPanelSpecs,
  updatePanelSpec,
} from "../panelSpecs.js";
import { runPostgresQuery } from "../queries.js";
import { dropTestSchema, postgresReachable, testSchemaName } from "./probe.js";

const SETTINGS: PostgresSettings = {
  ...readDbSettings().postgres,
  schema: testSchemaName("store"),
};

const available = await postgresReachable(SETTINGS.url);

const PID = PARITY_PROJECT_ID;
/** A second project, so per-project isolation can be asserted. */
const OTHER_PID = "other-project";
const T0 = PARITY_T0;

function ev(type: string, ts: number, extra: Record<string, unknown> = {}): AnyEvent {
  return {
    type,
    projectId: PID,
    sessionId: "s1",
    ts,
    sdkVersion: "0.1.0",
    sceneId: "lobby",
    ...extra,
  } as AnyEvent;
}

/**
 * The parity fixtures plus one or more events of every type their first project
 * lacks, so the cross-engine smoke below finds something in that project for every
 * builder and filter.
 */
const EXTENDED_EVENTS: AnyEvent[] = [
  // Only the project the test reads: every one of its cases inserts these again.
  ...PARITY_EVENTS.filter((event) => event.projectId === PID),
  ev("mesh_interaction", T0 + 2_500, { mesh: "box", kind: "hover", source: "mouse" }),
  ev("mesh_interaction", T0 + 2_600, {
    mesh: "box",
    kind: "pick",
    source: "touch",
    point: [0.2, 0.2, 0.2],
  }),
  ev("mesh_interaction", T0 + 4_500, {
    mesh: "sphere",
    kind: "drag",
    source: "mouse",
    point: [5, 5, 5],
  }),
  ev("hover_dwell", T0 + 2_700, { mesh: "box", dwellMs: 1200, source: "mouse" }),
  ev("hover_dwell", T0 + 2_800, { mesh: "sphere", dwellMs: 300, source: "mouse" }),
  ev("compile_stall", T0 + 5_500, { durationMs: 18, phase: "shader" }),
  ev("compile_stall", T0 + 5_600, { durationMs: 40, phase: "pipeline" }),
  ev("resource_sample", T0 + 5_700, {
    textureBytes: 1_000_000,
    geometryBytes: 500_000,
    triangles: 120_000,
    vertices: 90_000,
    jsHeapBytes: 40_000_000,
  }),
  ev("capability_change", T0 + 5_800, {
    kind: "graphics-backend",
    from: "webgpu",
    to: "webgl2",
    reason: "device-init-failed",
  }),
  ev("camera_gesture", T0 + 5_900, { kind: "orbit", durationMs: 500 }),
  ev("input_action", T0 + 6_100, { action: "rotate-left", code: "KeyA", source: "keyboard" }),
  ev("scene_change", T0 + 6_200, { sceneId: "lobby" }),
  ev("scene_change", T0 + 6_300, { sceneId: "arena" }),
  ev("context_lost", T0 + 6_400, {}),
  ev("custom", T0 + 6_500, { name: "add_to_cart", props: { sku: "box-1" } }),
  ev("custom", T0 + 6_600, { name: "red" }),
  ev("session_end", T0 + 9_500, { durationMs: 9_500, reason: "unload" }),
  ev("session_end", T0 + 19_000, { sessionId: "s2", sceneId: "arena", durationMs: 9_000 }),
];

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
  capturedAt: T0,
  sdkVersion: "0.1.0",
};

const CAMERA = { position: [0, 0, 0], direction: [0, 0, 1] };
const END = { durationMs: 1, reason: "manual" };

/** Store one event as the previous version does, which knows no `event_order`. */
const storeAsBefore = (client: { query(sql: string, values: unknown[]): Promise<unknown> }) =>
  client.query(
    `INSERT INTO events (project_id, session_id, event_type, ts, payload)
     VALUES ($1, 's1', 'frame_perf', '2024-06-16T10:00:00', $2)`,
    [PID, JSON.stringify(ev("frame_perf", T0, { fps: 60 }))],
  );

describe.skipIf(!available)("postgres store", () => {
  let pg: PostgresClient;
  let duck: DuckdbClient;

  beforeAll(async () => {
    pg = createPostgresClient(SETTINGS);
    await dropTestSchema(pg, SETTINGS.schema);
    await migratePostgres(pg, SETTINGS);
    duck = await createDuckdbClient(":memory:");
    await migrateDuckdb(duck);
  });

  beforeEach(async () => {
    await pg.command(
      "TRUNCATE TABLE events, node_samples, projects, api_keys, scene_representations",
    );
  });

  afterAll(async () => {
    if (pg) {
      await dropTestSchema(pg, SETTINGS.schema);
      await pg.close();
    }
    if (duck) await duck.close();
  });

  it("re-runs migrations idempotently, also from concurrent boots", async () => {
    await Promise.all([migratePostgres(pg, SETTINGS), migratePostgres(pg, SETTINGS)]);
    await migratePostgres(pg, SETTINGS);
    const tables = await pg.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = $1 ORDER BY table_name`,
      [SETTINGS.schema],
    );
    expect(tables.map((t) => t.table_name)).toEqual([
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

  it("tells a second starting instance that it waits for the first", async () => {
    const log: string[] = [];
    let second: Promise<void> | undefined;
    const first: PostgresClient = {
      ...pg,
      transaction: (fn) =>
        pg.transaction(async (tx) => {
          const result = await fn(tx);
          // Start the second one while the first still holds the lock, until it says so.
          second ??= migratePostgres(pg, SETTINGS, { onProgress: (line) => void log.push(line) });
          await vi.waitFor(() => expect(log).not.toEqual([]), { timeout: 5000 });
          return result;
        }),
    };
    await migratePostgres(first, SETTINGS);
    await second;
    expect(log[0]).toContain("Waiting for another instance");
  });

  it("lets a running collector work while the index on node samples is built (#407)", async () => {
    const { key } = await createApiKey(pg, (await createProject(pg, "Demo")).id);
    await pg.command("DROP INDEX node_samples_session_ts_idx");

    // What another collector does, giving up when a table is locked.
    const other = <T>(work: (client: PostgresClient) => Promise<T>) =>
      pg.transaction(async (tx) => {
        await tx.command("SET LOCAL lock_timeout = '2s'");
        return work({ ...pg, ...tx, transaction: (fn) => fn(tx) });
      });
    let checked = false;
    // The locks of the build are held until its transaction ends, so this is the state during it.
    const migrating: PostgresClient = {
      ...pg,
      transaction: (fn) =>
        pg.transaction(async (tx) => {
          // As if it were set on the role. The build must not be cancelled by it.
          await tx.command("SET LOCAL statement_timeout = '100ms'");
          return fn({
            ...tx,
            command: async (sql) => {
              await tx.command(sql);
              if (!/CREATE INDEX[^;]*node_samples_session_ts_idx/.test(sql)) return;
              await tx.command("SELECT pg_sleep(0.3)");
              expect(await other((client) => resolveApiKey(client, key))).not.toBeNull();
              await other((client) => insertEvents(client, [ev("frame_perf", T0, { fps: 60 })]));
              await other((client) => client.query("SELECT * FROM perf_daily"));
              checked = true;
            },
          });
        }),
    };
    await migratePostgres(migrating, SETTINGS);
    expect(checked).toBe(true);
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
      await insertEvents(pg, batch);
      await setTimeout(5);
    }
    // What the previous version leaves behind.
    await pg.command("ALTER TABLE events DROP COLUMN event_order");
    await pg.command("ALTER TABLE node_samples DROP COLUMN event_order");
    const { event_order: before } = (
      await pg.query<{ event_order?: number }>("SELECT * FROM events LIMIT 1")
    )[0]!;
    expect(before).toBeUndefined();

    await migratePostgres(pg, SETTINGS);
    const read = async () =>
      (await getSessionEvents(pg, PID, "s1")).map((e) => (e as { sceneId?: string }).sceneId);
    const stored = await read();
    // The ends of the session and the order of its batches are certain, the rest is not.
    expect(stored[0]).toBe("n0");
    expect([...stored.slice(1, 3)].sort()).toEqual(["n1", "n2"]);
    expect([...stored.slice(3, 5)].sort()).toEqual(["n3", "n4"]);
    expect(stored[5]).toBe("n5");
    expect(await read()).toEqual(stored);

    await insertEvents(pg, [custom(6), at("pointer_click", T0, 7, { screen: [0, 0] }), custom(8)]);
    expect(await read()).toEqual([...stored, "n6", "n7", "n8"]);
    expect(
      (await pg.query<{ n: number }>("SELECT count(*) AS n FROM events WHERE event_order > 0"))[0]!
        .n,
    ).toBe(3);
  });

  it("lets a running collector store events while a new column waits for a table", async () => {
    // As an upgraded collector finds it, with a long transaction on the table.
    await pg.command("ALTER TABLE events DROP COLUMN event_order");
    await pg.command("ALTER TABLE node_samples DROP COLUMN event_order");
    const log: string[] = [];
    let migrating: Promise<void> | undefined;
    await pg.transaction(async (tx) => {
      await tx.query("SELECT count(*) AS n FROM events");
      migrating = migratePostgres(pg, SETTINGS, { onProgress: (line) => void log.push(line) });
      await vi.waitFor(() => expect(log).not.toEqual([]), { timeout: 5000 });
      // At most one attempt at a time is in the way.
      for (let i = 0; i < 3; i += 1) {
        const started = Date.now();
        await storeAsBefore(pg);
        expect(Date.now() - started).toBeLessThan(3000);
        await setTimeout(1000);
      }
    });
    await migrating;
    expect(log).toEqual([expect.stringContaining("Waiting for the table events")]);
    await insertEvents(pg, [ev("frame_perf", T0, { fps: 61 })]);
    expect(await getSessionEvents(pg, PID, "s1")).toHaveLength(4);
  }, 30_000);

  const indexes = async () =>
    (
      await pg.query<{ name: string }>(
        "SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1",
        [SETTINGS.schema],
      )
    ).map((row) => row.name);

  // Postgres stores the name of the schema in lower case, whatever the setting says.
  it.each(["lower-case", "mixed-case"])(
    "starts while everything is being read, when the schema is up to date (%s name)",
    async (name) => {
      const mixed = name === "mixed-case";
      const settings = mixed
        ? { ...SETTINGS, schema: testSchemaName("caps").replace("caps", "Caps") }
        : SETTINGS;
      const client = mixed ? createPostgresClient(settings) : pg;
      try {
        await migratePostgres(client, settings);
        await client.transaction(async (tx) => {
          // What `pg_dump` holds until it is done, and what a slow dashboard query does.
          const relations = await tx.query<{ name: string }>(
            `SELECT relname AS name FROM pg_class
             WHERE relnamespace = to_regnamespace($1) AND relkind IN ('r', 'v')`,
            [settings.schema],
          );
          const names = relations.map((r) => r.name);
          expect(names).toEqual(
            expect.arrayContaining(["events", "node_samples", "events_daily", "perf_daily"]),
          );
          for (const relation of names) await tx.query(`SELECT * FROM ${relation} LIMIT 1`);
          const log: string[] = [];
          const started = Date.now();
          await Promise.all([
            migratePostgres(client, settings, {
              lockTimeoutMs: 5000,
              onProgress: (line) => void log.push(line),
            }),
            storeAsBefore(client),
          ]);
          expect(Date.now() - started).toBeLessThan(2000);
          expect(log).toEqual([]);
        });
      } finally {
        if (mixed) {
          await dropTestSchema(client, settings.schema);
          await client.close();
        }
      }
    },
  );

  it("lets collectors store events while two starts wait for a table", async () => {
    // The missing index locks `events` before the transaction gets to `api_keys`.
    await pg.command("DROP INDEX events_project_session_ts_idx");
    await pg.command("ALTER TABLE api_keys DROP COLUMN label");
    const other = createPostgresClient(SETTINGS);
    const logs: string[][] = [[], []];
    let starting: Promise<unknown> | undefined;
    try {
      await pg.transaction(async (tx) => {
        await tx.query("SELECT * FROM api_keys");
        starting = Promise.all(
          [pg, other].map((client, i) =>
            migratePostgres(client, SETTINGS, { onProgress: (line) => void logs[i]!.push(line) }),
          ),
        );
        await vi.waitFor(
          () => expect(logs.flat().join()).toContain("Waiting for a table that is in use"),
          { timeout: 5000 },
        );
        for (let i = 0; i < 4; i += 1) {
          const started = Date.now();
          await storeAsBefore(pg);
          expect(Date.now() - started).toBeLessThan(3000);
          await setTimeout(700);
        }
        // Nothing of an attempt that was given up is left behind.
        expect(await indexes()).not.toContain("events_project_session_ts_idx");
      });
      await starting;
    } finally {
      await other.close();
    }
    expect(await indexes()).toContain("events_project_session_ts_idx");
  }, 40_000);

  it("stops with a clear error when the table of another migration stays in use", async () => {
    await pg.command("ALTER TABLE api_keys DROP COLUMN label");
    await pg.transaction(async (tx) => {
      await tx.query("SELECT * FROM api_keys");
      await expect(migratePostgres(pg, SETTINGS, { lockTimeoutMs: 300 })).rejects.toThrow(
        /Could not migrate the database, because a table stayed in use/,
      );
    });
    await migratePostgres(pg, SETTINGS);
  });

  it("stops with a clear error when a table stays in use", async () => {
    await pg.command("ALTER TABLE events DROP COLUMN event_order");
    await pg.transaction(async (tx) => {
      await tx.query("SELECT count(*) AS n FROM events");
      await expect(migratePostgres(pg, SETTINGS, { lockTimeoutMs: 300 })).rejects.toThrow(
        /Could not add the column event_order to events/,
      );
    });
    await migratePostgres(pg, SETTINGS);
  });

  it("issues and resolves API keys (hashed, never plaintext)", async () => {
    const project = await createProject(pg, "Demo");
    expect(project.orgId).toBeNull();
    expect(project.createdAt).toBeInstanceOf(Date);
    expect(await getProject(pg, project.id)).toEqual(project);
    expect(await getProject(pg, "nope")).toBeNull();

    const { key, record } = await createApiKey(pg, project.id);
    expect(key.startsWith("utk_")).toBe(true);
    expect(record).toMatchObject({
      projectId: project.id,
      capabilities: ["query"],
      label: null,
      rateLimit: null,
      revokedAt: null,
    });
    expect(record.keyPrefix).toBe(key.slice(0, record.keyPrefix.length));

    const stored = await pg.query<{ key_hash: string }>("SELECT key_hash FROM api_keys");
    expect(stored[0]?.key_hash).not.toBe(key);

    expect(await resolveApiKey(pg, key)).toEqual({
      projectId: project.id,
      keyId: record.id,
      capabilities: ["query"],
      label: null,
      rateLimit: null,
    });
    expect(await resolveApiKey(pg, "utk_unknown")).toBeNull();

    const ingest = await createApiKey(pg, project.id, { capabilities: ["ingest"] });
    expect(await resolveApiKey(pg, ingest.key)).toMatchObject({ capabilities: ["ingest"] });
  });

  it("issues an agent key with a capability set, label and per-key rate limit (#309)", async () => {
    const project = await createProject(pg, "Demo");
    const { key, record } = await createApiKey(pg, project.id, {
      // Deliberately out of canonical order — normalized on the way in.
      capabilities: ["annotate", "query:raw", "query"],
      label: "weekly-report-agent",
      rateLimit: { max: 60, windowMs: 60_000 },
    });
    expect(record.capabilities).toEqual(["query", "annotate", "query:raw"]);
    expect(await resolveApiKey(pg, key)).toEqual({
      projectId: project.id,
      keyId: record.id,
      capabilities: ["query", "annotate", "query:raw"],
      label: "weekly-report-agent",
      // `bigint` arrives as a string from node-postgres; it must come back numeric.
      rateLimit: { max: 60, windowMs: 60_000 },
    });
  });

  it("lists keys without the key or its hash, and revokes one by id (#329)", async () => {
    const before = Date.now();
    const project = await createProject(pg, "Demo");
    const other = await createProject(pg, "Other");
    const agent = await createApiKey(pg, project.id, {
      capabilities: ["query", "annotate"],
      label: "weekly-report-agent",
      rateLimit: { max: 60, windowMs: 60_000 },
    });
    const elsewhere = await createApiKey(pg, other.id);

    const listed = await listApiKeys(pg, project.id);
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
    const ids = (await listApiKeys(pg)).map((key) => key.id);
    expect(ids).toContain(agent.record.id);
    expect(ids).toContain(elsewhere.record.id);

    const revoked = await revokeApiKey(pg, agent.record.id);
    expect(revoked).toEqual({ ...agent.record, revokedAt: expect.any(Date) });
    expect(Math.abs(revoked!.revokedAt!.getTime() - before)).toBeLessThan(60_000);
    expect(await resolveApiKey(pg, agent.key)).toBeNull();
    expect(await resolveApiKey(pg, elsewhere.key)).toMatchObject({ projectId: other.id });

    // A second revocation keeps the first time, and the key stays listed.
    expect(await revokeApiKey(pg, agent.record.id)).toEqual(revoked);
    expect(await listApiKeys(pg, project.id)).toEqual([revoked]);
    expect(await revokeApiKey(pg, "nope")).toBeNull();
  });

  it("grandfathers a legacy key that predates the capability set (#309)", async () => {
    const project = await createProject(pg, "Demo");
    // A row exactly as the pre-#309 code wrote it: singular `capability` only.
    await pg.query(
      `INSERT INTO api_keys (id, project_id, key_hash, key_prefix, capability)
       VALUES ('legacy-1', $1, $2, 'utk_legacy__', 'query')`,
      [project.id, hashApiKey("utk_legacy_plaintext")],
    );
    expect(await resolveApiKey(pg, "utk_legacy_plaintext")).toEqual({
      projectId: project.id,
      keyId: "legacy-1",
      capabilities: ["query"],
      label: null,
      rateLimit: null,
    });

    // The backfill is idempotent and never clobbers an explicit set.
    await migratePostgres(pg, SETTINGS);
    const rows = await pg.query<{ capabilities: string }>(
      `SELECT capabilities FROM api_keys WHERE id = 'legacy-1'`,
    );
    expect(rows[0]?.capabilities).toBe("query");
  });

  it("records, reads and expires agent audit rows (#309)", async () => {
    const project = await createProject(pg, "Demo");
    const { record } = await createApiKey(pg, project.id);
    const base = Date.UTC(2026, 0, 1, 12, 0, 0);
    for (let i = 0; i < 3; i += 1) {
      await recordAudit(pg, {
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

    const all = await listAudit(pg, project.id);
    expect(all.map((row) => row.params)).toEqual(['{"limit":2}', '{"limit":1}', '{"limit":0}']);
    expect(all[0]).toMatchObject({ keyId: record.id, surface: "http", rowCount: 2, status: 200 });
    expect(all[0]?.at.getTime()).toBe(base + 120_000);
    expect(await listAudit(pg, project.id, { limit: 1 })).toHaveLength(1);
    expect(
      (await listAudit(pg, project.id, { since: base + 60_000, until: base + 120_000 })).map(
        (row) => row.params,
      ),
    ).toEqual(['{"limit":1}']);

    await pruneAudit(pg, base + 120_000);
    expect(await listAudit(pg, project.id)).toHaveLength(1);
    // Idempotent: a second sweep over the same cutoff changes nothing.
    await pruneAudit(pg, base + 120_000);
    expect(await listAudit(pg, project.id)).toHaveLength(1);
  });

  it("prunes wide events and node samples before the cutoff, idempotently", async () => {
    const project = await createProject(pg, "Demo");
    const cutoff = T0 + 60_000;
    const node = { nodeId: "door", position: [1, 2, 3], rotation: [0, 0, 0, 1] };
    await insertEvents(pg, [
      ev("frame_perf", cutoff - 86_400_000, { fps: 30 }),
      ev("frame_perf", cutoff - 1, { fps: 31 }),
      ev("frame_perf", cutoff, { fps: 32 }),
      ev("node_transform", cutoff - 1, node),
      ev("node_transform", cutoff + 1, node),
    ]);

    await pruneEvents(pg, cutoff);
    await pruneEvents(pg, cutoff);

    const left = await getSessionEvents(pg, PID, "s1");
    expect(left.map((e) => [e.type, e.ts])).toEqual([
      ["frame_perf", cutoff],
      ["node_transform", cutoff + 1],
    ]);
    // Metadata is not swept.
    expect(await getProject(pg, project.id)).not.toBeNull();
  });

  it("ingests events and lists sessions", async () => {
    await insertEvents(pg, PARITY_EVENTS);
    const sessions = await runPostgresQuery<{ session_id: string; events: number }>(
      pg,
      buildListSessions(PID, PARITY_RANGE, postgresDialect),
    );
    expect(sessions.map((s) => s.session_id).sort()).toEqual(["s1", "s2"]);
    expect(typeof sessions[0]?.events).toBe("number");
  });

  it(
    "pages a session without losing or repeating events that share a timestamp (#407)",
    { timeout: 30_000 },
    async () => {
      const base = T0 + 123;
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
      await insertEvents(pg, [
        ...wide,
        ...nodes,
        ev("frame_perf", base, { sessionId: "s2", fps: 99 }),
      ]);

      const summary = (events: readonly AnyEvent[]) => events.map((e) => [e.ts, e.type]);
      const whole = await getSessionEvents(pg, PID, "s1");
      expect(whole).toHaveLength(50);
      expect(whole.map((e) => e.ts)).toEqual(whole.map((e) => e.ts).sort((a, b) => a - b));
      // The rows end on 7 timestamps. Each page takes two queries, after one for its bounds.
      for (const [pageRows, pages] of [
        [1, 8],
        [3, 7],
        [10, 6],
        [50, 2],
      ] as const) {
        const query = vi.spyOn(pg, "query");
        const paged: AnyEvent[] = [];
        for await (const event of streamSessionEvents(pg, PID, "s1", pageRows)) paged.push(event);
        expect(query).toHaveBeenCalledTimes(1 + 2 * pages);
        query.mockRestore();
        expect(summary(paged)).toEqual(summary(whole));
        expect(new Set(paged.map((e) => JSON.stringify(e))).size).toBe(50);
      }
    },
  );

  it("returns a replay-complete session timeline (read + stream) with exact payloads", async () => {
    await insertEvents(pg, PARITY_EVENTS);
    const timeline = await getSessionEvents(pg, PID, "s1");
    const expected = PARITY_EVENTS.filter((e) => e.sessionId === "s1").sort((a, b) => a.ts - b.ts);
    // jsonb round-trips every validated event byte-for-byte in value terms.
    expect(timeline).toEqual(expected);

    const streamed: AnyEvent[] = [];
    for await (const event of streamSessionEvents(pg, PID, "s1")) streamed.push(event);
    expect(streamed).toEqual(timeline);

    const meta = await getSessionMeta(pg, PID, "s1");
    expect(meta).toMatchObject({
      sessionId: "s1",
      startedAt: "2024-06-16 10:00:00",
      scene: { cameraType: "arc-rotate" },
      user: { id: "anon-1" },
      device: { engine: "webgpu" },
    });
    expect(await getSessionMeta(pg, PID, "missing")).toBeNull();
  });

  it("splits node_transform into node_samples and merges it back into the timeline (ADR 0027)", async () => {
    await insertEvents(pg, [
      ...PARITY_EVENTS,
      ev("node_transform", T0 + 1_500, {
        nodeId: "npc-guard",
        position: [1, 0, 3],
        rotation: [0, 0, 0, 1],
      }),
      ev("node_transform", T0 + 3_500, {
        nodeId: "npc-guard",
        boneId: "mixamorig:RightHand",
        position: [0, 0.2, 0],
        rotation: [0, 0.7071, 0, 0.7071],
        scale: [1, 1, 1],
      }),
      ev("node_transform", T0 + 1_600, {
        nodeId: "rig",
        childPath: "Body/Hand",
        position: [4, 0, 0],
        rotation: [0, 0, 0, 1],
      }),
    ]);

    const counts = await runPostgresQuery<{ event_type: string }>(
      pg,
      buildEventTypeCounts(PID, PARITY_RANGE, postgresDialect),
    );
    expect(counts.some((c) => c.event_type === "node_transform")).toBe(false);

    const timeline = await getSessionEvents(pg, PID, "s1");
    expect(timeline.map((e) => e.type)).toEqual([
      "session_start",
      "camera_sample",
      "node_transform",
      "node_transform",
      "pointer_click",
      "camera_sample",
      "node_transform",
      "pointer_click",
      "frame_perf",
      "frame_perf",
      "mesh_visibility",
      "mesh_visibility",
      "xr_boundary_proximity",
      // The two `custom` events the shared parity fixtures carry for the
      // custom-event vocabulary (ADR 0051 §5) — both on s1, after the boundary
      // sample, so they close the timeline.
      "custom",
      "custom",
    ]);
    const nodes = timeline.filter(
      (e): e is Extract<AnyEvent, { type: "node_transform" }> => e.type === "node_transform",
    );
    expect(nodes[0]).toMatchObject({ nodeId: "npc-guard", position: [1, 0, 3] });
    expect((nodes[0] as Record<string, unknown>).childPath).toBeUndefined();
    expect(nodes[1]).toMatchObject({ nodeId: "rig", childPath: "Body/Hand", position: [4, 0, 0] });
    expect(nodes[2]).toMatchObject({
      nodeId: "npc-guard",
      boneId: "mixamorig:RightHand",
      scale: [1, 1, 1],
    });

    const streamed: string[] = [];
    for await (const event of streamSessionEvents(pg, PID, "s1")) streamed.push(event.type);
    expect(streamed).toEqual(timeline.map((e) => e.type));
  });

  it("stores and reads back a scene proxy, keeping the label on relabel-less upserts", async () => {
    const saved = await upsertSceneProxy(pg, PID, SCENE_PROXY, "Lobby");
    expect(saved).toMatchObject({ sceneId: "lobby", kind: "proxy", label: "Lobby", upAxis: "y" });
    expect(saved.bounds).toEqual([-1, -1, -1, 1, 1, 1]);
    expect(saved.capturedAt?.getTime()).toBe(T0);

    const again = await upsertSceneProxy(pg, PID, { ...SCENE_PROXY, contentHash: "hash-2" });
    expect(again).toMatchObject({ label: "Lobby", contentHash: "hash-2" });

    const fetched = await getSceneRepresentation(pg, PID, "lobby");
    expect(fetched?.proxy?.meshes[0]?.name).toBe("box");
    expect(await getSceneRepresentation(pg, PID, "nope")).toBeNull();

    const list = await listSceneRepresentations(pg, PID);
    expect(list).toEqual([
      expect.objectContaining({ sceneId: "lobby", label: "Lobby", contentHash: "hash-2" }),
    ]);
  });

  it("round-trips a scene's regions, replacing the set on every write", async () => {
    const entrance = {
      id: "entrance",
      label: "Entrance",
      bounds: [-5, 0, -5, 5, 3, 0] as [number, number, number, number, number, number],
      description: "Where visitors arrive.",
    };
    const counter = {
      id: "counter",
      label: "Checkout counter",
      bounds: [-1, 0, 1, 1, 2, 3] as [number, number, number, number, number, number],
    };

    const saved = await putSceneRegions(pg, PID, "lobby", [entrance, counter]);
    expect(saved.map((r) => r.regionId)).toEqual(["counter", "entrance"]);
    expect(saved.find((r) => r.regionId === "entrance")).toMatchObject({
      projectId: PID,
      sceneId: "lobby",
      label: "Entrance",
      description: "Where visitors arrive.",
    });
    expect(saved.find((r) => r.regionId === "entrance")?.bounds).toEqual([-5, 0, -5, 5, 3, 0]);
    expect(saved.find((r) => r.regionId === "counter")?.description).toBeNull();
    expect(await getSceneRegions(pg, PID, "lobby")).toEqual(saved);

    // Replace-the-set: a region left out is gone; other scenes are untouched.
    await putSceneRegions(pg, PID, "atrium", [counter]);
    const replaced = await putSceneRegions(pg, PID, "lobby", [{ ...counter, label: "Till" }]);
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({ regionId: "counter", label: "Till" });
    expect(await getSceneRegions(pg, PID, "atrium")).toHaveLength(1);

    expect(await listSceneRegions(pg, PID)).toEqual([
      { sceneId: "atrium", regionId: "counter", label: "Checkout counter" },
      { sceneId: "lobby", regionId: "counter", label: "Till" },
    ]);

    // An empty set clears the scene; an unregistered scene reads as empty.
    expect(await putSceneRegions(pg, PID, "lobby", [])).toEqual([]);
    expect(await getSceneRegions(pg, PID, "never-registered")).toEqual([]);
    await putSceneRegions(pg, PID, "atrium", []);
  });

  it("round-trips the project-metadata tables (#310)", async () => {
    const author = { authorKind: "user", authorKeyId: "key_1" } as const;
    const agentAuthor = { authorKind: "agent", authorKeyId: "key_2" } as const;

    // Annotations: a targeted, time-bounded note and a standing one.
    const since = 1_700_000_000_000;
    const until = 1_700_003_600_000;
    const note = await createAnnotation(pg, PID, {
      ...agentAuthor,
      annotation: { targetKind: "mesh", targetId: "counter", since, until, text: "dead clicks" },
    });
    expect(note).toMatchObject({
      projectId: PID,
      targetKind: "mesh",
      targetId: "counter",
      authorKind: "agent",
      authorKeyId: "key_2",
    });
    expect(note.since?.getTime()).toBe(since);
    expect(note.until?.getTime()).toBe(until);

    const standing = await createAnnotation(pg, PID, {
      ...author,
      annotation: { targetKind: "project", text: "v2.1 shipped" },
    });
    expect(standing.since).toBeNull();
    expect(standing.targetId).toBeNull();

    // The range filter is an overlap test, and a standing note always matches.
    const overlapping = await listAnnotations(pg, PID, { since: since + 60_000, until: until });
    expect(overlapping.map((a) => a.text).sort()).toEqual(["dead clicks", "v2.1 shipped"]);
    expect((await listAnnotations(pg, PID, { targetKind: "mesh" })).map((a) => a.id)).toEqual([
      note.id,
    ]);

    // Another project cannot see or delete this project's rows.
    expect(await listAnnotations(pg, OTHER_PID)).toEqual([]);
    expect(await deleteAnnotation(pg, OTHER_PID, note.id)).toBe(false);
    expect(await deleteAnnotation(pg, PID, note.id)).toBe(true);
    expect(await deleteAnnotation(pg, PID, note.id)).toBe(false);
    expect(await listAnnotations(pg, PID)).toHaveLength(1);
    expect(await deleteAnnotation(pg, PID, standing.id)).toBe(true);

    // Glossary: the term is the identity, so a second write replaces the meaning.
    await putGlossaryEntry(pg, PID, { entry: { term: "TTFR", meaning: "time to first render" } });
    const redefined = await putGlossaryEntry(pg, PID, {
      entry: { term: "TTFR", meaning: "time to first rendered frame" },
    });
    expect(redefined.meaning).toBe("time to first rendered frame");
    expect(await listGlossary(pg, PID)).toHaveLength(1);
    expect(await listGlossary(pg, OTHER_PID)).toEqual([]);
    expect(await deleteGlossaryEntry(pg, PID, "TTFR")).toBe(true);
    expect(await deleteGlossaryEntry(pg, PID, "TTFR")).toBe(false);

    // Saved analyses: the opaque query document survives the round trip.
    const analysis = await createSavedAnalysis(pg, PID, {
      ...agentAuthor,
      analysis: {
        title: "Lobby FPS",
        query: { metric: "perf_summary", scene: "lobby", nested: { range: "7d" } },
        conclusion: "p50 fell to 41.",
      },
    });
    expect(analysis.query).toEqual({
      metric: "perf_summary",
      scene: "lobby",
      nested: { range: "7d" },
    });
    expect((await listSavedAnalyses(pg, PID))[0]).toEqual(analysis);

    const openEnded = await createSavedAnalysis(pg, PID, {
      ...author,
      analysis: { title: "watch this", query: {} },
    });
    expect(openEnded.conclusion).toBeNull();

    expect(await deleteSavedAnalysis(pg, OTHER_PID, analysis.id)).toBe(false);
    expect(await deleteSavedAnalysis(pg, PID, analysis.id)).toBe(true);
    expect(await deleteSavedAnalysis(pg, PID, openEnded.id)).toBe(true);
    expect(await listSavedAnalyses(pg, PID)).toEqual([]);
  });

  it("round-trips the panel-spec table, oldest first and updatable in place (#315)", async () => {
    const author = { authorKind: "user", authorKeyId: "key_1" } as const;
    const agentAuthor = { authorKind: "agent", authorKeyId: "key_2" } as const;
    const spec = (title: string, span: 1 | 2 = 1) =>
      ({
        v: 1,
        title,
        chart: "bar",
        span,
        query: { v: 1, metric: "top_meshes", range: "inherit", limit: 10 },
      }) as PanelSpecV1;

    const first = await createPanelSpec(pg, PID, { ...agentAuthor, spec: spec("First") });
    expect(first).toMatchObject({ projectId: PID, authorKind: "agent", authorKeyId: "key_2" });
    expect(first.spec.query.range).toBe("inherit");
    const second = await createPanelSpec(pg, PID, { ...author, spec: spec("Second") });

    // Oldest first: a pinned panel keeps its place when another is added.
    expect((await listPanelSpecs(pg, PID)).map((row) => row.spec.title)).toEqual([
      "First",
      "Second",
    ]);
    expect(await listPanelSpecs(pg, OTHER_PID)).toEqual([]);

    // An edit keeps the id, the place and the original author.
    const updated = await updatePanelSpec(pg, PID, first.id, { spec: spec("First, wider", 2) });
    expect(updated).toMatchObject({ id: first.id, authorKind: "agent", authorKeyId: "key_2" });
    expect(updated?.spec.span).toBe(2);
    expect(updated?.createdAt.getTime()).toBe(first.createdAt.getTime());
    expect((await listPanelSpecs(pg, PID)).map((row) => row.spec.title)).toEqual([
      "First, wider",
      "Second",
    ]);

    // Another project's row is invisible, unreadable and unremovable.
    expect(await updatePanelSpec(pg, OTHER_PID, first.id, { spec: spec("Hijacked") })).toBeNull();
    expect(await deletePanelSpec(pg, OTHER_PID, first.id)).toBe(false);

    expect(await deletePanelSpec(pg, PID, first.id)).toBe(true);
    expect(await deletePanelSpec(pg, PID, first.id)).toBe(false);
    expect(await deletePanelSpec(pg, PID, second.id)).toBe(true);
    expect(await listPanelSpecs(pg, PID)).toEqual([]);
  });

  describe("every aggregation matches DuckDB on the extended fixtures", () => {
    type Builder = (projectId: string, opts: never, d: Dialect) => QuerySpec;
    const builders = Object.entries(aggregations)
      .filter(([name, value]) => /^build[A-Z]/.test(name) && typeof value === "function")
      .map(([name, value]) => [name, value as Builder] as const);

    const BASE_OPTS = {
      ...PARITY_RANGE,
      limit: 50,
      cellSize: 1,
      bins: 8,
      bucketSize: 1,
      bucket: 5,
      bucketMs: 60_000,
      interval: 60,
      windowMs: 5_000,
      fpsThreshold: 30,
      stallMs: 10,
      rapidTurn: 0.5,
      moveThreshold: 0.05,
      minRepeats: 1,
      center: [0, 0, 0],
      bands: [1_000, 3_000, 5_000],
      steps: [{ type: "session_start" }, { type: "pointer_click", mesh: "box" }],
      variant: { type: "custom", name: "red" },
      conversion: { type: "custom", name: "add_to_cart" },
    };
    const VARIANTS: Record<string, Record<string, unknown>> = {
      base: BASE_OPTS,
      filtered: {
        ...BASE_OPTS,
        scene: "lobby",
        source: "mouse",
        session: "s1",
        cameraType: "arc-rotate",
        mesh: "box",
        type: "pointer_click",
        severity: "error",
        category: "shader-compile",
        errorKind: "error",
      },
      spatial: {
        ...BASE_OPTS,
        groupByOrigin: true,
        originVoxel: [0, 0, 0],
        region: [-10, -10, -10, 10, 10, 10],
      },
    };

    /** Wall-clock projections render differently per engine; ignore them. */
    const TEMPORAL = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/;

    beforeAll(async () => {
      await duckdbInsertEvents(duck, EXTENDED_EVENTS);
    });

    it("enumerates the full builder surface", () => {
      expect(builders.length).toBeGreaterThanOrEqual(69);
    });

    for (const [variant, baseOpts] of Object.entries(VARIANTS)) {
      for (const [name, build] of builders) {
        // The per-session trajectory is the one builder with a required session.
        // Two builders need an argument the shared bag cannot supply: the
        // per-session trajectory needs its session, and the insight bucket
        // series needs the metric it is a series *of* (and a time grain, not the
        // FPS bin width `bucket` means everywhere else).
        const opts =
          name === "buildSessionTrajectory"
            ? { session: "s1", ...baseOpts }
            : name === "buildMetricBuckets"
              ? { ...baseOpts, metric: "list_sessions", bucket: "day" }
              : baseOpts;
        it(`${name} (${variant})`, async () => {
          await insertEvents(pg, EXTENDED_EVENTS);
          const pgRows = await runPostgresQuery<Record<string, unknown>>(
            pg,
            build(PID, opts as never, postgresDialect),
          );
          const duckRows = await runDuckdbQuery<Record<string, unknown>>(
            duck,
            build(PID, opts as never, duckdbDialect),
          );
          const first = duckRows[0] ?? {};
          const ignoreColumns = Object.keys(first).filter(
            (k) =>
              ENGINE_FORMATTED_COLUMNS.has(k) ||
              (typeof first[k] === "string" && TEMPORAL.test(first[k] as string)),
          );
          const sortKeys = Object.keys(first).filter((k) => !ignoreColumns.includes(k));
          const errors = diffParity(pgRows, duckRows, { sortKeys, ignoreColumns });
          expect(errors, errors.join("\n")).toEqual([]);
        });
      }
    }
  });
});
