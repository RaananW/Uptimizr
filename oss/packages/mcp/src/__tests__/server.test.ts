/**
 * End-to-end MCP protocol test: a real `Client` and the real `createMcpServer`
 * joined by the SDK's in-memory transport pair, with a stub collector standing
 * in for the HTTP layer. It exercises what an MCP client actually sees —
 * `tools/list` (now the whole generated catalog, ADR 0051 §1) and `tools/call`
 * with the registry-derived `outputSchema`, whose `structuredContent` the SDK
 * validates for us before it ever reaches the client.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CollectorClient, QueryParams } from "@uptimizr/agent-core";
import {
  NON_REGISTRY_READ_TOOLS,
  QUERY_TOOL_NAME,
  rawTools,
  readTools,
} from "@uptimizr/agent-core";
import { allMetrics, type MetricDefinition } from "@uptimizr/metrics";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMcpServer } from "../server.js";
import { CAPABILITIES_URI } from "../resources.js";
import { version } from "../version.js";

/** What the stub collector was asked for, so a test can assert the mapping. */
interface Recorded {
  path: string;
  params: QueryParams;
}

let requests: Recorded[] = [];
let respond: (path: string) => unknown = () => [];
let client: Client;
/** The catalog as the client sees it, listed once per test (see `beforeEach`). */
let listed: Awaited<ReturnType<Client["listTools"]>>["tools"] = [];

const stubCollector: CollectorClient = {
  async get(path, params = {}) {
    requests.push({ path, params });
    return respond(path);
  },
};

// One client, one server, for the whole file. The server is stateless between
// calls — the stub collector is what a test steers — and connecting is cheap
// next to `tools/list`, which converts 69 tools' Zod schemas to JSON Schema and
// is by far the most expensive thing here.
beforeAll(async () => {
  client = new Client({ name: "test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    client.connect(clientTransport),
    createMcpServer(stubCollector).connect(serverTransport),
  ]);
  // Listing first is what a real client does, and it is what arms the SDK
  // client's strict (Ajv) validation of `structuredContent` against each tool's
  // advertised output schema — so every `tools/call` below is checked twice.
  listed = (await client.listTools()).tools;
}, 60_000);

beforeEach(() => {
  requests = [];
  respond = () => [];
});

afterAll(async () => {
  await client?.close();
});

describe("initialize", () => {
  it("identifies the server with its real package version", () => {
    expect(client.getServerVersion()).toMatchObject({ name: "uptimizr-mcp", version });
    expect(version).not.toBe("unknown");
  });
});

describe("tools/list", () => {
  it("advertises every generated tool with an input and an output schema", () => {
    const tools = listed;
    expect(tools).toHaveLength(readTools.length);
    expect(tools.length).toBeGreaterThanOrEqual(69);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe("object");
      // MCP output schemas must be objects — the SDK drops anything else, so a
      // union of the three envelopes is advertised in its merged object form.
      expect(tool.outputSchema?.type, tool.name).toBe("object");
      const properties = Object.keys(tool.outputSchema?.properties ?? {});
      expect(tool.description).toContain("Caveats:");
      if (tool.name === QUERY_TOOL_NAME) {
        // The query DSL tool is not a registry metric, and its shape is chosen
        // by its `format`, so it advertises a single `result` key (ADR 0051 §3).
        expect(properties, tool.name).toEqual(["result"]);
        continue;
      }
      if (NOT_METRICS.has(tool.name)) {
        // Collector reads that are configuration rather than measurements have
        // no registry entry to check against (#311); they return `{ rows }`
        // and take no `format`.
        expect(properties, tool.name).toEqual(["rows"]);
        continue;
      }
      expect(properties, tool.name).toContain("rows");
      const metric = metricOf(tool.name);
      if (metric.filters.includes("format")) {
        // Every envelope the tool can answer with is described (#350).
        expect(properties, tool.name).toEqual(expect.arrayContaining(["meta", "kind", "reading"]));
      } else {
        // A resource read takes no `format`, so its schema is unchanged.
        expect(properties, tool.name).toEqual(["rows"]);
      }
    }
  });

  it("includes the metrics agents could not reach before the registry", () => {
    const names = listed.map((t) => t.name);
    for (const name of [
      "dead_clicks",
      "rage_clicks",
      "perf_by_device",
      "jank_rate",
      "scene_coverage",
      "variant_leaderboard",
    ]) {
      expect(names).toContain(name);
    }
  });
});

