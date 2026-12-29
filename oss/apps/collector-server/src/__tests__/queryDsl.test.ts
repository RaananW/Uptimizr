/**
 * `POST /api/v1/query` and `GET /api/v1/query?q=` end to end (ADR 0051 §3,
 * design sketch §C.3).
 *
 * A real collector over a real DuckDB store seeded with the parity fixtures, so
 * the numbers below are the numbers the canned endpoints return — which is the
 * point of the delegated tier and the thing a mock could not show.
 *
 * What it gates:
 *
 * - the two transports answer identically, because they are the same document;
 * - **every** registry aggregation is reachable through the endpoint (acceptance
 *   criterion 1), and its rows match the canned endpoint's byte for byte;
 * - the four ways a query can be wrong are `400`s whose message names what the
 *   metric *does* accept, rather than an empty result the agent would believe;
 * - `format` is honoured, with `table` as the DSL's default;
 * - it needs the `query` capability, and it is audited with the query — not with
 *   an empty querystring, which is all the POST form would otherwise record.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { PARITY_EVENTS, PARITY_PROJECT_ID, PARITY_RANGE } from "@uptimizr/db";
import { allMetrics, getMetric, requiredFilters } from "@uptimizr/metrics";
import type { ApiKeyCapability } from "@uptimizr/db";
import { buildApp } from "../app.js";
import { createDuckdbStore } from "../duckdbStore.js";
import type { CollectorStore } from "../store.js";
import { TEST_CONFIG as config, TEST_PROXY as PROXY } from "./support/registryRequests.js";
import {
  VARIED_EVENTS,
  VARIED_PROJECT_ID,
  VARIED_RANGE,
  VARIED_SESSION_ID,
} from "./support/variedEvents.js";

const QUERY_KEY = "query-dsl-key";
const INGEST_KEY = "query-dsl-ingest-key";
/** A query key for a second project, with the event types the parity fixtures have no rows for. */
const VARIED_KEY = "query-dsl-varied-key";

/** Values for the filters a metric cannot be queried without. */
const REQUIRED_VALUES: Readonly<Record<string, unknown>> = {
  session: "s1",
  scene: "lobby",
  mesh: "box",
  steps: [{ type: "camera_sample" }, { type: "pointer_click", mesh: "sphere" }],
};

// Everything `POST /api/v1/query` can compile: a metric with a `build*`. The
// two resource reads have none, and neither do the derived insight primitives
// (#305) — they are computed over another metric's bucket series and are served
// on `/api/v1/insights/*`, which is what their 400 says.
const AGGREGATIONS = allMetrics().filter((metric) => metric.builder !== undefined);

let app: FastifyInstance;

beforeAll(async () => {
  const base = await createDuckdbStore(":memory:");
  await base.insertEvents(PARITY_EVENTS);
  await base.insertEvents(VARIED_EVENTS);
  await base.putSceneProxy(PARITY_PROJECT_ID, PROXY, "Main Lobby");
  await base.putSceneRegions(PARITY_PROJECT_ID, "lobby", [
    { id: "entrance", label: "Entrance", bounds: [-2, 0, -2, 0, 3, 0] },
  ]);
  const store: CollectorStore = {
    ...base,
    resolveApiKey: async (key) => {
      const capabilities: ApiKeyCapability[] | null =
        key === QUERY_KEY || key === VARIED_KEY
          ? ["query"]
          : key === INGEST_KEY
            ? ["ingest"]
            : null;
      if (!capabilities) return null;
      return {
        projectId: key === VARIED_KEY ? VARIED_PROJECT_ID : PARITY_PROJECT_ID,
        keyId: `${key}-id`,
        capabilities,
        label: null,
        rateLimit: null,
      };
    },
  };
  app = await buildApp({ store, config });
});

afterAll(async () => {
  await app?.close();
});

/** POST a query document. */
function post(body: unknown, key = QUERY_KEY) {
  return app.inject({
    method: "POST",
    url: "/api/v1/query",
    headers: { "x-api-key": key },
    payload: body as Record<string, unknown>,
  });
}

/** The same query through the GET transport. */
function get(body: unknown, key = QUERY_KEY) {
  return app.inject({
    method: "GET",
    url: `/api/v1/query?q=${encodeURIComponent(JSON.stringify(body))}`,
    headers: { "x-api-key": key },
  });
}

/**
 * Rows in a stable order. DuckDB does not promise an order between tied rows
 * (every mesh in the fixtures has the same count), so comparing content means
 * canonicalising first — the same reason `resultFormat.test.ts` does it.
 */
function sorted(rows: unknown): unknown[] {
  return [...(rows as Record<string, unknown>[])].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)),
  );
}

