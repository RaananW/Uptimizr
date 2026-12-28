/**
 * An agent client against a collector whose store sends numbers as strings (#338).
 *
 * The real collector answers every tool over the fixtures, once as it is and once
 * with every number in the answer turned into a string. Through the MCP server both
 * have to give the same result.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rawTools, readTools, type CollectorClient } from "@uptimizr/agent-core";
import { createMcpServer } from "@uptimizr/mcp";
import { EVAL_RANGE } from "../fixtures.js";
import { startHarness, type EvalHarness } from "../harness.js";
import { REQUIRED_TOOL_ARGS } from "../toolArgs.js";

let harness: EvalHarness;
let current: Client;
let old: Client;

/**
 * Numbers the registry doesn't declare, so they stay as they come: what repeats the
 * request, the cell size the collector worked out, and stored JSON documents.
 */
const UNDECLARED = new Set(["filters", "drillQuery", "cellSize", "scene", "proxy"]);

/** What a bare call needs besides {@link REQUIRED_TOOL_ARGS}. */
const MORE_ARGS: Record<string, Record<string, unknown>> = {
  insight_baseline: { metric: "top_meshes" },
  insight_anomalies: { metric: "top_meshes" },
  insight_significance: { metric: "top_meshes" },
  session_narrative: { sessionId: "s1" },
};

function quoted(value: unknown): unknown {
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(quoted);
  if (value == null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, UNDECLARED.has(key) ? item : quoted(item)]),
  );
}

async function connect(collector: CollectorClient): Promise<Client> {
  const client = new Client({ name: "old-collector-test", version: "0.0.0" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(collector, { capabilities: ["query", "query:raw"] });
  await Promise.all([client.connect(left), server.connect(right)]);
  return client;
}

beforeAll(async () => {
  harness = await startHarness();
  // Asked once for both: rows that tie may come back in another order the next time.
  const answers = new Map<string, Promise<unknown>>();
  const get: CollectorClient["get"] = (...request) => {
    const key = JSON.stringify(request);
    const answer = answers.get(key) ?? harness.rawClient.get(...request);
    answers.set(key, answer);
    return answer;
  };
  current = await connect({ get });
  old = await connect({ get: async (...request) => quoted(await get(...request)) });
});

afterAll(() => harness.close());

/** Call both; returns the good answer, or the message when the collector refused. */
async function expectSame(name: string, args: Record<string, unknown>): Promise<string> {
  const good = await current.callTool({ name, arguments: args });
  const repaired = await old.callTool({ name, arguments: args });
  expect(repaired, `${name} ${JSON.stringify(args)}`).toEqual(good);
  return good.isError ? (good.content as { text: string }[])[0]!.text : "";
}

describe("a collector that sends every number as a string", () => {
  // `list_subscriptions` reads configuration, which no store aggregates.
  const other = ["query", "list_subscriptions"];
  const tools = [...readTools, ...rawTools].filter((tool) => !other.includes(tool.name));

  it.each(tools.map((tool) => tool.name))("%s", async (name) => {
    const { inputSchema, buildRequest, repairAnswer } = tools.find((tool) => tool.name === name)!;
    // A narrative has no summary; it is one.
    const formats = name === "session_narrative" ? ["full", "table"] : ["full", "table", "summary"];
    for (const format of "format" in inputSchema ? formats : [undefined]) {
      const args = {
        ...("since" in inputSchema ? EVAL_RANGE : {}),
        ...REQUIRED_TOOL_ARGS[name],
        ...MORE_ARGS[name],
        ...(format && { format }),
      };
      expect(await expectSame(name, args)).toBe("");
      // What a current collector sends isn't touched, not even copied.
      const { path, params } = buildRequest(args);
      const answer = await harness.rawClient.get(path, params);
      expect(repairAnswer!(args, answer)).toBe(answer);
    }
  });

  it("the query tool, with every metric, format and comparison", async () => {
    const middle = (EVAL_RANGE.since + EVAL_RANGE.until) / 2;
    const compare = { range: { since: EVAL_RANGE.since, until: middle } };
    let answered = 0;
    for (const { name: metric } of tools) {
      for (const format of ["full", "table", "summary"] as const) {
        for (const extra of [{}, { compare }, ...(format === "full" ? [{ explain: true }] : [])]) {
          // Some metrics refuse some of these, and then both clients have to say so.
          const query = { v: 1, metric, range: EVAL_RANGE, format, ...extra };
          if ((await expectSame("query", query)) === "") answered += 1;
        }
      }
    }
    expect(answered).toBeGreaterThan(300);
  }, 60_000);
});
