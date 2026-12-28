/**
 * Registry ↔ query-route contract (ADR 0051 §1, design sketch §A.3).
 *
 * The metric registry in `@uptimizr/metrics` claims an endpoint and a set of
 * filters for almost every aggregation. This suite proves those claims against
 * the routes the collector actually serves: it registers the real `queryRoutes`
 * plugin on a bare Fastify instance, collects each route's path and Zod
 * querystring through an `onRoute` hook, and compares both directions —
 *
 * - every registry `endpoint.path` exists, and its querystring keys are exactly
 *   the registry's `filters`;
 * - every read route the collector serves has a registry entry, except the few
 *   deliberately-unmetricated ones listed below.
 *
 * Both read plugins are registered: `queryRoutes` serves the aggregations and
 * `insightRoutes` the two derived insight metrics (ADR 0051 §4). The registry
 * does not distinguish where a route is *implemented*, so the contract has to be
 * checked against the whole read surface the collector mounts.
 *
 * It also holds every agent tool to its route's largest `limit`, because the tools
 * read theirs from the registry and a model believes what the schema says.
 *
 * No request is ever made, so no store is needed: the plugins are registered
 * with a stub and only their route tables are inspected.
 */

import { describe, expect, it, beforeAll } from "vitest";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { z } from "zod";
import { rawTools, readTools, writeTools, type ReadTool } from "@uptimizr/agent-core";
import { allMetrics, maxLimit, type MetricDefinition } from "@uptimizr/metrics";
import { metadataRoutes } from "../routes/metadata.js";
import { narrativeRoutes } from "../routes/narrative.js";
import { insightRoutes } from "../routes/insights.js";
import { panelRoutes } from "../routes/panels.js";
import { queryRoutes } from "../routes/query.js";
import type { CollectorConfig } from "../config.js";
import type { CollectorStore } from "../store.js";

interface RegisteredRoute {
  method: string;
  path: string;
  /** Querystring keys, or `null` when the route declares no querystring schema. */
  querystringKeys: readonly string[] | null;
  /** The querystring schema itself, or `null` when the route declares none. */
  querystring: z.ZodObject | null;
}

/**
 * Read routes that intentionally have **no** registry entry:
 * - the raw per-session event stream is gated by `ENABLE_RAW_SESSION_RETENTION`
 *   and is explicitly outside the aggregate-only agent surface (ADR 0003 /
 *   ADR 0051 §9);
 * - the scene-representation *listing* is a registry index, not a metric — the
 *   per-scene read (`scene_representation`) is the registered resource;
 * - `whoami` and `audit` describe the **calling key** and its activity, not the
 *   project's telemetry — they aggregate nothing and take no metric filters
 *   (ADR 0051 §5);
 * - the scene-region reads are spatial **vocabulary** (ADR 0051 §2): they return
 *   the named boxes a `region=` filter resolves against, and aggregate nothing.
 */
const ROUTES_WITHOUT_METRICS: readonly string[] = [
  "/api/v1/sessions/:id/events",
  "/api/v1/scene-representations",
  "/api/v1/whoami",
  "/api/v1/audit",
  "/api/v1/scene-regions",
  "/api/v1/scenes/:sceneId/regions",
];

function querystringOf(schema: unknown): z.ZodObject | null {
  const querystring = (schema as { querystring?: unknown } | undefined)?.querystring;
  if (querystring == null) return null;
  if (!(querystring instanceof z.ZodObject)) {
    throw new Error("query route querystring is not a ZodObject");
  }
  return querystring;
}

/** The largest number a `limit` schema accepts, on either side of the wire. */
function largestLimit(schema: z.ZodType): number | undefined {
  return z.toJSONSchema(schema, { io: "output" }).maximum;
}

/**
 * Boot the read-route plugins in-process and capture their route table. The
 * metadata and panel routes are not metrics; they are only in the table when
 * `metadata` asks for them, for the tools that read them.
 */
async function collectRoutes({ metadata = false } = {}): Promise<RegisteredRoute[]> {
  const routes: RegisteredRoute[] = [];
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.addHook("onRoute", (routeOptions) => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];
    const querystring = querystringOf(routeOptions.schema);
    for (const method of methods) {
      routes.push({
        method,
        path: routeOptions.url,
        querystringKeys: querystring && Object.keys(querystring.shape),
        querystring,
      });
    }
  });
  await app.register(queryRoutes, {
    store: {} as CollectorStore,
    config: {} as CollectorConfig,
  });
  // The session narrative is its own plugin (#314) but is still a registry
  // endpoint, so it belongs in the same contract check.
  await app.register(narrativeRoutes, {
    store: {} as CollectorStore,
    config: {} as CollectorConfig,
  });
  await app.register(insightRoutes, { store: {} as CollectorStore });
  if (metadata) {
    await app.register(metadataRoutes, { store: {} as CollectorStore });
    await app.register(panelRoutes, { store: {} as CollectorStore });
  }
  await app.ready();
  await app.close();
  return routes;
}

