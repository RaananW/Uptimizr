import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DuckDBInstance } from "@duckdb/node-api";
import type * as DuckdbNodeApi from "@duckdb/node-api";
import type { PanelSpecV1, SceneProxy, Subscription } from "@uptimizr/schema";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import { migrateDuckdb } from "../duckdb/migrations.js";
import { createPanelSpec, updatePanelSpec } from "../duckdb/panelSpecs.js";
import {
  createAnnotation,
  createSavedAnalysis,
  putGlossaryEntry,
} from "../duckdb/projectMetadata.js";
import { createApiKey, createProject, revokeApiKey } from "../duckdb/projects.js";
import { putSceneRegions } from "../duckdb/sceneRegions.js";
import { upsertSceneProxy } from "../duckdb/sceneRegistry.js";
import { createSubscription, setSubscriptionEnabled } from "../duckdb/subscriptions.js";

// DuckDB takes its default zone from the host, and CI hosts run in UTC, where this
// can't fail. So every instance here starts in Tokyo. Not through its options: that would
// make DuckDB download ICU.
vi.mock("@duckdb/node-api", async (original) => {
  const api = await original<typeof DuckdbNodeApi>();
  return {
    ...api,
    DuckDBInstance: {
      create: async (path?: string, options?: Record<string, string>) => {
        const instance = await api.DuckDBInstance.create(path, options);
        const connection = await instance.connect();
        await connection.run("SET GLOBAL TimeZone = 'Asia/Tokyo'");
        connection.closeSync();
        return instance;
      },
    },
  };
});

const author = { authorKind: "user", authorKeyId: "key_1" } as const;
const PANEL = {
  v: 1,
  title: "Top meshes",
  chart: "bar",
  span: 1,
  query: { v: 1, metric: "top_meshes", range: "inherit", limit: 10 },
} as PanelSpecV1;
const PROXY: SceneProxy = {
  version: 1,
  sceneId: "lobby",
  kind: "aabb",
  bounds: [-1, -1, -1, 1, 1, 1],
  upAxis: "y",
  unitScale: 1,
  meshes: [{ name: "box", aabb: [-1, -1, -1, 1, 1, 1] }],
  meshCount: 1,
  contentHash: "hash-1",
  capturedAt: Date.UTC(2024, 5, 16, 23, 30),
  sdkVersion: "0.1.0",
};
const SUBSCRIPTION = {
  name: "FPS drop",
  metric: "perf_summary",
  filters: {},
  evaluate: { every: "5m", window: "1h" },
  predicate: { kind: "threshold", column: "p50_fps", op: "<", value: 30 },
  cooldown: "1h",
  delivery: [{ kind: "sse" }],
  enabled: true,
} as Subscription;

/** `now()` is stored in the session's time zone and read back as UTC. */
describe("duckdb store on a host that isn't in UTC", () => {
  let db: DuckdbClient;
  const minutesOff = (time: Date | number) => Math.abs(Number(time) - Date.now()) / 60_000;

  beforeEach(async () => {
    db = await createDuckdbClient(":memory:");
    await migrateDuckdb(db);
  });

  afterEach(() => db.close());

  it("stores the time as UTC, by column default and by now()", async () => {
    await db.run("CREATE TABLE probe (written TIMESTAMP DEFAULT now())");
    await db.run("INSERT INTO probe VALUES (DEFAULT), (now())");
    const rows = await db.all<{ ms: number }>("SELECT epoch_ms(written) AS ms FROM probe");
    expect(rows).toHaveLength(2);
    for (const { ms } of rows) expect(minutesOff(ms)).toBeLessThan(1);

    const zone = "SELECT current_setting('TimeZone') AS zone";
    expect(await db.all(zone)).toEqual([{ zone: "UTC" }]);
    expect(await db.read(zone)).toEqual([{ zone: "UTC" }]);
  });

  it("dates everything a project stores at the time it was written", async () => {
    const project = await createProject(db, "Demo");
    const id = project.id;
    const { record: key } = await createApiKey(db, id);
    const annotation = { targetKind: "mesh", targetId: "door", text: "odd mesh" } as const;
    const analysis = { title: "Lobby", query: { metric: "perf_summary" }, conclusion: "fine" };
    const note = await createAnnotation(db, id, { ...author, annotation });
    const saved = await createSavedAnalysis(db, id, { ...author, analysis });
    const term = await putGlossaryEntry(db, id, { entry: { term: "door", meaning: "the exit" } });
    const panel = await createPanelSpec(db, id, { ...author, spec: PANEL });
    const edited = await updatePanelSpec(db, id, panel.id, { spec: PANEL });
    const sub = await createSubscription(db, id, SUBSCRIPTION);
    const paused = await setSubscriptionEnabled(db, id, sub.id, false);
    const scene = await upsertSceneProxy(db, id, PROXY);
    const regions = await putSceneRegions(db, id, "lobby", [
      { id: "door", label: "Door", bounds: [0, 0, 0, 1, 1, 1] },
    ]);

    const times = {
      project: project.createdAt,
      key: key.createdAt,
      keyRevoked: (await revokeApiKey(db, key.id))!.revokedAt!,
      note: note.createdAt,
      noteUpdated: note.updatedAt,
      saved: saved.createdAt,
      term: term.updatedAt,
      panel: panel.createdAt,
      panelEdited: edited!.updatedAt,
      subscription: sub.createdAt,
      subscriptionPaused: paused!.updatedAt,
      scene: scene.updatedAt,
      region: regions[0]!.updatedAt,
    };
    for (const [what, time] of Object.entries(times)) {
      expect(minutesOff(time), what).toBeLessThan(1);
    }
    // A time that comes from the client is stored as given.
    expect(scene.capturedAt?.getTime()).toBe(PROXY.capturedAt);
  });

  // A downloaded copy would mean that the store can't open without a network.
  it("uses the time zone data that is built into DuckDB", async () => {
    const icu = "SELECT install_mode FROM duckdb_extensions() WHERE extension_name = 'icu'";
    expect(await db.all(icu)).toEqual([{ install_mode: "STATICALLY_LINKED" }]);
  });

  it("would be nine hours ahead without the setting", async () => {
    const instance = await DuckDBInstance.create(":memory:");
    const connection = await instance.connect();
    const reader = await connection.runAndReadAll("SELECT epoch_ms(now()::TIMESTAMP) AS ms");
    const [row] = reader.getRowObjects() as { ms: bigint }[];
    expect(Math.round((Number(row!.ms) - Date.now()) / 3_600_000)).toBe(9);
    connection.closeSync();
    instance.closeSync();
  });
});
