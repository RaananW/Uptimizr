import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// `server.json` is what the release publishes to the official MCP Registry
// (scripts/mcp-registry-publish.mjs). The registry rejects a listing whose name
// does not match the npm package's `mcpName`, so keep the two in step here.
// Its `version` fields are placeholders: the release overwrites them.

function readJson(relative: string): unknown {
  return JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
}

describe("server.json", () => {
  const manifest = readJson("../../package.json") as {
    name: string;
    mcpName: string;
  };
  const server = readJson("../../server.json") as {
    name?: unknown;
    packages?: { registryType?: unknown; identifier?: unknown }[];
  };

  it("names the server as package.json's mcpName", () => {
    expect(server.name).toBe(manifest.mcpName);
  });

  it("lists this npm package as its package", () => {
    expect(server.packages?.[0]).toMatchObject({
      registryType: "npm",
      identifier: "@uptimizr/mcp",
    });
    expect(manifest.name).toBe("@uptimizr/mcp");
  });
});
