/**
 * `format=summary` of a regrouped query, through the real endpoint and DuckDB.
 *
 * The summary has to name the groups that the rows of the same query show, for every
 * metric that can be regrouped and every one or two dimensions it can be regrouped by.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ApiKeyCapability } from "@uptimizr/db";
import {
  allMetrics,
  dimensionColumn,
  genericDimensions,
  type DimensionId,
} from "@uptimizr/metrics";
import type { AnyEvent } from "@uptimizr/schema";
import { buildApp } from "../app.js";
import { createDuckdbStore } from "../duckdbStore.js";
import { TEST_CONFIG } from "./support/registryRequests.js";

const PROJECT = "regrouped";
const T0 = Date.UTC(2026, 0, 1);
const RANGE = { since: T0, until: T0 + 60_000 };

/** Three sessions; the last one reports no camera type and no device. */
const SESSIONS = [
  { id: "a", scene: "lobby", source: "mouse", mesh: "door", kind: "select", os: "macOS" },
  { id: "b", scene: "arena", source: "touch", mesh: "lamp", kind: "hover", os: "iOS" },
  { id: "c", scene: "arena", source: "mouse", mesh: "door", kind: "hover", os: undefined },
];

const EVENTS = SESSIONS.flatMap(({ id, scene, source, mesh, kind, os }, session) => {
  const event = (type: string, index: number, fields: Record<string, unknown>) =>
    ({
      type,
      projectId: PROJECT,
      sessionId: id,
      sceneId: scene,
      ts: T0 + session * 10_000 + index,
      sdkVersion: "0.1.0",
      ...fields,
    }) as AnyEvent;
  return [
    event("session_start", 0, {
      scene: { cameraName: "cam", meshCount: 1, ...(os && { cameraType: `camera-${id}` }) },
      user: { id },
      device: os
        ? { engine: `engine-${id}`, renderer: `gpu-${id}`, isMobile: false, browser: `b-${id}`, os }
        : {},
    }),
    event("pointer_click", 1, {
      screen: [0.5, 0.5],
      hitPoint: [1, 1, 1],
      hitMesh: mesh,
      button: 0,
      source,
    }),
    // A click on nothing, so that a mesh can be missing too.
    event("pointer_click", 2, { screen: [0.1, 0.1], button: 0, source }),
    event("mesh_interaction", 3, { mesh, kind, point: [1, 1, 1], source }),
    event("input_action", 4, { action: `do-${kind}`, code: "KeyW", pressed: true, source }),
    event("camera_gesture", 5, { kind: `move-${kind}`, durationMs: 100, source }),
  ];
});

interface Summary {
  kind: string;
  top: { label: string; value: number }[];
  reading: string;
}

let app: FastifyInstance;

beforeAll(async () => {
  const store = await createDuckdbStore(":memory:");
  await store.insertEvents(EVENTS);
  app = await buildApp({
    config: TEST_CONFIG,
    store: {
      ...store,
      resolveApiKey: async () => ({
        projectId: PROJECT,
        keyId: "key",
        capabilities: ["query"] as ApiKeyCapability[],
        label: null,
        rateLimit: null,
      }),
    },
  });
});

afterAll(() => app?.close());

async function ask<T>(metric: string, dimensions: string[], format: string): Promise<T> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/query",
    headers: { "x-api-key": "key" },
    payload: { v: 1, metric, dimensions, range: RANGE, format },
  });
  expect(res.statusCode, `${metric} by ${dimensions.join(", ")}`).toBe(200);
  return res.json() as T;
}

describe("the summary of a regrouped query", () => {
  it("names operating systems, and says which clicks have none", async () => {
    const summary = await ask<Summary>("top_meshes", ["device.os"], "summary");
    expect(summary.top.map((row) => row.label).sort()).toEqual(["", "iOS", "macOS"]);
    expect(summary.reading).toMatch(/^Most-interacted meshes \(grouped by device\.os\): /);

    const pairs = await ask<Summary>("top_meshes", ["mesh", "device.os"], "summary");
    expect(pairs.top.map((row) => row.label).sort()).toEqual([
      "door · (unattributed)",
      "door · macOS",
      "lamp · iOS",
    ]);
  });

  const metrics = allMetrics().filter((metric) => metric.genericGroupBy != null);

  // Some metrics take dozens of queries, which can pass the default 5 s on a busy computer.
  const options = { timeout: 30_000 };
  it.each(metrics.map((metric) => metric.id))("names every group of %s", options, async (id) => {
    const metric = metrics.find((candidate) => candidate.id === id)!;
    const all = genericDimensions(metric);
    const groupings: DimensionId[][] = all.flatMap((a, index) => [
      [a],
      ...all.slice(index + 1).map((b) => [a, b]),
    ]);
    for (const dimensions of groupings) {
      const where = `${id} by ${dimensions.join(", ")}`;
      const rows = await ask<Record<string, unknown>[]>(id, dimensions, "full");
      const names = rows.map((row) => {
        const values = dimensions.map((dimension) => row[dimensionColumn(metric, dimension)]);
        return values.length === 1
          ? (values[0] ?? "")
          : values.map((value) => value || "(unattributed)").join(" · ");
      });
      expect(rows.length, where).toBeGreaterThan(0);

      const { kind, top } = await ask<Summary>(id, dimensions, "summary");
      expect(kind, where).toBe("ranked");
      const labels = top.map((row) => row.label);
      expect(labels, where).toHaveLength(Math.min(rows.length, metric.limits.maxSummaryRows));
      expect(new Set(labels).size, where).toBe(labels.length);
      expect(names, where).toEqual(expect.arrayContaining(labels));
    }
  });
});
