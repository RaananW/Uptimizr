/**
 * No two different rows of a summary may share a name: the whole registry, on DuckDB, over
 * events that repeat on purpose (`support/variedEvents.ts`).
 *
 * The rows come from the endpoints, so a metric whose SQL groups by a column that its
 * `rowKey` doesn't have fails here, as does a new metric the fixture has no rows for.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ApiKeyCapability } from "@uptimizr/db";
import { allMetrics, isResourceMetric, type MetricDefinition } from "@uptimizr/metrics";
import { summarizeRows } from "@uptimizr/metrics/summary";
import { buildApp } from "../app.js";
import { createDuckdbStore } from "../duckdbStore.js";
import { TEST_CONFIG } from "./support/registryRequests.js";
import {
  VARIED_EVENTS,
  VARIED_PROJECT_ID,
  VARIED_RANGE,
  VARIED_SESSION_ID,
} from "./support/variedEvents.js";

type Row = Record<string, unknown>;
interface Summary {
  kind: string;
  top: { label: string; value: number | null }[];
  reading: string;
}

let app: FastifyInstance;

beforeAll(async () => {
  const store = await createDuckdbStore(":memory:");
  await store.insertEvents(VARIED_EVENTS);
  app = await buildApp({
    config: TEST_CONFIG,
    store: {
      ...store,
      resolveApiKey: async () => ({
        projectId: VARIED_PROJECT_ID,
        keyId: "key",
        capabilities: ["query"] as ApiKeyCapability[],
        label: null,
        rateLimit: null,
      }),
    },
  });
});

afterAll(() => app?.close());

/** The answer of the metric's own endpoint. */
async function get<T>(metric: MetricDefinition, format: string): Promise<T> {
  const query = new URLSearchParams({
    since: String(VARIED_RANGE.since),
    until: String(VARIED_RANGE.until),
    ...(metric.id === "insight_anomalies" && { metric: "list_sessions" }),
    format,
  });
  const path = metric.endpoint!.path.replace(/:\w+/, VARIED_SESSION_ID);
  const res = await app.inject({ url: `${path}?${query}`, headers: { "x-api-key": "key" } });
  expect(res.statusCode, `${metric.id}: ${res.body.slice(0, 200)}`).toBe(200);
  return res.json() as T;
}

/** The answer of the query endpoint. */
async function ask<T>(query: Row): Promise<T> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/query",
    headers: { "x-api-key": "key" },
    payload: { v: 1, range: VARIED_RANGE, ...query },
  });
  expect(res.statusCode, `${JSON.stringify(query)}: ${res.body.slice(0, 200)}`).toBe(200);
  return res.json() as T;
}

/** Rows that are the same in every column aren't different rows. */
const distinct = (rows: readonly Row[]) => [
  ...new Map(rows.map((row) => [JSON.stringify(row), row])).values(),
];

const labelOf = (metric: MetricDefinition) =>
  Object.entries(metric.columns).find(([, column]) => column.label)?.[0];

/** The metrics whose summary lists rows by name. Resources have no summary. */
const ranked = allMetrics().filter(
  (metric) =>
    !isResourceMetric(metric) &&
    labelOf(metric) != null &&
    ["mesh", "scene", "session", "row"].includes(metric.grain),
);

describe("the names of a summary's rows", () => {
  it.each(ranked.map((metric) => [metric.id, metric] as const))(
    "%s: no two different rows share one",
    async (id, metric) => {
      const rows = distinct(await get<Row[]>(metric, "full"));
      expect(rows.length, "the fixture has to give this metric rows to tell apart").toBeGreaterThan(
        1,
      );

      // All rows, not only the few a summary lists.
      const all = summarizeRows(id, rows, { maxRows: rows.length }) as unknown as Summary;
      expect(all.kind).toBe("ranked");
      const names = all.top.map((row) => row.label);
      expect(new Set(names).size).toBe(rows.length);

      // Exactly the metrics that need a key declare one, so the rest keep plain names.
      const label = labelOf(metric)!;
      const labels = rows.map((row) => String(row[label] ?? ""));
      expect(metric.rowKey != null, "declares a `rowKey`").toBe(new Set(labels).size < rows.length);
      if (metric.rowKey == null) expect([...names].sort()).toEqual([...labels].sort());

      // And what the endpoint really answers with.
      const { top } = await get<Summary>(metric, "summary");
      expect(top).toHaveLength(Math.min(rows.length, metric.limits.maxSummaryRows));
      expect(new Set(top.map((row) => row.label)).size).toBe(top.length);
    },
  );

  // `custom_event_vocabulary` is covered by its own endpoint, above.
  const queryable = ranked.filter(
    (metric) => metric.builder != null && metric.id !== "custom_event_vocabulary",
  );

  it.each(queryable.map((metric) => [metric.id, metric] as const))(
    "%s: nor through the query endpoint",
    async (id, metric) => {
      const filters = id === "session_trajectory" ? { session: VARIED_SESSION_ID } : {};
      const { top } = await ask<Summary>({ metric: id, filters, format: "summary" });
      expect(top.length).toBeGreaterThan(1);
      expect(new Set(top.map((row) => row.label)).size).toBe(top.length);

      // Naming the metric's own dimensions asks for the same rows. Five are too many to ask for.
      if (metric.grainDimensions.length === 0 || metric.grainDimensions.length > 3) return;
      const dimensions = metric.grainDimensions;
      const named = await ask<Summary>({ metric: id, filters, dimensions, format: "summary" });
      expect(new Set(named.top.map((row) => row.label)).size).toBe(named.top.length);
    },
  );

  it("say what tells the rows apart, in the reading too", async () => {
    const { top, reading } = await ask<Summary>({
      metric: "interaction_sources",
      format: "summary",
    });
    expect(top[0]!.label).toMatch(/^pointer_click · /);
    expect(reading).toContain(`Interactions by input source: ${top[0]!.label} leads on count`);

    const rage = await ask<Summary>({
      metric: "rage_clicks",
      dimensions: ["session", "mesh"],
      format: "summary",
    });
    for (const { label } of rage.top) {
      expect(label).toMatch(/^d\d+-\d+ · (door|lamp|statue|lever) · 2026-01-\d\dT\d\d:[\d:.]+Z$/);
    }
  });
});

describe("the reading of a comparison", () => {
  const half = (VARIED_RANGE.since + VARIED_RANGE.until) / 2;
  const compare = (query: Row) =>
    ask<{ top: { label: string }[]; reading: string }>({
      metric: "top_meshes",
      range: { since: half, until: VARIED_RANGE.until },
      compare: { range: { since: VARIED_RANGE.since, until: half } },
      format: "summary",
      ...query,
    });

  it("calls regrouped rows groups, and says what they are grouped by", async () => {
    const { top, reading } = await compare({ dimensions: ["device.browser"] });
    expect(reading).toMatch(/^Most-interacted meshes \(grouped by device\.browser\): `count` rose/);
    expect(reading).toContain(`Biggest mover: group \`${top[0]!.label}\``);
  });

  it("keeps the metric's own noun for its own rows", async () => {
    const { top, reading } = await compare({});
    expect(reading).toMatch(/^Most-interacted meshes: `count` rose/);
    expect(reading).toContain(`Biggest mover: mesh \`${top[0]!.label}\``);
  });
});