describe("tools/call", () => {
  it("returns structured rows and the JSON text for a legacy tool", async () => {
    respond = () => [{ mesh: "buy", count: 12 }];
    const result = await client.callTool({
      name: "top_meshes",
      arguments: { since: 1, limit: 5 },
    });
    // `format` defaults to `table` in the tool schema (#336) and travels
    // explicitly on the wire, so the collector default stays `full`.
    expect(requests).toEqual([
      {
        path: "api/v1/meshes/top",
        params: {
          since: 1,
          until: undefined,
          bins: undefined,
          limit: 5,
          session: undefined,
          format: "table",
        },
      },
    ]);
    expect(result.structuredContent).toEqual({ rows: [{ mesh: "buy", count: 12 }] });
    expect((result.content as { text: string }[])[0]?.text).toBe('[{"mesh":"buy","count":12}]');
  });

  // A collector whose store sends 64-bit integers as strings (#338). Each answer is
  // read twice: as it should be, and with every number in it as a string.
  const quoted = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value), (_, v: unknown) => (typeof v === "number" ? String(v) : v));
  const range = { since: 1, until: 2 };
  const sampleSize = { sessions: null, events: 12 };
  const rows = [{ mesh: "42", count: 12 }];
  const meta = {
    metric: "top_meshes",
    range,
    filters: {},
    sampleSize,
    rows: 1,
    truncated: false,
    limits: { maxRows: 1000, maxSummaryRows: 10 },
  };
  const summary = {
    kind: "ranked",
    metric: "top_meshes",
    range,
    filters: {},
    sampleSize,
    total: 12,
    measure: { column: "count", unit: "count", additive: true },
    top: [{ label: "42", value: 12, share: 1, drill: { mesh: "42" } }],
    rest: { rows: 0, value: 0, share: 0 },
    reading: "42 leads.",
    caveats: [],
  };
  const side = { range, segment: {}, rows: 1, total: 12, sampleSize };
  const comparison = {
    meta: {
      metric: "top_meshes",
      basis: "range",
      keys: ["mesh"],
      measure: summary.measure,
      current: side,
      previous: side,
      rows: 1,
      truncated: false,
      caveats: [],
    },
    rows: [
      { key: { mesh: "42" }, label: "42", current: 12, previous: 10, delta: 2, deltaPct: 0.2 },
    ],
  };
  const compare = { range };

  it.each([
    ["top_meshes", { format: "full" }, rows],
    ["top_meshes", { format: "table" }, { meta, rows }],
    ["top_meshes", { format: "table" }, rows],
    ["top_meshes", { format: "summary" }, summary],
    ["query", { v: 1, metric: "top_meshes", range, format: "full" }, rows],
    ["query", { v: 1, metric: "top_meshes", range }, { meta, rows }],
    ["query", { v: 1, metric: "top_meshes", range, format: "summary" }, summary],
    ["query", { v: 1, metric: "top_meshes", range, compare }, comparison],
    ["query", { v: 1, metric: "top_meshes", range, compare, format: "full" }, comparison.rows],
  ])("repairs string-encoded numbers from an old collector: %s %o", async (name, args, answer) => {
    respond = () => answer;
    const expected = await client.callTool({ name, arguments: args });
    expect(expected.isError, JSON.stringify(expected.content)).toBeFalsy();
    respond = () => quoted(answer);
    expect(await client.callTool({ name, arguments: args })).toEqual(expected);
  });

  it("still reports a value that is no number, by its column", async () => {
    for (const count of ["many", "", "9007199254740993"]) {
      respond = () => [{ mesh: "buy", count }];
      const result = await client.callTool({ name: "top_meshes", arguments: {} });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0]?.text).toContain("rows[0].count");
    }
  });

  it("fails when an older collector ignored testVariants (#365)", async () => {
    // It drops the parameter it doesn't know and answers with rows, not an error.
    respond = () => [{ variant: "red", views: 3, sessions: 2, conversions: 1, avg_dwell_ms: 40 }];
    const conversion = '{"type":"custom","name":"order"}';
    const call = (args: Record<string, unknown>) =>
      client.callTool({ name: "variant_leaderboard", arguments: { conversion, ...args } });
    const result = await call({ testVariants: '["red","blue"]', format: "full" });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toContain("too old");
    expect((await call({ format: "full" })).isError).toBeFalsy();
  });

  it("accepts a null measure — an aggregate over a range with no samples", async () => {
    respond = () => [{ samples: 0, avg_fps: null, min_fps: null, p50_fps: null }];
    const result = await client.callTool({ name: "perf_summary", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      rows: [{ samples: 0, avg_fps: null, min_fps: null, p50_fps: null }],
    });
  });

  it("passes through a column the route adds on top of the aggregation", async () => {
    respond = () => ({ cellSize: 0.5, cells: 3, hits: 9 });
    const result = await client.callTool({ name: "world_heatmap_stats", arguments: {} });
    expect(result.structuredContent).toEqual({ rows: [{ cellSize: 0.5, cells: 3, hits: 9 }] });
  });

  it("serves a newly generated tool", async () => {
    respond = () => [{ total_clicks: 10, dead_clicks: 4 }];
    const result = await client.callTool({ name: "dead_clicks", arguments: { scene: "lobby" } });
    expect(requests[0]?.path).toBe("api/v1/clicks/dead");
    expect(requests[0]?.params.scene).toBe("lobby");
    expect((result.structuredContent as { rows: unknown[] }).rows).toHaveLength(1);
  });

  it("wraps a single-object result in the same rows envelope", async () => {
    respond = () => ({ sessionId: "s1", startedAt: "2026-09-16 10:00:00.000" });
    const result = await client.callTool({
      name: "session_meta",
      arguments: { sessionId: "s1" },
    });
    expect(requests[0]?.path).toBe("api/v1/sessions/s1/meta");
    expect(result.structuredContent).toEqual({
      rows: [{ sessionId: "s1", startedAt: "2026-09-16 10:00:00.000" }],
    });
  });

  it("rejects arguments the generated input schema does not allow", async () => {
    const result = await client.callTool({ name: "rage_clicks", arguments: { minRepeats: 1 } });
    expect(result.isError).toBe(true);
  });

  it("reports a collector failure as a tool error, not a protocol error", async () => {
    respond = () => {
      throw new Error("collector unavailable");
    };
    const result = await client.callTool({ name: "list_scenes", arguments: {} });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toContain("collector unavailable");
  });
});

