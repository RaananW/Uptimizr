import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createDuckdbClient,
  duckdbInsertEvents,
  migrateDuckdb,
  runDuckdbQuery,
  type CreateAnnotationInput,
  type DuckdbClient,
  type PutGlossaryEntryInput,
} from "@uptimizr/db";
import { allMetrics } from "@uptimizr/metrics";
import type { AnyEvent, SceneProxy, SceneRegion } from "@uptimizr/schema";
import { DEMO_SPECIAL_GET_ROUTES, handleRequest, READ_ROUTES } from "./collectorStore.js";
import { DEMO_PROJECT_ID } from "./constants.js";
import { forgetProjectContext, readProjectContext } from "./contextCache.js";
import type { WasmDb } from "./db.js";
import { buildProjectContext, type ContextStore } from "./projectContext.js";

/**
 * The demo's context document next to the collector's, over the same data. Both run
 * on a real DuckDB (the Node build of the engine the demo runs as Wasm), and the
 * collector's side is its own store and route, loaded from source like the route
 * parity test does.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = Date.now();

type ContextDocument = Awaited<ReturnType<typeof buildProjectContext>>;

/** The parts of the collector this test uses. The demo can't import its types. */
interface CollectorStore {
  insertEvents(events: readonly AnyEvent[]): Promise<unknown>;
  putSceneProxy(projectId: string, proxy: SceneProxy, label: string | null): Promise<unknown>;
  putSceneRegions(projectId: string, sceneId: string, regions: SceneRegion[]): Promise<unknown>;
  createAnnotation(projectId: string, input: CreateAnnotationInput): Promise<unknown>;
  putGlossaryEntry(projectId: string, input: PutGlossaryEntryInput): Promise<unknown>;
  listSceneRepresentations(projectId: string): ReturnType<WasmDb["listSceneRepresentations"]>;
  listSceneRegions(projectId: string): ReturnType<WasmDb["listSceneRegions"]>;
  listGlossary(projectId: string): Promise<{ term: string; meaning: string }[]>;
  listAnnotations(projectId: string): Promise<{ createdAt: Date }[]>;
  close(): Promise<void>;
}

const collectorSource = (file: string): Promise<Record<string, unknown>> =>
  import(/* @vite-ignore */ new URL(`../../../collector-server/src/${file}`, import.meta.url).href);

/** The collector's document, from its own route on an app reduced to what the route uses. */
async function collectorDocument(store: CollectorStore): Promise<ContextDocument> {
  const { contextRoutes } = await collectorSource("routes/context.ts");
  const { storeProjectMetadata } = await collectorSource("projectMetadata.ts");
  type Handler = (request: unknown, reply: unknown) => Promise<ContextDocument>;
  let handler: Handler | undefined;
  const app = {
    withTypeProvider: () => app,
    addHook: () => app,
    get: (_path: string, _options: unknown, route: Handler) => {
      handler = route;
    },
  };
  await (contextRoutes as (app: unknown, options: unknown) => Promise<void>)(app, {
    store,
    config: { enableRawSessionRetention: true },
    metadata: (storeProjectMetadata as (store: CollectorStore) => unknown)(store),
  });
  const request = {
    headers: { "x-api-key": "demo" },
    resolvedKey: { projectId: DEMO_PROJECT_ID, capabilities: ["query"] },
  };
  return handler!(request, {});
}

/**
 * More rows than every cap in the document, with a different count for each name it
 * ranks, so the order and the cut are determined by the data.
 */
