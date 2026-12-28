/**
 * `truncated` tells the truth for every metric.
 *
 * Most aggregation builders apply a `limit` of their own when the caller names
 * none. The envelopes used to compare a result with `limits.maxRows` instead, so
 * `aggregate_paths` could drop two thirds of its rows and say `truncated: false`.
 *
 * This suite walks the registry over a project with **more rows than each
 * default**, and over the small parity project, through every way to ask: the
 * metric's own endpoint and `POST /api/v1/query`, in `full`, `table` and
 * `summary`. A new metric whose rows a cap cuts fails here until the project below
 * has enough of them.
 */

import type { AnyEvent } from "@uptimizr/schema";
import { PARITY_EVENTS, PARITY_PROJECT_ID, PARITY_RANGE, PARITY_T0 } from "@uptimizr/db";
import {
  GENERIC_DEFAULT_LIMIT,
  allMetrics,
  isAggregateMetric,
  metricCapability,
  rowCap,
  type MetricDefinition,
} from "@uptimizr/metrics";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { createDuckdbStore } from "../duckdbStore.js";
import type { CollectorStore } from "../store.js";
import { REQUIRED_QUERY, TEST_CONFIG } from "./support/registryRequests.js";

const BIG = "truncation-big";
const DAY = 86_400_000;
const SESSIONS = 520;
/** One more than the largest default (`aggregate_paths`), in one session. */
const PATH_POINTS = 20_001;
/** More than the largest default of everything keyed by a mesh or a cell. */
const SPREAD = 2_101;
const BIG_RANGE = { since: PARITY_T0 - DAY, until: PARITY_T0 + (SESSIONS + 1) * DAY };

/** The XR source list is shorter than this metric's default, so it can't overflow. */
const NEVER_FULL = new Set(["xr_sources"]);

/** A project where every capped metric has more rows than its default. */
function bigProject(): AnyEvent[] {
  const events: AnyEvent[] = [];
  const add = (
    type: string,
    sessionId: string,
    sceneId: string,
    ts: number,
    payload: Record<string, unknown> = {},
  ): void => {
    events.push({
      type,
      projectId: BIG,
      sessionId,
      sceneId,
      ts,
      sdkVersion: "0.1.0",
      ...payload,
    } as unknown as AnyEvent);
  };

  // `s1`, because that is the session the per-session endpoints are asked for.
  for (let i = 0; i < PATH_POINTS; i++) {
    const at = [i, 0, 0];
    add("camera_sample", "s1", "hall", PARITY_T0 + i * 100, {
      position: at,
      direction: [Math.cos(i), 0, Math.sin(i)],
    });
  }

  for (let i = 0; i < SPREAD; i++) {
    const n = i % SESSIONS;
    const session = `visit-${n}`;
    const scene = `scene-${n}`;
    const ts = PARITY_T0 + n * DAY + i * 1_000;
    const at = [i, 0, 0];
    const mesh = `mesh-${i}`;
    add("camera_sample", session, scene, ts, { position: at, direction: [1, 0, i], hitPoint: at });
    add("pointer_click", session, scene, ts + 1, { hitPoint: at, hitMesh: mesh, source: "mouse" });
    add("mesh_interaction", session, scene, ts + 2, { mesh, kind: "pick", point: [i, 1, 0] });
    add("frame_perf", session, scene, ts + 3, { fps: 60, frameTimeMs: 16, position: at });
    add("xr_boundary_proximity", session, scene, ts + 4, { position: at, durationMs: 10 });
    add("runtime_error", session, scene, ts + 5, { kind: "error", message: "x", position: at });
  }

  for (let n = 0; n < SESSIONS; n++) {
    const session = `visit-${n}`;
    const scene = `scene-${n}`;
    const ts = PARITY_T0 + n * DAY + 10_000_000;
    // Free-text values stand in for the closed lists, which are shorter than some defaults.
    add("capability_change", session, scene, ts, { kind: "tracking", from: `from-${n}` });
    add("mesh_interaction", session, scene, ts + 1, { mesh: "p", source: "xr-controller" });
    add("mesh_interaction", session, scene, ts + 2, { mesh: "p", source: `source-${n}` });
    add("hover_dwell", session, scene, ts + 3, { mesh: `mesh-${n}`, dwellMs: 400 });
    add("mesh_visibility", session, scene, ts + 4, { mesh: `seen-${n}`, visibleMs: 900 });
    add("camera_gesture", session, scene, ts + 5, { kind: `gesture-${n}`, durationMs: 50 });
    add("compile_stall", session, scene, ts + 6, { phase: `phase-${n}`, durationMs: 50 });
    add("input_action", session, scene, ts + 7, { action: `action-${n}` });
    add("custom", session, scene, ts + 8, { name: `variant-${n}` });
    for (let click = 0; click < 3; click++) {
      add("pointer_click", session, scene, ts + 20 + click, { hitMesh: "stuck", source: "mouse" });
    }
    add("scene_change", session, scene, ts + 30);
    add("scene_change", session, `scene-${n + 1}`, ts + 31);
  }
  return events;
}