describe("metric registry ↔ collector query routes", () => {
  let routes: RegisteredRoute[];
  let getRoutes: Map<string, RegisteredRoute>;
  const metricsWithEndpoint: MetricDefinition[] = allMetrics().filter((m) => m.endpoint != null);

  beforeAll(async () => {
    routes = await collectRoutes();
    getRoutes = new Map(routes.filter((r) => r.method === "GET").map((r) => [r.path, r]));
  });

  it("registers a route for every registry endpoint", () => {
    const missing = metricsWithEndpoint
      .filter((metric) => !getRoutes.has(metric.endpoint!.path))
      .map((metric) => `${metric.id} -> ${metric.endpoint!.path}`);
    expect(missing, `registry endpoints with no collector route: ${missing.join(", ")}`).toEqual(
      [],
    );
  });

  it("has a registry entry for every read route it serves", () => {
    const claimed = new Set(metricsWithEndpoint.map((metric) => metric.endpoint!.path));
    const unclaimed = [...getRoutes.keys()]
      .filter((path) => !claimed.has(path) && !ROUTES_WITHOUT_METRICS.includes(path))
      .sort();
    expect(unclaimed, `query routes with no registry metric: ${unclaimed.join(", ")}`).toEqual([]);
  });

  it("serves every registry endpoint over GET only", () => {
    for (const metric of metricsWithEndpoint) {
      expect(metric.endpoint!.method, `${metric.id}`).toBe("GET");
    }
  });

  for (const metric of allMetrics().filter((m) => m.endpoint != null)) {
    it(`filters match the querystring of ${metric.id}`, async () => {
      const route = getRoutes.get(metric.endpoint!.path);
      expect(route, `no route for ${metric.endpoint!.path}`).toBeDefined();
      const actual = [...(route!.querystringKeys ?? [])].sort();
      const declared = [...metric.filters].sort();
      expect(actual, `${metric.id} (${metric.endpoint!.path})`).toEqual(declared);
    });
  }

  // The registry's `maxRows` is what clients size their `limit` by: the panel
  // catalog is tested against it in `@uptimizr/react`. A route that accepts less
  // answers those clients with a 400.
  // `insight_movers` is the one exception: its `limit` caps risers, fallers and
  // unmoved metrics separately, so `maxRows` is three times the largest `limit`.
  it("accepts a `limit` up to the registry's maxRows on every endpoint", () => {
    const refused = metricsWithEndpoint
      .filter((metric) => metric.filters.includes("limit") && metric.id !== "insight_movers")
      .filter((metric) => {
        const limit = getRoutes.get(metric.endpoint!.path)!.querystring!.shape.limit as z.ZodType;
        return !limit.safeParse(String(metric.limits.maxRows)).success;
      })
      .map((metric) => `${metric.id} (${metric.endpoint!.path}): ${metric.limits.maxRows}`);
    expect(refused, `routes capped below the registry: ${refused.join(", ")}`).toEqual([]);
  });

  it("declares each route's largest `limit` in the registry, no more and no less", () => {
    const limited = metricsWithEndpoint.filter((metric) => metric.filters.includes("limit"));
    expect(limited.length).toBeGreaterThan(0);
    const actual = limited.map((metric) => {
      const { path } = metric.endpoint!;
      return [metric.id, largestLimit(getRoutes.get(path)!.querystring!.shape.limit as z.ZodType)];
    });
    expect(actual).toEqual(limited.map((metric) => [metric.id, maxLimit(metric)]));
  });

  // A tool that states too much sends a model into a 400; one that states too
  // little hides rows the route would return. The `query` tool is left out: its
  // schema *is* the route's, `queryV1Schema`, and it posts a body.
  it("gives every agent tool the largest `limit` its route accepts", async () => {
    const served = await collectRoutes({ metadata: true });
    const routeFor = (path: string): RegisteredRoute | undefined =>
      served.find(
        (route) =>
          route.method === "GET" &&
          new RegExp(`^${route.path.replace(/:[^/]+/g, "[^/]+")}$`).test(`/${path}`),
      );

    const paths = new Map<string, string>();
    const args = { sessionId: "s", sceneId: "s" };
    for (const tool of [...readTools, ...rawTools] as ReadTool[]) {
      if ("limit" in tool.inputSchema && tool.name !== "query") {
        paths.set(tool.name, tool.buildRequest(args).path);
      }
    }
    for (const tool of writeTools.filter((candidate) => "limit" in candidate.inputSchema)) {
      await tool.execute(
        {
          get: async (path: string) => {
            paths.set(tool.name, path.replace(/^\//, ""));
            return [];
          },
        } as unknown as Parameters<typeof tool.execute>[0],
        {},
      );
    }
    // Every metric that takes a `limit`, and the four metadata lists.
    expect(paths.size).toBe(
      metricsWithEndpoint.filter((metric) => metric.filters.includes("limit")).length + 4,
    );

    const tools = [...readTools, ...rawTools, ...writeTools];
    const stated: Record<string, number | undefined> = {};
    const accepted: Record<string, number | undefined> = {};
    for (const [name, path] of paths) {
      const { limit } = tools.find((tool) => tool.name === name)!.inputSchema;
      stated[name] = largestLimit(limit as z.ZodType);
      accepted[name] = largestLimit(routeFor(path)?.querystring?.shape.limit as z.ZodType);
    }
    expect(stated).toEqual(accepted);
    expect(Object.values(stated)).not.toContain(undefined);
  });

  it("declares one pathParam per `:` segment of each endpoint", () => {
    for (const metric of metricsWithEndpoint) {
      const segments = metric.endpoint!.path.split("/").filter((s) => s.startsWith(":"));
      const declared = metric.endpoint!.pathParams ?? [];
      expect(declared.length, `${metric.id} (${metric.endpoint!.path})`).toBe(segments.length);
    }
  });
});