function busyProject(): AnyEvent[] {
  const events: AnyEvent[] = [];
  const add = (type: string, age: number, extra: Record<string, unknown> = {}) =>
    events.push({
      type,
      projectId: DEMO_PROJECT_ID,
      sessionId: "s1",
      sceneId: "scene-44",
      sdkVersion: "0.1.0",
      ts: now - age,
      ...extra,
    } as AnyEvent);
  const click = (mesh: string, age: number) =>
    add("pointer_click", age, {
      screen: [0.5, 0.5],
      hitPoint: [0, 0, 0],
      hitMesh: mesh,
      button: 0,
      source: "mouse",
    });

  // Sessions: 1000 is the cap. One is a minute inside the 24-hour window, one a
  // minute outside it.
  for (let i = 0; i < 1010; i += 1) add("session_start", HOUR, { sessionId: `s${i}` });
  add("session_start", DAY - 60_000, { sessionId: "just-inside-a-day" });
  add("session_start", DAY + 60_000, { sessionId: "just-outside-a-day" });
  // Scenes, custom events and input actions: 40, 25 and 25.
  for (let i = 0; i < 45; i += 1) {
    for (let n = 0; n <= i; n += 1) add("scene_change", 2 * DAY, { sceneId: `scene-${i}` });
  }
  for (let i = 0; i < 30; i += 1) {
    for (let n = 0; n <= i; n += 1) {
      add("custom", 2 * DAY, { name: `event-${i}`, props: { step: n, label: "x", on: true } });
      add("input_action", 2 * DAY, { action: `action-${i}`, source: "keyboard" });
    }
  }
  // Meshes: 10 are named and 200 counted. The first 20 are ranked.
  for (let i = 0; i < 210; i += 1) {
    for (let n = 0; n <= Math.max(0, 20 - i); n += 1) click(`mesh-${i}`, 2 * DAY);
  }
  // Either side of the 28-day window.
  click("just-inside-28-days", 28 * DAY - 60_000);
  for (let n = 0; n < 50; n += 1) click("just-outside-28-days", 28 * DAY + 60_000);
  return events;
}

/** The demo's store: the queries on its own DuckDB, the metadata as the collector holds it. */
function demoStore(client: DuckdbClient, collector: CollectorStore): ContextStore {
  return {
    all: (spec) => runDuckdbQuery(client, spec),
    listSceneRepresentations: () => collector.listSceneRepresentations(DEMO_PROJECT_ID),
    listSceneRegions: () => collector.listSceneRegions(DEMO_PROJECT_ID),
    listGlossary: async () =>
      (await collector.listGlossary(DEMO_PROJECT_ID)) as Awaited<
        ReturnType<ContextStore["listGlossary"]>
      >,
    listAnnotations: async () =>
      (await collector.listAnnotations(DEMO_PROJECT_ID)).map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
      })) as Awaited<ReturnType<ContextStore["listAnnotations"]>>,
  };
}

const everyRoute = () => true;