/** A minimal query for `metric`, with whatever it declares as required. */
function query(metric: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const definition = allMetrics().find((m) => m.id === metric);
  const filters: Record<string, unknown> = {};
  // An unknown metric declares nothing; the point of such a query is the 400.
  for (const id of definition ? requiredFilters(definition) : []) {
    filters[id] = REQUIRED_VALUES[id];
  }
  const extraFilters = (extra.filters ?? {}) as Record<string, unknown>;
  const merged = { ...filters, ...extraFilters };
  return {
    v: 1,
    metric,
    range: PARITY_RANGE,
    ...extra,
    ...(Object.keys(merged).length > 0 ? { filters: merged } : {}),
  };
}

describe("POST /api/v1/query", () => {
  it("answers a breakdown with the table envelope by default", async () => {
    const res = await post(query("top_meshes"));
    expect(res.statusCode).toBe(200);
    const body = res.json() as { meta: Record<string, unknown>; rows: unknown[] };
    expect(body.meta.metric).toBe("top_meshes");
    expect(body.meta.range).toEqual({ since: PARITY_RANGE.since, until: PARITY_RANGE.until });
    expect(body.meta.truncated).toBe(false);
    expect(sorted(body.rows)).toEqual([
      { mesh: "box", count: 2 },
      { mesh: "floor", count: 2 },
      { mesh: "sphere", count: 2 },
    ]);
  });

  it("returns the bare rows for format=full and a digest for format=summary", async () => {
    const full = await post(query("top_meshes", { format: "full" }));
    expect(sorted(full.json())).toEqual([
      { mesh: "box", count: 2 },
      { mesh: "floor", count: 2 },
      { mesh: "sphere", count: 2 },
    ]);

    const summary = await post(query("top_meshes", { format: "summary" }));
    const body = summary.json() as { kind: string; metric: string; reading: string; total: number };
    expect(body.kind).toBe("ranked");
    expect(body.metric).toBe("top_meshes");
    expect(body.total).toBe(6);
    expect(body.reading.length).toBeGreaterThan(0);
  });

  it("applies a filter, and the filtered answer is narrower than the unfiltered one", async () => {
    const all = await post(query("mesh_sources", { format: "full" }));
    const filtered = await post(
      query("mesh_sources", { format: "full", filters: { mesh: undefined, source: "mouse" } }),
    );
    expect(filtered.statusCode).toBe(200);
    expect(sorted(filtered.json())).toEqual([
      { mesh: "box", source: "mouse", count: 1 },
      { mesh: "floor", source: "mouse", count: 1 },
      { mesh: "sphere", source: "mouse", count: 1 },
    ]);
    expect((all.json() as unknown[]).length).toBeGreaterThanOrEqual(
      (filtered.json() as unknown[]).length,
    );
  });

  it("judges variant rows like the canned endpoint, counts included (#365)", async () => {
    // `runMetric` runs the builder without the route, so the fold has to happen
    // behind it or the DSL would answer with the counts and no `p`.
    const conversion = { type: "custom", name: "level_complete" };
    const testVariants = ["add_to_cart", "never_sent"];
    const res = await post(
      query("variant_leaderboard", { format: "full", filters: { conversion, testVariants } }),
    );
    expect(res.statusCode).toBe(200);
    const canned = await app.inject({
      method: "GET",
      url:
        `/api/v1/variant-leaderboard?since=${PARITY_RANGE.since}&until=${PARITY_RANGE.until}` +
        `&conversion=${encodeURIComponent(JSON.stringify(conversion))}` +
        `&testVariants=${encodeURIComponent(JSON.stringify(testVariants))}`,
      headers: { "x-api-key": QUERY_KEY },
    });
    expect(canned.statusCode).toBe(200);
    expect(res.json()).toEqual(canned.json());
    // Agent tools accept rows without the test's columns, for older collectors. This
    // one has to send them, so the registry row must refuse a row without them.
    const { row } = getMetric("variant_leaderboard")!;
    for (const served of canned.json() as Record<string, unknown>[]) {
      expect(row.safeParse(served).success).toBe(true);
      for (const column of ["started_sessions", "rest_conversions", "p", "ci95"]) {
        expect(row.safeParse({ ...served, [column]: undefined }).success, column).toBe(false);
      }
    }
    expect(sorted(res.json())[0]).toEqual({
      variant: "add_to_cart",
      views: 3,
      sessions: 2,
      conversions: 1,
      avg_dwell_ms: 3000,
      started_sessions: 2,
      started_conversions: 1,
      rest_sessions: 0,
      rest_conversions: 0,
      p: null,
      ci95: [null, null],
    });
  });

  it.each([
    ["one name", { testVariants: ["red"] }],
    ["the same name twice", { testVariants: ["red", "red"] }],
    ["the conversion itself", { testVariants: ["red", "purchase"] }],
    ["no conversion", { testVariants: ["red", "blue"], conversion: undefined }],
  ])("refuses testVariants with %s (#365)", async (_, filters) => {
    const conversion = { type: "custom", name: "purchase" };
    const res = await post(query("variant_leaderboard", { filters: { conversion, ...filters } }));
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("testVariants");
  });

  it.each([
    ["summary", { format: "summary" }],
    ["compare", { compare: { range: PARITY_RANGE } }],
  ])("refuses testVariants with %s, which would drop the test (#365)", async (_, extra) => {
    const conversion = { type: "custom", name: "purchase" };
    const filters = { conversion, testVariants: ["red", "blue"] };
    const res = await post(query("variant_leaderboard", { filters, ...extra }));
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("leaves out the test");
  });

  it("honours the row cap", async () => {
    const res = await post(query("top_meshes", { limit: 1 }));
    const body = res.json() as { meta: { truncated: boolean }; rows: unknown[] };
    expect(body.rows).toHaveLength(1);
    expect(body.meta.truncated).toBe(true);
  });

  it("resolves a registered region id to its bounds before the aggregation runs", async () => {
    const res = await post(
      query("world_heatmap", { format: "full", filters: { scene: "lobby", region: "entrance" } }),
    );
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json())).toBe(true);
  });

  // The `aggregate_paths` caveat tells agents this difference, so it is pinned.
  it("derives the cell size of the aggregate paths, where their own endpoint uses 1", async () => {
    const region = [-10, -10, -10, 10, 10, 10];
    const rows = async (cellSize?: number): Promise<unknown[]> => {
      const res = await post(
        query("aggregate_paths", {
          format: "full",
          filters: { region, ...(cellSize == null ? {} : { cellSize }) },
        }),
      );
      expect(res.statusCode).toBe(200);
      return sorted(res.json());
    };
    const canned = async (extra = ""): Promise<unknown[]> => {
      const { since, until } = PARITY_RANGE;
      const res = await app.inject({
        method: "GET",
        url: `/api/v1/paths?since=${since}&until=${until}&region=${region.join(",")}${extra}`,
        headers: { "x-api-key": QUERY_KEY },
      });
      expect(res.statusCode).toBe(200);
      return sorted(res.json());
    };

    const unpinned = await canned();
    expect(unpinned.length).toBeGreaterThan(0);
    expect(unpinned).toEqual(await canned("&cellSize=1"));
    expect(await rows()).not.toEqual(unpinned);
    // Pinned, the two agree.
    expect(await rows(1)).toEqual(unpinned);
  });

  it("rejects a region id the project never registered rather than answering 'no hits'", async () => {
    const res = await post(
      query("world_heatmap", { filters: { scene: "lobby", region: "nowhere" } }),
    );
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toContain("nowhere");
  });
});

