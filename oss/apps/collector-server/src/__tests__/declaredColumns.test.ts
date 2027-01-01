/**
 * The query endpoint answers with the columns a metric declares, whatever the store returns.
 *
 * Two collectors serve the same rows. The store of the second one adds columns to them that no
 * metric declares, as a custom store can. Both have to give the same answer.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ApiKeyCapability } from "@uptimizr/db";
import {
  DIMENSION_ROW_COLUMNS,
  allMetrics,
  dimensionColumn,
  genericDimensions,
  getMetric,
  requiredFilters,
  type DimensionId,
  type MetricDefinition,
} from "@uptimizr/metrics";
import { buildApp } from "../app.js";
import { keepDeclaredColumns } from "../declaredColumns.js";
import { createDuckdbStore } from "../duckdbStore.js";
import type { CollectorStore } from "../store.js";
import { TEST_CONFIG, requestUrl } from "./support/registryRequests.js";
import {
  VARIED_EVENTS,
  VARIED_PROJECT_ID,
  VARIED_RANGE,
  VARIED_SESSION_ID,
} from "./support/variedEvents.js";

type Row = Record<string, unknown>;

const EXTRA = "undeclared_column";
const MARK = "undeclared value";
const FORMATS = ["full", "table", "summary"] as const;
const HALF = (VARIED_RANGE.since + VARIED_RANGE.until) / 2;
const COMPARE = { range: { since: VARIED_RANGE.since, until: HALF } };
const REQUIRED_VALUES: Row = {
  session: VARIED_SESSION_ID,
  scene: "lobby",
  mesh: "door",
  steps: [{ type: "camera_sample" }, { type: "pointer_click" }],
};
const AGGREGATIONS = allMetrics().filter((metric) => metric.builder !== undefined);
const REGROUPED = AGGREGATIONS.flatMap((metric) =>
  genericDimensions(metric).map((dimension) => [metric.id, dimension, metric] as const),
);
/** Every column a dimension can be called, so the digests have something to pick up. */
const DIMENSION_COLUMNS = Object.values(DIMENSION_ROW_COLUMNS).flat();

/** The columns an answer may have: the metric's own, and those the query groups by. */
function declaredFor(metric: MetricDefinition, dimensions: unknown): Set<string> {
  return new Set([
    ...Object.keys(metric.row.shape),
    ...((dimensions ?? []) as DimensionId[]).map((dimension) => dimensionColumn(metric, dimension)),
  ]);
}

/** The rows with undeclared columns. Values differ per row, so they can also change an order. */
function widen(metric: MetricDefinition, dimensions: unknown, rows: readonly Row[]): Row[] {
  const declared = declaredFor(metric, dimensions);
  const columns = [EXTRA, ...DIMENSION_COLUMNS].filter((column) => !declared.has(column));
  return rows.map((row, index) => ({
    ...Object.fromEntries(columns.map((column) => [column, `${MARK} ${rows.length - index}`])),
    ...row,
    [`${EXTRA}_nested`]: { payload: [MARK] },
  }));
}

let plain: FastifyInstance;
let widened: FastifyInstance;
const logged: string[] = [];

beforeAll(async () => {
  const duckdb = await createDuckdbStore(":memory:");
  await duckdb.insertEvents(VARIED_EVENTS);
  // DuckDB doesn't promise an order between tied rows, so each query runs once for both.
  const answers = new Map<string, Promise<Row[]>>();
  const store: CollectorStore = {
    ...duckdb,
    runMetric: (projectId, metric, options) => {
      const key = JSON.stringify([projectId, metric, options]);
      const rows = answers.get(key) ?? duckdb.runMetric(projectId, metric, options);
      answers.set(key, rows);
      return rows;
    },
    resolveApiKey: async () => ({
      projectId: VARIED_PROJECT_ID,
      keyId: "key",
      capabilities: ["query"] as ApiKeyCapability[],
      label: null,
      rateLimit: null,
    }),
  };
  const config = { ...TEST_CONFIG, rateLimitMax: 1_000_000 };
  plain = await buildApp({ config, store });
  widened = await buildApp({
    config,
    store: {
      ...store,
      runMetric: async (projectId, metric, options) =>
        widen(
          getMetric(metric)!,
          options.dimensions,
          await store.runMetric(projectId, metric, options),
        ),
    },
    // Logger options pass through `buildApp` untouched.
    logger: {
      level: "warn",
      stream: { write: (line: string) => logged.push(line) },
    } as unknown as boolean,
  });
});

afterAll(async () => {
  await plain?.close();
  await widened?.close();
});

function query(metric: MetricDefinition, extra: Row = {}): Row {
  const filters = Object.fromEntries(
    requiredFilters(metric).map((filter) => [filter, REQUIRED_VALUES[filter]]),
  );
  return { v: 1, metric: metric.id, range: VARIED_RANGE, filters, ...extra };
}

