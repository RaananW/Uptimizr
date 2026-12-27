import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiKeyRecord } from "@uptimizr/db";
import type * as CliStoreModule from "../cliStore.js";
import { openCliStore, type CliStore } from "../cliStore.js";
import { cmdRevokeKey } from "../keyCommands.js";

vi.mock("../cliStore.js", async (original) => ({
  ...(await original<typeof CliStoreModule>()),
  openCliStore: vi.fn(),
}));

const KEY: ApiKeyRecord = {
  id: "key_1",
  projectId: "p1",
  keyPrefix: "utk_abcd",
  label: null,
  capabilities: ["query"],
  rateLimit: null,
  createdAt: new Date(Date.UTC(2024, 5, 16)),
  revokedAt: null,
};

/** Running collectors remember a valid key for a few seconds (ADR 0062). */
describe("revoke-key next to a running collector", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const revoke = async (kind: string): Promise<string> => {
    vi.stubEnv("COLLECTOR_STORE", kind);
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.mocked(openCliStore).mockResolvedValue({
      listApiKeys: async () => [KEY],
      revokeApiKey: async () => ({ ...KEY, revokedAt: new Date() }),
      close: async () => {},
    } as Partial<CliStore> as CliStore);
    await cmdRevokeKey([KEY.id]);
    return printed.mock.calls.flat().join("\n");
  };

  it("says how long the key may still be accepted", async () => {
    expect(await revoke("postgres")).toContain("may still accept it for up to 5 seconds");
  });

  it("doesn't on DuckDB, where the collector has to be stopped", async () => {
    const output = await revoke("duckdb");
    expect(output).toContain("is revoked");
    expect(output).not.toContain("seconds");
  });
});