describe("the demo's project context document", () => {
  let collector: CollectorStore;
  let client: DuckdbClient;
  let store: ContextStore;

  beforeAll(async () => {
    const { createDuckdbStore } = await collectorSource("duckdbStore.ts");
    collector = await (createDuckdbStore as (path: string) => Promise<CollectorStore>)(":memory:");
    client = await createDuckdbClient(":memory:");
    await migrateDuckdb(client);

    const events = busyProject();
    await collector.insertEvents(events);
    await duckdbInsertEvents(client, events);

    const box: SceneRegion["bounds"] = [0, 0, 0, 1, 1, 1];
    const proxy: SceneProxy = {
      version: 1,
      sdkVersion: "0.1.0",
      sceneId: "scene-44",
      kind: "aabb",
      bounds: box,
      upAxis: "y",
      unitScale: 1,
      meshes: [{ name: "mesh-0", aabb: box }],
      meshCount: 1,
      contentHash: "abc123",
      capturedAt: now,
    };
    await collector.putSceneProxy(DEMO_PROJECT_ID, proxy, "Main Lobby");
    const regions = Array.from({ length: 25 }, (_, i) => ({
      id: `region-${i}`,
      label: `Region ${i}`,
      bounds: box,
    }));
    await collector.putSceneRegions(DEMO_PROJECT_ID, "scene-44", regions);
    for (let i = 0; i < 12; i += 1) {
      await collector.createAnnotation(DEMO_PROJECT_ID, {
        annotation: { targetKind: "scene", targetId: "scene-44", text: `note ${i}` },
        authorKind: "agent",
        authorKeyId: null,
      });
    }
    for (let i = 0; i < 55; i += 1) {
      await collector.putGlossaryEntry(DEMO_PROJECT_ID, {
        entry: { term: `term-${i}`, meaning: `meaning ${i}` },
      });
    }
    store = demoStore(client, collector);
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await client.close();
    await collector.close();
  });

  it("is the collector's own document for the same data", async () => {
    // Both read the clock; hold it still so their windows match.
    vi.useFakeTimers({ toFake: ["Date"], now });
    try {
      const theirs = await collectorDocument(collector);
      const response = await handleRequest(store as WasmDb, {
        method: "GET",
        url: "/api/v1/context",
      });
      expect(response.status).toBe(200);

      const routes = new Set<string>([...Object.keys(READ_ROUTES), ...DEMO_SPECIAL_GET_ROUTES]);
      const served = new Set(
        allMetrics()
          .filter((metric) => metric.endpoint && routes.has(metric.endpoint.path))
          .map((metric) => metric.id as string),
      );
      expect(response.body).toEqual({
        ...theirs,
        project: { ...theirs.project, collectorVersion: "unknown" },
        // The two intended differences: the demo lists the metrics it has a route for,
        // and never says that a channel is off.
        metrics: {
          available: theirs.metrics.available.filter((id) => served.has(id)),
          disabledByCapture: [],
        },
      });

      // The fixture reaches every cap; a comparison below one would prove nothing.
      expect(theirs.dataQuality.sessions24h).toBe(1000);
      expect(theirs.scenes).toHaveLength(40);
      expect(theirs.scenes[0]).toMatchObject({ id: "scene-44", label: "Main Lobby", proxy: true });
      expect(theirs.scenes[0]!.regions).toHaveLength(20);
      expect(theirs.vocabulary.customEvents).toHaveLength(25);
      expect(theirs.vocabulary.inputActions).toHaveLength(25);
      expect(theirs.vocabulary.meshes.count).toBe(200);
      expect(theirs.vocabulary.meshes.top).toHaveLength(10);
      expect(theirs.definitions.glossary).toHaveLength(50);
      expect(theirs.annotations.recent).toHaveLength(10);
      expect(theirs.metrics.available.length).toBeGreaterThan(served.size);
      expect(served.size).toBeGreaterThan(50);
    } finally {
      vi.useRealTimers();
      forgetProjectContext();
    }
  });

  it("reuses a recent document until it expires or the data is cleared", async () => {
    const first = await readProjectContext(store, everyRoute, now);
    expect(await readProjectContext(store, everyRoute, now + 29_000)).toBe(first);
    expect(await readProjectContext(store, everyRoute, now + 31_000)).not.toBe(first);

    const again = await readProjectContext(store, everyRoute, now + 32_000);
    forgetProjectContext();
    expect(await readProjectContext(store, everyRoute, now + 33_000)).not.toBe(again);
    forgetProjectContext();
  });

  it("doesn't keep a document that was being built when the data was cleared", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let started = () => {};
    const building = new Promise<void>((resolve) => (started = resolve));
    const slow: ContextStore = {
      ...store,
      listGlossary: async () => {
        started();
        await held;
        return [];
      },
    };
    const reading = readProjectContext(slow, everyRoute, now);
    await building;
    forgetProjectContext();
    release();
    const stale = await reading;
    expect(await readProjectContext(slow, everyRoute, now)).not.toBe(stale);
    forgetProjectContext();
  });

  it("describes an empty store, without calling any channel off", async () => {
    const empty = await createDuckdbClient(":memory:");
    try {
      await migrateDuckdb(empty);
      const none = async () => [];
      const document = await buildProjectContext(
        {
          all: (spec) => runDuckdbQuery(empty, spec),
          listSceneRepresentations: none,
          listSceneRegions: none,
          listGlossary: none,
          listAnnotations: none,
        },
        everyRoute,
        now,
      );
      expect(document.dataQuality).toMatchObject({
        lastEventAt: null,
        sessions24h: 0,
        events24h: 0,
      });
      expect(document.scenes).toEqual([]);
      expect(document.metrics.available.length).toBeGreaterThan(50);
      expect(document.metrics.disabledByCapture).toEqual([]);
    } finally {
      await empty.close();
    }
  });
});
