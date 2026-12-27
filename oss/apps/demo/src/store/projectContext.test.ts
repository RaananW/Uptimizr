import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDuckdbClient,
  duckdbInsertEvents,
  migrateDuckdb,
  PARITY_EVENTS,
  PARITY_T0,
  runDuckdbQuery,
  type DuckdbClient,
} from "@uptimizr/db";
import type { AnyEvent } from "@uptimizr/schema";
import { DEMO_PROJECT_ID } from "./constants.js";
import {
  buildProjectContext,
  forgetProjectContext,
  readProjectContext,
  type ContextStore,
} from "./projectContext.js";

/**
 * The demo's context document, over the shared parity fixtures on a real DuckDB (the
 * Node build of the engine the demo runs as Wasm), and checked against the
 * collector's own response schema so the two cannot drift apart.
 */

let db: DuckdbClient;
let store: ContextStore;
const now = Date.now();

const emptyLists = {
  listSceneRepresentations: async () => [],
  listSceneRegions: async () => [],
  listGlossary: async () => [],
  listAnnotations: async () => [],
};

async function openStore(events: readonly AnyEvent[]): Promise<[DuckdbClient, ContextStore]> {
  const client = await createDuckdbClient(":memory:");
  await migrateDuckdb(client);
  if (events.length > 0) await duckdbInsertEvents(client, events);
  return [client, { ...emptyLists, all: (spec) => runDuckdbQuery(client, spec) }];
}

beforeAll(async () => {
  // A minute old, and in the demo's project, as `handleCollect` stores them.
  const shift = now - 60_000 - PARITY_T0;
  [db, store] = await openStore(
    PARITY_EVENTS.map((e) => ({ ...e, projectId: DEMO_PROJECT_ID, ts: e.ts + shift }) as AnyEvent),
  );
});
afterAll(() => db.close());

const everyRoute = () => true;

/** The collector's Zod response schema, read from its source like the route parity test. */
async function collectorSchema(): Promise<{ parse(value: unknown): unknown }> {
  const path = new URL("../../../collector-server/src/routes/context.ts", import.meta.url).href;
  const routes = (await import(/* @vite-ignore */ path)) as {
    projectContextSchema: { parse(value: unknown): unknown };
  };
  return routes.projectContextSchema;
}

describe("the demo's project context document", () => {
  it("has exactly the shape the collector serves", async () => {
    const document = await buildProjectContext(
      {
        ...store,
        listGlossary: async () => [
          { projectId: DEMO_PROJECT_ID, term: "btn_01", meaning: "the buy button", updatedAt: "" },
        ],
        listAnnotations: async () => [
          {
            id: "a1",
            projectId: DEMO_PROJECT_ID,
            targetKind: "scene",
            targetId: "lobby",
            since: null,
            until: null,
            text: "Launch",
            authorKind: "agent",
            authorKeyId: null,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      },
      everyRoute,
      now,
    );
    // Zod throws on a missing field and drops an unknown one, so equality covers both.
    expect((await collectorSchema()).parse(document)).toEqual(document);
    expect(document.definitions.glossary).toEqual([{ term: "btn_01", meaning: "the buy button" }]);
    expect(document.annotations.recent).toEqual([
      {
        id: "a1",
        target: { kind: "scene", id: "lobby" },
        text: "Launch",
        at: Date.parse("2026-12-01T00:00:00.000Z"),
      },
    ]);
  });

  it("names the scenes, regions, meshes and custom events in the data", async () => {
    const document = await buildProjectContext(
      {
        ...store,
        listSceneRepresentations: async () => [
          {
            sceneId: "lobby",
            label: "Main Lobby",
            kind: "proxy",
            bounds: null,
            contentHash: null,
            capturedAt: null,
            updatedAt: "",
          },
        ],
        listSceneRegions: async () => [
          { sceneId: "lobby", regionId: "counter", label: "Checkout counter" },
        ],
      },
      everyRoute,
      now,
    );
    expect(document.scenes.find((scene) => scene.id === "lobby")).toMatchObject({
      label: "Main Lobby",
      proxy: true,
      regions: [{ id: "counter", label: "Checkout counter" }],
    });
    expect(document.scenes.find((scene) => scene.id === "arena")).toMatchObject({
      label: null,
      proxy: false,
      regions: [],
    });
    expect(document.vocabulary.customEvents[0]).toEqual({
      name: "add_to_cart",
      count28d: 3,
      sessions28d: 2,
      props: { sku: "string", qty: "number", gift: "boolean" },
    });
    expect(document.vocabulary.meshes.top.length).toBeGreaterThan(0);
    expect(document.dataQuality.sessions24h).toBeGreaterThan(0);
    expect(document.dataQuality.lastEventAt).toBeLessThanOrEqual(now);
    expect(document.dataQuality.lastEventAt).toBeGreaterThan(now - 120_000);
  });

  it("lists only the metrics the demo serves, and which of them have no data", async () => {
    const document = await buildProjectContext(
      store,
      (path) => path === "/api/v1/meshes/top" || path === "/api/v1/input-actions/top",
      now,
    );
    expect(document.metrics).toEqual({
      available: ["top_meshes", "top_input_actions"],
      disabledByCapture: ["top_input_actions"],
    });
  });

  it("reuses a recent document until it expires or the data is cleared", async () => {
    const first = await readProjectContext(store, everyRoute, now);
    expect(await readProjectContext(store, everyRoute, now + 29_000)).toBe(first);
    expect(await readProjectContext(store, everyRoute, now + 31_000)).not.toBe(first);

    const again = await readProjectContext(store, everyRoute, now + 32_000);
    forgetProjectContext(store);
    expect(await readProjectContext(store, everyRoute, now + 33_000)).not.toBe(again);
  });

  it("describes an empty store", async () => {
    const [empty, emptyStore] = await openStore([]);
    try {
      const document = await buildProjectContext(emptyStore, everyRoute, now);
      expect(document.dataQuality).toMatchObject({
        lastEventAt: null,
        sessions24h: 0,
        events24h: 0,
      });
      expect(document.scenes).toEqual([]);
    } finally {
      await empty.close();
    }
  });
});