/** The answer over both transports, which have to agree. */
async function ask(app: FastifyInstance, body: Row): Promise<string> {
  const headers = { "x-api-key": "key" };
  const posted = await app.inject({
    method: "POST",
    url: "/api/v1/query",
    headers,
    payload: body,
  });
  const got = await app.inject({
    url: `/api/v1/query?q=${encodeURIComponent(JSON.stringify(body))}`,
    headers,
  });
  expect(posted.statusCode, posted.body).toBe(200);
  expect(got.body).toBe(posted.body);
  return posted.body;
}

async function expectSameAnswer(body: Row): Promise<void> {
  const answer = await ask(widened, body);
  expect(answer).not.toContain(EXTRA);
  expect(answer).not.toContain(MARK);
  expect(answer).toBe(await ask(plain, body));
}

describe("the query endpoint leaves out the columns a metric doesn't declare", () => {
  describe.each(FORMATS)("format=%s", (format) => {
    it.each(AGGREGATIONS.map((metric) => [metric.id, metric] as const))("%s", async (_, metric) => {
      await expectSameAnswer(query(metric, { format }));
    });

    it.each(AGGREGATIONS.map((metric) => [metric.id, metric] as const))(
      "%s, compared with another range",
      async (_, metric) => {
        const range = { since: HALF, until: VARIED_RANGE.until };
        await expectSameAnswer(query(metric, { format, range, compare: COMPARE }));
      },
    );

    it.each(REGROUPED)("%s by %s", async (_, dimension, metric) => {
      await expectSameAnswer(query(metric, { format, dimensions: [dimension] }));
      await expectSameAnswer(query(metric, { format, dimensions: [dimension], compare: COMPARE }));
    });
  });

  it("before it orders the rows, so an undeclared column can't decide between ties", async () => {
    const order = { by: "count", dir: "desc" };
    await expectSameAnswer(query(getMetric("mesh_sources")!, { format: "full", order }));
  });

  it("and keeps the columns a regrouped query adds", async () => {
    const dimensions = ["device.os", "scene"];
    const body = query(getMetric("top_meshes")!, { format: "full", dimensions });
    const rows = JSON.parse(await ask(widened, body)) as Row[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(["count", "os", "scene_id"]);
  });

  it("and logs their names once per metric, without values", async () => {
    await ask(widened, query(getMetric("top_meshes")!));
    await ask(widened, query(getMetric("top_meshes")!));
    const lines = logged.filter((line) => line.includes('"top_meshes"'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      metric: "top_meshes",
      columns: expect.arrayContaining([EXTRA, `${EXTRA}_nested`]) as unknown,
    });
    expect(logged.join("")).not.toContain(MARK);
  });
});

describe("a metric's own endpoint leaves them out too", () => {
  // One metric per shape of answer: ranked, series, clusters and a single record.
  it.each(["top_meshes", "timeseries", "pointer_heatmap", "perf_summary"])("%s", async (id) => {
    const metric = getMetric(id as MetricDefinition["id"])!;
    const duckdb = await createDuckdbStore(":memory:");
    await duckdb.insertEvents(VARIED_EVENTS);
    const store = new Proxy(duckdb, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (property === "resolveApiKey") {
          return async () => ({
            projectId: VARIED_PROJECT_ID,
            keyId: "key",
            capabilities: ["query"],
            label: null,
            rateLimit: null,
          });
        }
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          const result = (await (value as (...a: unknown[]) => unknown).apply(
            target,
            args,
          )) as Row[];
          return Array.isArray(result) ? widen(metric, undefined, result) : result;
        };
      },
    });
    const app = await buildApp({ config: TEST_CONFIG, store });
    for (const format of FORMATS) {
      const { since, until } = VARIED_RANGE;
      const url = requestUrl(metric, { since: String(since), until: String(until), format });
      const res = await app.inject({ url, headers: { "x-api-key": "key" } });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body.length).toBeGreaterThan(2);
      expect(res.body).not.toContain(EXTRA);
      expect(res.body).not.toContain(MARK);
    }
    await app.close();
  });
});

describe("keepDeclaredColumns", () => {
  const columns = new Set(["mesh", "count"]);

  it("returns the same array when there is nothing to leave out", () => {
    const rows = [{ mesh: "door", count: 1 }, { mesh: "lamp" }];
    expect(keepDeclaredColumns(rows, columns)).toEqual({ rows, dropped: [] });
    expect(keepDeclaredColumns(rows, columns).rows).toBe(rows);
  });

  it("finds a column that only a later row has, and changes no input", () => {
    const rows = [
      { mesh: "door", count: 1 },
      { mesh: "lamp", secret: 1, count: 2 },
    ];
    const kept = keepDeclaredColumns(rows, columns);
    expect(kept).toEqual({
      rows: [
        { mesh: "door", count: 1 },
        { mesh: "lamp", count: 2 },
      ],
      dropped: ["secret"],
    });
    expect(kept.rows[0]).toBe(rows[0]);
    expect(rows[1]).toHaveProperty("secret");
  });
});