// ---------------------------------------------------------------------------
// Result envelopes (#350 / #336)
// ---------------------------------------------------------------------------

const METRICS = new Map<string, MetricDefinition>(allMetrics().map((m) => [m.id, m]));

/** Tool names that are deliberately not registry metrics (#303, #311). */
const NOT_METRICS = new Set([QUERY_TOOL_NAME, ...NON_REGISTRY_READ_TOOLS.map((tool) => tool.name)]);

function metricOf(name: string): MetricDefinition {
  const metric = METRICS.get(name);
  if (!metric) throw new Error(`no registry metric for tool '${name}'`);
  return metric;
}

/**
 * The arguments a tool declares **required** — the two the collector requires in
 * its querystring, plus the two path parameters. Everything else is optional, so
 * a call can be made with nothing but the format under test.
 */
const REQUIRED_ARGS: Readonly<Record<string, Record<string, unknown>>> = {
  funnel: { steps: '[{"type":"scene_change","to":"lobby"}]' },
  mesh_uv_heatmap: { mesh: "box" },
  session_meta: { sessionId: "s1" },
  session_trajectory: { sessionId: "s4" },
  scene_representation: { sceneId: "lobby" },
  // An insight is computed *over* another metric, so its subject is required
  // (ADR 0051 §4).
  insight_baseline: { metric: "perf_summary" },
};

/**
 * One row of a metric with every column `null`. The generated row schema makes
 * every column nullable (an aggregate over an empty window really does project
 * SQL `NULL`), so this is a valid row for *every* metric in the registry — which
 * is what lets one loop check all 69 row schemas against all three envelopes
 * without inventing 69 sets of plausible values.
 */
function nullRow(metric: MetricDefinition): Record<string, unknown> {
  return Object.fromEntries(Object.keys(metric.row.shape).map((column) => [column, null]));
}

/** What the collector answers with for `format=table`. */
function tableEnvelope(metric: MetricDefinition, rows: readonly unknown[]): unknown {
  // Not `metric.limits` itself: the collector sends these two and keeps `maxLimit`,
  // which bounds a request rather than describing an answer.
  const { maxRows, maxSummaryRows } = metric.limits;
  return {
    meta: {
      metric: metric.id,
      range: { since: 1, until: 2 },
      filters: { since: 1, until: 2 },
      sampleSize: { sessions: null, events: 3 },
      rows: rows.length,
      truncated: false,
      limits: { maxRows, maxSummaryRows },
    },
    rows,
  };
}

/** What the collector answers with for `format=summary` (the `ranked` grain). */
function summaryEnvelope(metric: MetricDefinition): unknown {
  return {
    kind: "ranked",
    metric: metric.id,
    range: { since: 1, until: 2 },
    filters: { since: 1, until: 2 },
    sampleSize: { sessions: null, events: 3 },
    total: 3,
    measure: { column: "count", unit: "count", additive: true },
    confidence: { kind: "wilson", level: 0.95, note: "95% Wilson interval." },
    top: [
      {
        label: "buy",
        value: 2,
        share: 0.666,
        shareInterval: { low: 0.2, high: 0.94 },
        drill: { mesh: "buy" },
      },
    ],
    rest: { rows: 1, value: 1, share: 0.333 },
    reading: `${metric.title}: buy leads with 2 (66.6% of 3).`,
    caveats: metric.caveats,
  };
}