type Row = Record<string, unknown>;
interface TableBody {
  meta: { rows: number; truncated: boolean; caveats?: string[] };
  rows: Row[];
}

const METRICS = allMetrics().filter(
  (metric) =>
    metric.endpoint != null && isAggregateMetric(metric) && metricCapability(metric) === "query",
);
const BUILT = METRICS.filter((metric) => metric.builder != null);
/** The daily rollups, which only the query tool serves. */
const QUERY_ONLY = allMetrics().filter(
  (metric) => metric.builder != null && metric.endpoint == null,
);
const CAPPED = BUILT.filter((metric) => rowCap(metric) != null);
const UNCAPPED = BUILT.filter((metric) => rowCap(metric) == null);
const named = (metrics: readonly MetricDefinition[]) =>
  metrics.map((metric) => [metric.id, metric] as const);

const MAY_BE_MORE = /so there may be more|Some rows were left out/;

describe("truncated, for every metric", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const base = await createDuckdbStore(":memory:");
    await base.insertEvents(PARITY_EVENTS);
    const events = bigProject();
    for (let i = 0; i < events.length; i += 5_000) {
      await base.insertEvents(events.slice(i, i + 5_000));
    }
    const store: CollectorStore = {
      ...base,
      resolveApiKey: async (key) => ({
        projectId: key,
        keyId: `${key}-id`,
        capabilities: ["query"],
        label: null,
        rateLimit: null,
      }),
    };
    app = await buildApp({ store, config: { ...TEST_CONFIG, rateLimitMax: 100_000 } });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  const rangeOf = (project: string) => (project === BIG ? BIG_RANGE : PARITY_RANGE);

  /** Ask a metric's own endpoint. */
  async function get<T>(
    project: string,
    metric: MetricDefinition,
    params: Record<string, string | number>,
  ): Promise<T> {
    const { since, until } = rangeOf(project);
    const query = new URLSearchParams({
      since: String(since),
      until: String(until),
      ...(REQUIRED_QUERY[metric.endpoint!.path] ?? {}),
      ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    });
    const response = await app.inject({
      method: "GET",
      url: `${metric.endpoint!.path.replace(/:\w+/, "s1")}?${query}`,
      headers: { "x-api-key": project },
    });
    expect(response.statusCode, `${metric.id}: ${response.body.slice(0, 300)}`).toBe(200);
    return response.json() as T;
  }

  /** Ask the same through the query DSL. */
  async function ask<T>(project: string, query: Record<string, unknown>): Promise<T> {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/query",
      headers: { "x-api-key": project },
      payload: { v: 1, range: rangeOf(project), ...query },
    });
    expect(response.statusCode, `${query.metric}: ${response.body.slice(0, 300)}`).toBe(200);
    return response.json() as T;
  }

  /** The filters the DSL demands where a path or the route demands them. */
  function requiredFilters(metric: MetricDefinition): Record<string, unknown> {
    if (metric.id === "session_trajectory") return { filters: { session: "s1" } };
    const { steps, ...rest } = REQUIRED_QUERY[metric.endpoint!.path] ?? {};
    if (steps != null) return { filters: { steps: JSON.parse(steps) as unknown } };
    return Object.keys(rest).length > 0 ? { filters: rest } : {};
  }

  describe.each(named(CAPPED))("%s", (id, metric) => {
    it("says so when its own default left rows out", async () => {
      if (NEVER_FULL.has(id)) return;
      const cap = metric.limits.defaultLimit!;
      const query = { metric: id, ...requiredFilters(metric) };

      expect(await get<Row[]>(BIG, metric, {})).toHaveLength(cap);
      const table = await get<TableBody>(BIG, metric, { format: "table" });
      expect(table.meta).toMatchObject({ rows: cap, truncated: true });
      const summary = await get<{ caveats: string[] }>(BIG, metric, { format: "summary" });
      expect(summary.caveats.join()).toMatch(MAY_BE_MORE);

      expect(await ask<Row[]>(BIG, { ...query, format: "full" })).toHaveLength(cap);
      const asked = await ask<TableBody>(BIG, { ...query, format: "table" });
      expect(asked.meta).toMatchObject({ rows: cap, truncated: true });
      const digest = await ask<{ caveats: string[] }>(BIG, { ...query, format: "summary" });
      expect(digest.caveats.join()).toMatch(MAY_BE_MORE);
    });

    it("says so when the caller's limit left rows out", async () => {
      if (!metric.filters.includes("limit")) return;
      const table = await get<TableBody>(BIG, metric, { format: "table", limit: 1 });
      expect(table.meta).toMatchObject({ rows: 1, truncated: true });
      const asked = await ask<TableBody>(BIG, {
        metric: id,
        ...requiredFilters(metric),
        limit: 1,
        format: "table",
      });
      expect(asked.meta).toMatchObject({ rows: 1, truncated: true });
    });
  });

  it.each(named(BUILT))("%s says nothing is missing when nothing is", async (id, metric) => {
    const query = { metric: id, ...requiredFilters(metric) };
    const full = await get<Row[] | Row>(PARITY_PROJECT_ID, metric, {});
    const count = Array.isArray(full) ? full.length : 1;
    const table = await get<TableBody>(PARITY_PROJECT_ID, metric, { format: "table" });
    expect(table.meta).toMatchObject({ rows: count, truncated: false });
    const summary = await get<{ caveats: string[] }>(PARITY_PROJECT_ID, metric, {
      format: "summary",
    });
    expect(summary.caveats.join()).not.toMatch(MAY_BE_MORE);
    const asked = await ask<TableBody>(PARITY_PROJECT_ID, { ...query, format: "table" });
    expect(asked.meta.truncated).toBe(false);
  });

  it.each(named(UNCAPPED))(
    "%s returns every row, whatever limit it is given",
    async (_, metric) => {
      const full = await get<Row[] | Row>(BIG, metric, {});
      const count = Array.isArray(full) ? full.length : 1;
      const limit: Record<string, number> = metric.filters.includes("limit") ? { limit: 1 } : {};
      const table = await get<TableBody>(BIG, metric, { ...limit, format: "table" });
      expect(table.meta).toMatchObject({ rows: count, truncated: false });
    },
  );

  it.each(named(QUERY_ONLY))("%s is honest through the query tool", async (id, metric) => {
    const cap = metric.limits.defaultLimit!;
    const big = await ask<TableBody>(BIG, { metric: id, format: "table" });
    expect(big.meta).toMatchObject({ rows: cap, truncated: true });
    const small = await ask<TableBody>(PARITY_PROJECT_ID, { metric: id, format: "table" });
    expect(small.meta.truncated).toBe(false);
  });

  it("counts a result that fills its cap exactly as one that may have more", async () => {
    const metric = METRICS.find(({ id }) => id === "top_meshes")!;
    const rows = await get<Row[]>(PARITY_PROJECT_ID, metric, {});
    const at = (limit: number) =>
      get<TableBody>(PARITY_PROJECT_ID, metric, { format: "table", limit });
    expect((await at(rows.length)).meta).toMatchObject({ rows: rows.length, truncated: true });
    expect((await at(rows.length + 1)).meta).toMatchObject({ rows: rows.length, truncated: false });
  });

  it("knows the default of a query that groups another way", async () => {
    const query = { metric: "top_meshes", dimensions: ["session"], format: "table" };
    const big = await ask<TableBody>(BIG, query);
    expect(big.meta).toMatchObject({ rows: GENERIC_DEFAULT_LIMIT, truncated: true });
    expect((await ask<TableBody>(PARITY_PROJECT_ID, query)).meta.truncated).toBe(false);

    // `event_counts` has no cap of its own, so only the grouping explains this one.
    const scenes = { metric: "event_counts", dimensions: ["scene"], format: "table" };
    expect((await ask<TableBody>(BIG, scenes)).meta).toMatchObject({
      rows: GENERIC_DEFAULT_LIMIT,
      truncated: true,
    });
    const { since, until } = BIG_RANGE;
    const compare = { range: { since: since - 1, until } };
    const compared = await ask<TableBody>(BIG, { ...scenes, compare });
    expect(compared.meta.truncated).toBe(true);
    expect(
      (await ask<TableBody>(BIG, { metric: "event_counts", format: "table" })).meta,
    ).toMatchObject({ truncated: false });
  });

  it("marks a comparison whose sides were cut", async () => {
    const compare = (project: string) => {
      const { since, until } = rangeOf(project);
      const range = { since: since - 1, until };
      return ask<TableBody>(project, { metric: "top_meshes", compare: { range }, format: "table" });
    };
    const { meta } = await compare(BIG);
    expect(meta.truncated).toBe(true);
    expect(meta.caveats!.join()).toContain("cover the returned rows only");
    expect((await compare(PARITY_PROJECT_ID)).meta.truncated).toBe(false);
    const { reading } = await ask<{ reading: string }>(BIG, {
      metric: "top_meshes",
      compare: { range: BIG_RANGE },
      format: "summary",
    });
    expect(reading).toContain("Totals are of the returned rows only.");
  });

  it("warns that `order` came after the builder's own cap", async () => {
    const ordered = (project: string) =>
      ask<{ caveats: string[] }>(project, {
        metric: "top_meshes",
        order: { by: "count", dir: "asc" },
        format: "summary",
      });
    expect((await ordered(BIG)).caveats.join()).toContain("already capped in its own order");
    expect((await ordered(PARITY_PROJECT_ID)).caveats.join()).not.toContain("already capped");
  });

  it("knows exactly what the insights left out", async () => {
    const insight = (id: string) => METRICS.find((metric) => metric.id === id)!;
    const table = async (id: string, params: Record<string, string | number>) =>
      (await get<TableBody>(BIG, insight(id), { format: "table", ...params })).meta;

    // One row per direction, of a dozen or so scanned metrics; then all of them.
    expect((await table("insight_movers", { limit: 1 })).truncated).toBe(true);
    expect((await table("insight_movers", { limit: 50 })).truncated).toBe(false);
    expect(await table("insight_scene_health", {})).toMatchObject({ rows: 5, truncated: true });
    expect(await table("insight_scene_health", { limit: 10 })).toMatchObject({
      rows: 10,
      truncated: true,
    });
    expect((await table("insight_scene_health", { scene: "scene-1" })).truncated).toBe(false);
  });
});
