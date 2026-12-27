import type * as DbMssql from "@uptimizr/db-mssql";
import type * as DbPostgres from "@uptimizr/db-postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openCliStore } from "../cliStore.js";
import { createMssqlStore } from "../mssqlStore.js";
import { createPostgresStore } from "../postgresStore.js";

// No database here: each migration only reports a line, as a long index build does.
type Options = { onProgress?: (message: string) => void } | undefined;

vi.mock("@uptimizr/db-postgres", async (original) => ({
  ...(await original<typeof DbPostgres>()),
  createPostgresClient: () => ({ close: () => Promise.resolve() }),
  migratePostgres: (_client: unknown, _settings: unknown, options: Options) => {
    options?.onProgress?.("Building the index");
    return Promise.resolve();
  },
}));

vi.mock("@uptimizr/db-mssql", async (original) => ({
  ...(await original<typeof DbMssql>()),
  createMssqlClient: () => ({ close: () => Promise.resolve() }),
  ensureMssqlDatabase: () => Promise.resolve(),
  migrateMssql: (_client: unknown, options: Options) => {
    options?.onProgress?.("Building the index");
    return Promise.resolve();
  },
}));

afterEach(() => vi.restoreAllMocks());

describe("a long migration", () => {
  it.each([
    ["the Postgres store", createPostgresStore],
    ["the SQL Server store", createMssqlStore],
    ["the CLI on Postgres", () => openCliStore({ COLLECTOR_STORE: "postgres" })],
    ["the CLI on SQL Server", () => openCliStore({ COLLECTOR_STORE: "mssql" })],
  ])("is reported on stderr by %s", async (_what, open) => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = await open();
    expect(stderr).toHaveBeenCalledWith("Building the index");
    await store.close();
  });
});