describe("result envelopes", () => {
  it("accepts all three formats for every generated tool", async () => {
    for (const tool of readTools) {
      // Two tools are not registry metrics: the query DSL, which wraps every
      // envelope in its own `{ result }` key (ADR 0051 §3) and has its own test
      // below, and the non-metric collector reads of #311, which take no
      // `format` at all.
      if (NOT_METRICS.has(tool.name)) continue;
      const metric = metricOf(tool.name);
      const args = { ...(REQUIRED_ARGS[tool.name] ?? {}) };
      const row = nullRow(metric);

      respond = () => [row];
      const full = await client.callTool({
        name: tool.name,
        arguments: { ...args, format: "full" },
      });
      expect(full.isError, `${tool.name} format=full`).toBeFalsy();
      expect(full.structuredContent, tool.name).toEqual({ rows: [row] });

      // The two resource reads declare no `format` — the argument is rejected
      // by the input schema rather than silently ignored.
      if (!metric.filters.includes("format")) continue;

      respond = () => tableEnvelope(metric, [row]);
      const table = await client.callTool({
        name: tool.name,
        arguments: { ...args, format: "table" },
      });
      expect(table.isError, `${tool.name} format=table`).toBeFalsy();
      expect(table.structuredContent, tool.name).toEqual(tableEnvelope(metric, [row]));

      respond = () => summaryEnvelope(metric);
      const summary = await client.callTool({
        name: tool.name,
        arguments: { ...args, format: "summary" },
      });
      expect(summary.isError, `${tool.name} format=summary`).toBeFalsy();
      expect((summary.structuredContent as { kind: string }).kind, tool.name).toBe("ranked");
      expect((summary.structuredContent as { reading: string }).reading, tool.name).toContain(
        metric.title,
      );
    }
  }, 120_000);

  it("wraps every envelope the query DSL tool can answer with in `result`", async () => {
    const metric = metricOf("top_meshes");
    const row = nullRow(metric);
    const query = { v: 1, metric: "top_meshes", range: { since: 1, until: 2 } };

    for (const payload of [[row], tableEnvelope(metric, [row]), summaryEnvelope(metric)]) {
      respond = () => payload;
      const result = await client.callTool({ name: QUERY_TOOL_NAME, arguments: query });
      expect(result.isError, JSON.stringify(payload).slice(0, 40)).toBeFalsy();
      expect(result.structuredContent).toEqual({ result: payload });
    }
  }, 30_000);

  it("defaults to the table envelope when the caller omits format (#336)", async () => {
    const metric = metricOf("top_meshes");
    respond = () => tableEnvelope(metric, [{ mesh: "buy", count: 12 }]);
    const result = await client.callTool({ name: "top_meshes", arguments: {} });
    expect(requests[0]?.params.format).toBe("table");
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { meta: { rows: number }; rows: unknown[] };
    expect(structured.meta.rows).toBe(1);
    expect(structured.rows).toEqual([{ mesh: "buy", count: 12 }]);
  });

  it("keeps the summary digest whole rather than stripping it to rows", async () => {
    // The regression #350 reported: the tool advertised `{ rows }` only, so the
    // SDK rejected the summary envelope with -32602 before a client ever saw it.
    const metric = metricOf("top_meshes");
    respond = () => summaryEnvelope(metric);
    const result = await client.callTool({
      name: "top_meshes",
      arguments: { format: "summary" },
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      kind: string;
      top: { label: string }[];
      reading: string;
    };
    expect(structured.kind).toBe("ranked");
    expect(structured.top[0]?.label).toBe("buy");
    expect(structured.reading).toContain("buy leads");
  });

  it("still wraps rows from an older collector that ignores format", async () => {
    // A published client pointed at a collector from before ADR 0051 §2 asks for
    // `table` and gets the bare rows back. That is not an envelope, so it is
    // reported as `{ rows }` — the tool keeps working instead of failing output
    // validation on a payload the collector never promised.
    respond = () => [{ mesh: "buy", count: 12 }];
    const result = await client.callTool({ name: "top_meshes", arguments: { format: "table" } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ rows: [{ mesh: "buy", count: 12 }] });
  });

  it("rejects a malformed envelope instead of passing it off as a result", async () => {
    // `meta.rows` is the row count, not the rows; a collector that sends the
    // wrong shape is reported by name rather than silently accepted.
    respond = () => ({ meta: { metric: "top_meshes", rows: "many" }, rows: [] });
    const result = await client.callTool({ name: "top_meshes", arguments: { format: "table" } });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toContain("meta");
  });
});

/**
 * The `capabilities` option (#313) carries the API key's capability set from the
 * collector-hosted Streamable HTTP transport into the shared server factory, so
 * one session's surface can be shaped by what its key may actually do. The stdio
 * entry point omits it and must be unaffected.
 */
describe("createMcpServer options", () => {
  async function connectWith(options?: Parameters<typeof createMcpServer>[1]): Promise<Client> {
    const paired = new Client({ name: "options-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      paired.connect(clientTransport),
      createMcpServer(stubCollector, options).connect(serverTransport),
    ]);
    return paired;
  }

  it("registers the same catalog with or without a capability set", async () => {
    const withOption = await connectWith({ capabilities: ["query"] });
    const withoutOption = await connectWith();
    const listed = (await withOption.listTools()).tools.map((tool) => tool.name).sort();
    expect(listed).toEqual((await withoutOption.listTools()).tools.map((t) => t.name).sort());
    expect(listed).toHaveLength(readTools.length);
    await withOption.close();
    await withoutOption.close();
  }, 30_000);

  it("names the granted capabilities in the server instructions", async () => {
    const reader = await connectWith({ capabilities: ["query"] });
    expect(reader.getInstructions()).toContain("query");
    expect(reader.getInstructions()).not.toContain("annotate");
    await reader.close();

    const writer = await connectWith({ capabilities: ["query", "annotate"] });
    expect(writer.getInstructions()).toContain("annotate");
    await writer.close();
  }, 30_000);

  it("leaves the stdio server's initialize result untouched when omitted", async () => {
    const plain = await connectWith();
    expect(plain.getInstructions()).toBeUndefined();
    await plain.close();
  }, 30_000);
});

describe("capability-gated tools (#314, ADR 0051 §7)", () => {
  /** Connect a fresh client to a server built for the given key capabilities. */
  async function listFor(capabilities?: readonly string[]): Promise<string[]> {
    const scoped = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      scoped.connect(clientTransport),
      createMcpServer(stubCollector, capabilities ? { capabilities } : {}).connect(serverTransport),
    ]);
    try {
      return (await scoped.listTools()).tools.map((tool) => tool.name);
    } finally {
      await scoped.close();
    }
  }

  it("hides session_narrative from a query-only key", async () => {
    const names = await listFor(["query"]);
    expect(names).not.toContain("session_narrative");
    expect(names).toHaveLength(readTools.length);
  }, 30_000);

  it("hides it when the caller did not look the key up at all", async () => {
    // The safe default: no capability information means the `query` surface.
    expect(await listFor()).not.toContain("session_narrative");
  }, 30_000);

  it("registers it for a key holding query:raw", async () => {
    const names = await listFor(["query", "query:raw"]);
    expect(names).toContain("session_narrative");
    expect(names).toHaveLength(readTools.length + rawTools.length);
  }, 30_000);

  it("calls the narrative endpoint when the tool is registered", async () => {
    const scoped = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      scoped.connect(clientTransport),
      createMcpServer(stubCollector, { capabilities: ["query", "query:raw"] }).connect(
        serverTransport,
      ),
    ]);
    respond = () => [
      { tMs: 0, kind: "scene", summary: 'Session started in scene "lobby".', refs: {} },
    ];
    try {
      await scoped.listTools();
      await scoped.callTool({
        name: "session_narrative",
        arguments: { sessionId: "s1", maxEntries: 50 },
      });
    } finally {
      await scoped.close();
    }
    const call = requests.at(-1)!;
    expect(call.path).toBe("api/v1/sessions/s1/narrative");
    expect(call.params).toMatchObject({ maxEntries: 50 });
  }, 30_000);

  it("scopes the capabilities resource to the same surface", async () => {
    const scoped = new Client({ name: "test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      scoped.connect(clientTransport),
      createMcpServer(stubCollector, { capabilities: ["query"] }).connect(serverTransport),
    ]);
    try {
      const resource = await scoped.readResource({ uri: CAPABILITIES_URI });
      const descriptor = JSON.parse((resource.contents[0] as { text: string }).text) as {
        tools: { name: string }[];
      };
      expect(descriptor.tools.map((tool) => tool.name)).not.toContain("session_narrative");
    } finally {
      await scoped.close();
    }
  }, 30_000);
});
