/** What an MCP client reads when it asks the `query` tool to summarise a regrouped metric. */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createMcpServer } from "@uptimizr/mcp";
import { EVAL_RANGE } from "../fixtures.js";
import { startHarness, type EvalHarness } from "../harness.js";

let harness: EvalHarness;
let client: Client;

beforeAll(async () => {
  harness = await startHarness();
  client = new Client({ name: "regrouped-summary-test", version: "0.0.0" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(harness.rawClient, { capabilities: ["query"] });
  await Promise.all([client.connect(left), server.connect(right)]);
}, 60_000);

afterAll(() => harness?.close());

async function summary(dimensions: string[]) {
  const query = { v: 1, metric: "top_meshes", dimensions, range: EVAL_RANGE, format: "summary" };
  const result = await client.callTool({ name: "query", arguments: query });
  const text = (result.content as { text: string }[])[0]!.text;
  expect(result.isError, text).toBeFalsy();
  return JSON.parse(text) as { top: { label: string }[]; reading: string };
}

it("names the groups by the dimensions the agent asked for", async () => {
  const byOs = await summary(["device.os"]);
  expect(byOs.top.map((row) => row.label).sort()).toEqual(["", "Android", "iOS"]);
  expect(byOs.reading).toContain("(grouped by device.os)");

  const byBoth = await summary(["mesh", "device.os"]);
  const labels = byBoth.top.map((row) => row.label);
  expect(labels).toEqual(expect.arrayContaining(["statue · Android", "statue · iOS"]));
  expect(labels).toContain("box · (unattributed)");
});
