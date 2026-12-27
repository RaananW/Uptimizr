import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  label: "agent",
  capabilities: ["query"],
  rateLimit: null,
  createdAt: new Date(Date.UTC(2024, 5, 16)),
  revokedAt: null,
};

/** What `revoke-key` says when the store answers without having revoked the key. */
describe("cmdRevokeKey", () => {
  const close = vi.fn(async () => {});
  const printed: string[] = [];

  const storeReturning = (result: ApiKeyRecord | null) =>
    vi.mocked(openCliStore).mockResolvedValue({
      listApiKeys: async () => [KEY],
      revokeApiKey: async () => result,
      close,
    } as Partial<CliStore> as CliStore);

  beforeEach(() => {
    printed.length = 0;
    close.mockClear();
    vi.spyOn(console, "error").mockImplementation((line: string) => void printed.push(line));
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      printed.push(String(line));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["no record", null],
    ["a record without a revocation time", KEY],
  ])("fails without claiming success when the store returns %s", async (_case, result) => {
    storeReturning(result);
    await expect(cmdRevokeKey([KEY.id])).rejects.toThrow("API key key_1 was not revoked");
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/^Store: /);
    expect(close).toHaveBeenCalledOnce();
  });

  it("reports success when the store returns a revocation time", async () => {
    storeReturning({ ...KEY, revokedAt: new Date(Date.UTC(2024, 5, 17)) });
    await cmdRevokeKey([KEY.id]);
    expect(printed.join("\n")).toContain("✓ API key key_1 (agent) is revoked");
  });
});