describe("GET /api/v1/query", () => {
  it("answers identically to the POST form", async () => {
    const document = query("top_meshes");
    const viaPost = await post(document);
    const viaGet = await get(document);
    expect(viaGet.statusCode).toBe(200);
    const asPosted = viaPost.json() as { meta: unknown; rows: unknown[] };
    const asGot = viaGet.json() as { meta: unknown; rows: unknown[] };
    expect(asGot.meta).toEqual(asPosted.meta);
    expect(sorted(asGot.rows)).toEqual(sorted(asPosted.rows));
  });

  it("rejects a q that is not JSON", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/query?q=not-json",
      headers: { "x-api-key": QUERY_KEY },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toContain("not valid JSON");
  });

  it("rejects a q above the size cap before parsing it", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/query?q=${"x".repeat(9000)}`,
      headers: { "x-api-key": QUERY_KEY },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("the 400s name what would have worked", () => {
  it("an unknown metric", async () => {
    const res = await post(query("top_mehses"));
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string; issues: { code: string }[] };
    expect(body.issues[0]?.code).toBe("unknown_metric");
    expect(body.error).toContain("top_mehses");
  });

  it("a dimension the metric is not keyed by and cannot be regrouped onto", async () => {
    // `pointer_heatmap` bins screen coordinates: its measure *is* the binning,
    // so there is no generic tier to move it to (#304).
    const res = await post(query("pointer_heatmap", { dimensions: ["session"] }));
    expect(res.statusCode).toBe(400);
    const body = res.json() as { issues: { code: string; accepted?: string[] }[] };
    expect(body.issues[0]?.code).toBe("dimension_not_native");
  });

  it("a filter the metric does not accept, listing the ones it does", async () => {
    const res = await post(query("top_meshes", { filters: { scene: "lobby" } }));
    expect(res.statusCode).toBe(400);
    const body = res.json() as { issues: { code: string; path: string; accepted?: string[] }[] };
    expect(body.issues[0]?.code).toBe("unsupported_filter");
    expect(body.issues[0]?.path).toBe("filters.scene");
    expect(body.issues[0]?.accepted).toContain("session");
  });

  it("a malformed document, without ever reaching the store", async () => {
    const res = await post({ metric: "top_meshes" });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toContain("queryV1");
  });

  it("an event predicate on a metric with no generic tier", async () => {
    const res = await post(
      query("pointer_heatmap", { filters: { event: { type: "mesh_interaction" } } }),
    );
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: string; issues: { code: string }[] };
    expect(body.issues[0]?.code).toBe("unsupported_feature");
    expect(body.error).toContain("generic group-by tier");
  });

  it("an order on a column that is not a measure", async () => {
    const res = await post(query("top_meshes", { order: { by: "mesh", dir: "asc" } }));
    expect(res.statusCode).toBe(400);
    const body = res.json() as { issues: { code: string; accepted?: string[] }[] };
    expect(body.issues[0]?.code).toBe("unsupported_order");
    expect(body.issues[0]?.accepted).toContain("count");
  });

  it("reports every objection at once, so one round trip is enough", async () => {
    const res = await post(
      query("top_meshes", {
        dimensions: ["device.isMobile"],
        filters: { scene: "lobby" },
        order: { by: "mesh", dir: "asc" },
      }),
    );
    const body = res.json() as { issues: { code: string }[] };
    expect(body.issues.map((issue) => issue.code).sort()).toEqual([
      "unknown_dimension",
      "unsupported_filter",
      "unsupported_order",
    ]);
  });
});

describe("auth and audit", () => {
  it("requires a key", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/query",
      payload: query("top_meshes"),
    });
    expect(res.statusCode).toBe(401);
  });

  it("requires the query capability on both transports", async () => {
    expect((await post(query("top_meshes"), INGEST_KEY)).statusCode).toBe(403);
    expect((await get(query("top_meshes"), INGEST_KEY)).statusCode).toBe(403);
  });

  it("records the query in the audit trail, not an empty querystring", async () => {
    await post(query("mesh_sources", { filters: { mesh: undefined, source: "mouse" } }));
    // The audit row is written from an `onResponse` hook, so give the
    // fire-and-forget write a turn of the event loop to land.
    await new Promise((resolve) => setImmediate(resolve));
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/audit?limit=50",
      headers: { "x-api-key": QUERY_KEY },
    });
    const rows = res.json() as { toolOrPath: string; params: string }[];
    const entry = rows.find((row) => row.toolOrPath === "/api/v1/query");
    expect(entry).toBeDefined();
    expect(entry?.params).toContain("mesh_sources");
    expect(entry?.params).toContain("mouse");
  });
});

describe("every registry aggregation is reachable through the DSL", () => {
  it.each(AGGREGATIONS.map((metric) => metric.id))("%s answers 200", async (id) => {
    const res = await post(query(id, { format: "full" }));
    expect(res.statusCode, res.body).toBe(200);
  });

  it.each(AGGREGATIONS.map((metric) => [metric.id, metric] as const))(
    "%s answers with the columns of its registry row and no others",
    async (id, metric) => {
      const varied = {
        range: VARIED_RANGE,
        filters: metric.filters.includes("session") ? { session: VARIED_SESSION_ID } : {},
      };
      const answers = [
        await post(query(id, { format: "full" })),
        await post(query(id, { format: "full", ...varied }), VARIED_KEY),
      ];
      const rows = answers.flatMap((res) => res.json() as Record<string, unknown>[]);
      expect(rows.length, "the fixtures have to give this metric rows").toBeGreaterThan(0);
      const declared = Object.keys(metric.row.shape);
      for (const row of rows) {
        expect(Object.keys(row).filter((column) => !declared.includes(column))).toEqual([]);
        expect(metric.row.safeParse(row).error?.issues).toBeUndefined();
      }
    },
  );

  it.each(["insight_baseline", "insight_movers"])(
    "%s answers 400, naming the endpoint that does serve it",
    async (id) => {
      const res = await post(query(id, { format: "full" }));
      expect(res.statusCode).toBe(400);
      const body = res.json() as { issues?: { code: string }[]; error?: string };
      expect(body.issues?.[0]?.code).toBe("metric_not_queryable");
      expect(body.error).toContain("/api/v1/insights/");
    },
  );

  it("returns exactly what the canned endpoint returns", async () => {
    // Three metrics whose canned endpoints take no parameter the DSL spells
    // differently, so the two requests are the same question by construction.
    for (const id of ["top_meshes", "event_counts", "perf_summary"]) {
      const metric = allMetrics().find((m) => m.id === id)!;
      const canned = await app.inject({
        method: "GET",
        url: `${metric.endpoint!.path}?since=${PARITY_RANGE.since}&until=${PARITY_RANGE.until}`,
        headers: { "x-api-key": QUERY_KEY },
      });
      const dsl = await post(query(id, { format: "full" }));
      expect(sorted(dsl.json()), id).toEqual(sorted(canned.json()));
    }
  });
});

describe("custom_event_vocabulary answers like its own endpoint", () => {
  type Row = Record<string, unknown>;
  const half = (VARIED_RANGE.since + VARIED_RANGE.until) / 2;
  const HALVES = [
    { since: VARIED_RANGE.since, until: half },
    { since: half, until: VARIED_RANGE.until },
  ] as const;

  /** The endpoint's own answer. */
  async function own<T = Row[]>(params: Record<string, unknown> = {}): Promise<T> {
    const search = new URLSearchParams(
      Object.entries({ ...VARIED_RANGE, ...params }).map(([key, value]) => [key, String(value)]),
    );
    const res = await app.inject({
      url: `/api/v1/vocabulary/custom-events?${search}`,
      headers: { "x-api-key": VARIED_KEY },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as T;
  }

  /** The query endpoint's answer, which has to be the same over both transports. */
  async function ask<T = Row[]>(extra: Record<string, unknown> = {}): Promise<T> {
    const body = query("custom_event_vocabulary", {
      range: VARIED_RANGE,
      format: "full",
      ...extra,
    });
    const [posted, got] = [await post(body, VARIED_KEY), await get(body, VARIED_KEY)];
    expect(posted.statusCode, posted.body).toBe(200);
    expect(got.body).toBe(posted.body);
    return posted.json() as T;
  }

  it("with one row per name", async () => {
    const rows = await ask();
    expect(rows.map((row) => row.name).sort()).toEqual(["add_to_cart", "level_complete", "share"]);
    for (const row of rows) expect(row.props).toEqual({ step: "number" });
    expect(rows).toEqual(await own());
    expect(await ask({ filters: { scene: "arena" } })).toEqual(await own({ scene: "arena" }));
  });

  it("counts names, not events, against the limit", async () => {
    const all = await own();
    expect(all).toHaveLength(3);
    for (const limit of [1, 2, 3]) {
      expect(await ask({ limit })).toEqual(all.slice(0, limit));
      const table = await ask<{ meta: Row; rows: Row[] }>({ limit, format: "table" });
      expect(table.rows).toEqual(all.slice(0, limit));
      expect(table.meta).toMatchObject({ rows: limit });
    }
    // Far more events than names, so the default limit of 100 isn't reached.
    const { meta } = await ask<{ meta: Row }>({ format: "table" });
    expect(meta).toMatchObject({ rows: 3, truncated: false });
  });

  it("orders the names", async () => {
    const counts = (await ask({ order: { by: "count", dir: "asc" } })).map((row) => row.count);
    expect(counts).toEqual((await own()).map((row) => row.count).reverse());
  });

  it("names each row of a summary once, with its own total", async () => {
    type Summary = { top: { label: string; value: number }[] };
    const { top } = await ask<Summary>({ format: "summary" });
    expect(top.map(({ label, value }) => ({ name: label, count: value }))).toEqual(
      (await own()).map(({ name, count }) => ({ name, count })),
    );
  });

  it("compares the totals of two ranges", async () => {
    const [before, after] = [await own(HALVES[0]), await own(HALVES[1])];
    const countIn = (rows: Row[], name: unknown) => rows.find((row) => row.name === name)?.count;
    const { meta, rows } = await ask<{
      meta: Record<"current" | "previous", { rows: number; total: number }>;
      rows: Row[];
    }>({ range: HALVES[1], compare: { range: HALVES[0] }, format: "table" });

    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({
        current: countIn(after, row.label),
        previous: countIn(before, row.label),
      });
      expect(row).not.toHaveProperty("props");
    }
    const total = (side: Row[]) => side.reduce((sum, row) => sum + (row.count as number), 0);
    expect(meta.current).toMatchObject({ rows: 3, total: total(after) });
    expect(meta.previous).toMatchObject({ rows: 3, total: total(before) });
  });
});
