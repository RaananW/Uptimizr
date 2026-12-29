import { describe, expect, it } from "vitest";
import { z } from "zod";
import { allMetrics, getMetric, maxLimit, type MetricDefinition } from "@uptimizr/metrics";
import {
  DEFAULT_TOOL_FORMAT,
  describeMetric,
  metricToTool,
  registryToTools,
} from "../registryTools.js";

const tools = registryToTools();
const byName = (name: string) => {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`tool ${name} not found`);
  return tool;
};

describe("registryToTools", () => {
  it("generates exactly one tool per registry metric that has an endpoint", () => {
    const withEndpoint = allMetrics().filter((m) => m.endpoint);
    expect(tools).toHaveLength(withEndpoint.length);
    expect(tools.map((t) => t.name)).toEqual(withEndpoint.map((m) => m.id));
  });

  it("covers the whole collector read surface — 76 tools, uniquely named", () => {
    // The ordinary `query` surface plus the one `query:raw` metric
    // (`session_narrative`). `registryToTools` is capability-blind; `tools.ts`
    // is what splits them into `readTools` and `rawTools`.
    expect(tools).toHaveLength(76);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
    for (const tool of tools) expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("skips the two rollups that have no route, so no tool can 404", () => {
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("events_daily");
    expect(names).not.toContain("perf_daily");
  });

  it("exposes the metrics agents could not see before", () => {
    const names = tools.map((t) => t.name);
    for (const metric of [
      "dead_clicks",
      "rage_clicks",
      "jank_rate",
      "perf_by_device",
      "scene_coverage",
      "mesh_blind_spots",
      "scene_retention",
      "variant_leaderboard",
      "load_bounce_funnel",
    ]) {
      expect(names).toContain(metric);
    }
  });

  it("only targets read (api/v1/...) paths and never collect/mutation endpoints", () => {
    for (const tool of tools) {
      const { path } = tool.buildRequest({ sessionId: "s", sceneId: "lobby" });
      expect(path.startsWith("api/v1/")).toBe(true);
      expect(path).not.toContain("collect");
      expect(path).not.toContain(":");
    }
  });

  it("bounds limit by what the metric's own route accepts, not by a shared maximum", () => {
    const max = (name: string): number | undefined =>
      z.toJSONSchema(byName(name).inputSchema.limit as z.ZodType).maximum;
    expect(max("top_meshes")).toBe(1000);
    // Three times `limit` rows can come back: risers, fallers and unmoved.
    expect(max("insight_movers")).toBe(50);
    expect(max("insight_scene_health")).toBe(10);
    expect(max("custom_event_vocabulary")).toBe(200);
    expect(max("variant_leaderboard")).toBe(500);
    expect(max("position_heatmap")).toBe(10_000);
    // One row whatever `limit` says, so its route takes any value up to 1,000.
    expect(max("perf_summary")).toBe(1000);
    for (const tool of tools) {
      const metric = getMetric(tool.name) as MetricDefinition;
      expect("limit" in tool.inputSchema, tool.name).toBe(maxLimit(metric) != null);
    }
  });

  it("says how to keep the answer small where a metric can return thousands of rows", () => {
    const warned: string[] = [];
    for (const tool of tools) {
      const { limit, format } = tool.inputSchema as Record<string, z.ZodType | undefined>;
      if (limit == null) continue;
      if (tool.name === "insight_movers") {
        expect(limit.description).toMatch(/^Maximum rows per group: .*Default 10 each\.$/);
        continue;
      }
      const { defaultLimit } = getMetric(tool.name)!.limits;
      // The number that really applies, or that the argument does nothing.
      expect(limit.description?.split(" This metric can")[0], tool.name).toBe(
        defaultLimit == null
          ? "Has no effect: this metric always returns all its rows."
          : `Maximum rows to return. Default ${defaultLimit}.`,
      );
      if (!limit.description?.includes("format=summary")) continue;
      warned.push(tool.name);
      // Never advice the tool can't take.
      expect(format?.safeParse("summary").success, tool.name).toBe(true);
    }
    expect(warned.sort()).toEqual([
      "aggregate_paths",
      "error_heatmap",
      "mesh_reachability",
      "mesh_trend",
      "perf_heatmap",
      "position_heatmap",
      "scene_coverage",
      "scene_retention",
      "session_trajectory",
    ]);
  });

  it("carries the registry title and composed prose", () => {
    const metric = getMetric("dead_clicks") as MetricDefinition;
    const tool = byName("dead_clicks");
    expect(tool.title).toBe(metric.title);
    expect(tool.description).toContain(metric.description);
    expect(tool.description).toContain(metric.interpretation);
    for (const caveat of metric.caveats) expect(tool.description).toContain(caveat);
  });

  it("gives every tool an output schema derived from the registry row", () => {
    for (const tool of tools) {
      expect(tool.outputSchema, tool.name).toBeDefined();
      // One object schema per tool: what an MCP output schema has to be.
      expect(z.toJSONSchema(tool.outputSchema!).type, tool.name).toBe("object");
    }
    const schema = byName("top_meshes").outputSchema!;
    expect(schema.parse({ rows: [{ mesh: "buy", count: 12 }] })).toEqual({
      rows: [{ mesh: "buy", count: 12 }],
    });
    // Registry row schemas are strict `z.number()` (ADR 0051 §2): the collector
    // coerces at the store edge, so the advertised schema describes the API, not
    // a dialect's wire format. An old collector's string is repaired before it
    // gets here (`repairAnswer`), never by the schema.
    expect(schema.safeParse({ rows: [{ mesh: "buy", count: "12" }] }).success).toBe(false);
  });

  it("keeps unknown columns rather than silently dropping them", () => {
    const parsed = byName("world_heatmap_stats").outputSchema!.parse({
      rows: [{ cells: 3, hits: 9, cellSize: 0.5 }],
    });
    expect(parsed).toEqual({ rows: [{ cells: 3, hits: 9, cellSize: 0.5 }] });
  });

  it("accepts variant rows from a collector that predates its test (#365)", () => {
    const outputSchema = byName("variant_leaderboard").outputSchema!;
    const old = { variant: "red", views: 3, sessions: 2, conversions: 1, avg_dwell_ms: 40 };
    expect(outputSchema.parse({ rows: [old] })).toEqual({ rows: [old] });
    const counts = {
      started_sessions: 60,
      started_conversions: 28,
      rest_sessions: 55,
      rest_conversions: 15,
    };
    const judged = { ...old, ...counts, p: 0.02, ci95: [0.01, 0.2] };
    expect(outputSchema.parse({ rows: [judged] })).toEqual({ rows: [judged] });
    // Only those: a row without its first-release columns is still refused.
    expect(outputSchema.safeParse({ rows: [{ variant: "red" }] }).success).toBe(false);
  });

  it("says so when an older collector ignored testVariants (#365)", () => {
    const { checkAnswer, buildRequest } = byName("variant_leaderboard");
    const args = { testVariants: '["red","blue"]', conversion: '{"type":"custom"}' };
    expect(buildRequest(args).params.testVariants).toBe(args.testVariants);
    const old = { variant: "red", views: 3, sessions: 2, conversions: 1, avg_dwell_ms: 40 };
    for (const answer of [[old], { meta: {}, rows: [old] }]) {
      expect(() => checkAnswer!(args, answer)).toThrow(/too old.*not "no difference"/);
      // Nobody asked for the test.
      expect(() => checkAnswer!({}, answer)).not.toThrow();
    }
    // A current collector sends the column, with or without a result.
    expect(() => checkAnswer!(args, { rows: [{ ...old, p: null }] })).not.toThrow();
    expect(() => checkAnswer!(args, { rows: [] })).not.toThrow();
    // The summary never has it.
    expect(() => checkAnswer!(args, { kind: "ranked", top: [] })).toThrow(/`table` or `full`/);
    expect(byName("top_meshes").checkAnswer).toBeUndefined();
  });

  it("omits undefined params and forwards provided ones", () => {
    const { path, params } = byName("pointer_heatmap").buildRequest({ bins: 50, scene: "lobby" });
    expect(path).toBe("api/v1/heatmaps/pointer");
    expect(params.bins).toBe(50);
    expect(params.scene).toBe("lobby");
    expect(params.since).toBeUndefined();
    expect(params.source).toBeUndefined();
  });

  it("substitutes and encodes path parameters", () => {
    expect(byName("session_meta").buildRequest({ sessionId: "a/b c" }).path).toBe(
      "api/v1/sessions/a%2Fb%20c/meta",
    );
    expect(byName("scene_representation").buildRequest({ sceneId: "lob by" }).path).toBe(
      "api/v1/scenes/lob%20by/representation",
    );
    const trajectory = byName("session_trajectory").buildRequest({ sessionId: "s1", limit: 10 });
    expect(trajectory.path).toBe("api/v1/sessions/s1/trajectory");
    expect(trajectory.params.limit).toBe(10);
  });

  it("requires the parameters the collector requires, and nothing else", () => {
    const required = (name: string) =>
      Object.entries(byName(name).inputSchema)
        .filter(([, field]) => !(field instanceof z.ZodOptional))
        .map(([key]) => key);
    expect(required("funnel")).toEqual(["steps"]);
    expect(required("mesh_uv_heatmap")).toEqual(["mesh"]);
    expect(required("session_meta")).toEqual(["sessionId"]);
    expect(required("scene_representation")).toEqual(["sceneId"]);
    expect(required("top_meshes")).toEqual([]);
  });

  it("says that region takes a registered id, and that an id needs a scene", () => {
    const withRegion = tools.filter((tool) => "region" in tool.inputSchema);
    expect(withRegion.map((tool) => tool.name)).toContain("aggregate_paths");
    for (const tool of withRegion) {
      const { description } = tool.inputSchema.region as z.ZodType;
      expect(description, tool.name).toContain("or the id of a registered scene region");
      expect(description, tool.name).toContain("also needs `scene`");
      // Advice the tool can take.
      expect("scene" in tool.inputSchema, tool.name).toBe(true);
    }
  });

  it("sends the boolean flow-link toggle as the collector's string enum", () => {
    const { params } = byName("flow_links").buildRequest({ groupByOrigin: true });
    expect(params.groupByOrigin).toBe("true");
  });

  it("validates arguments against the generated input schema", () => {
    const schema = z.object(byName("rage_clicks").inputSchema);
    expect(schema.safeParse({ minRepeats: 1 }).success).toBe(false);
    expect(schema.safeParse({ minRepeats: 3 }).success).toBe(true);
    expect(z.object(byName("funnel").inputSchema).safeParse({}).success).toBe(false);
  });

  it("is pure: the same registry always yields the same catalog", () => {
    const again = registryToTools();
    expect(again.map((t) => t.name)).toEqual(tools.map((t) => t.name));
  });
});

describe("metricToTool", () => {
  it("returns undefined for a metric with no collector endpoint", () => {
    const metric = getMetric("events_daily") as MetricDefinition;
    expect(metricToTool(metric)).toBeUndefined();
  });

  it("rejects an endpoint whose declared path params do not match the path", () => {
    const metric = getMetric("session_meta") as MetricDefinition;
    const broken = { ...metric, endpoint: { ...metric.endpoint!, pathParams: [] } };
    expect(() => metricToTool(broken as MetricDefinition)).toThrow(/path parameter/);
  });
});

describe("describeMetric", () => {
  it("reads as prose an agent can act on", () => {
    const metric = getMetric("jank_rate") as MetricDefinition;
    const text = describeMetric(metric);
    expect(text).toContain("How to read it:");
    expect(text).toContain("Caveats:");
    expect(text.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(metric.caveats.length);
  });
});

describe("result envelopes", () => {
  const meta = {
    metric: "top_meshes",
    range: { since: 1, until: 2 },
    filters: { scene: "lobby" },
    sampleSize: { sessions: null, events: 18 },
    rows: 1,
    truncated: false,
    limits: { maxRows: 1000, maxSummaryRows: 10 },
  };
  const rows = [{ mesh: "buy", count: 12 }];

  it("advertises all three envelopes for a tool that honours format", () => {
    // #350: the tool used to advertise `{ rows }` only, so an MCP client
    // rejected the `table` and `summary` results the guides tell agents to ask
    // for. All three now validate against the one advertised schema.
    const schema = byName("top_meshes").outputSchema!;
    expect(schema.parse({ rows })).toEqual({ rows });
    expect(schema.parse({ meta, rows })).toEqual({ meta, rows });
    const summary = {
      kind: "ranked",
      metric: "top_meshes",
      range: { since: 1, until: 2 },
      filters: {},
      sampleSize: { sessions: null, events: 18 },
      total: 18,
      measure: { column: "count", unit: "count", additive: true },
      top: [{ label: "buy", value: 12, share: 0.667 }],
      rest: { rows: 1, value: 6, share: 0.333 },
      reading: "Most-interacted meshes: buy leads on count with 12 (66.7% of 18).",
      caveats: [],
    };
    expect(schema.parse(summary)).toMatchObject({ kind: "ranked" });
  });

  it("leaves a resource read's schema at the rows envelope it shipped with", () => {
    // `session_meta` and `scene_representation` declare no `format`: a stored
    // record has nothing to summarise, so their schema must not widen.
    const schema = byName("session_meta").outputSchema!;
    expect(Object.keys(z.toJSONSchema(schema).properties ?? {})).toEqual(["rows"]);
  });

  it("asks for the table envelope by default and lets a caller choose another", () => {
    expect(byName("top_meshes").buildRequest({}).params.format).toBe(DEFAULT_TOOL_FORMAT);
    expect(byName("top_meshes").buildRequest({ format: "summary" }).params.format).toBe("summary");
    expect(byName("top_meshes").buildRequest({ format: "full" }).params.format).toBe("full");
  });

  it("never sends format to an endpoint that does not accept it", () => {
    expect(byName("session_meta").buildRequest({ sessionId: "s1" }).params.format).toBeUndefined();
    expect(
      byName("scene_representation").buildRequest({ sceneId: "lobby" }).params.format,
    ).toBeUndefined();
  });
});
