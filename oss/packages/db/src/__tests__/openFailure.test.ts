import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDuckdbClient } from "../duckdb/client.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "uptimizr-open-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it.each([1, 2])("releases the file when opening connection %i fails", async (failing) => {
  const path = join(dir, "store.duckdb");
  const connect = DuckDBInstance.prototype.connect;
  let calls = 0;
  vi.spyOn(DuckDBInstance.prototype, "connect").mockImplementation(function (this: DuckDBInstance) {
    calls += 1;
    return calls === failing ? Promise.reject(new Error("no connection")) : connect.call(this);
  });
  const closeInstance = vi.spyOn(DuckDBInstance.prototype, "closeSync");
  const closeConnection = vi.spyOn(DuckDBConnection.prototype, "closeSync");

  await expect(createDuckdbClient(path)).rejects.toThrow("no connection");
  // Only Windows refuses to open a file that this process still holds, so check the calls too.
  expect(closeInstance).toHaveBeenCalledTimes(1);
  expect(closeConnection).toHaveBeenCalledTimes(failing - 1);

  const db = await createDuckdbClient(path);
  expect(await db.all("SELECT 1 AS n")).toEqual([{ n: 1 }]);
  await db.close();
});

it("releases the file when setting the time zone fails", async () => {
  const path = join(dir, "store.duckdb");
  const run = vi
    .spyOn(DuckDBConnection.prototype, "run")
    .mockRejectedValueOnce(new Error("no such zone"));
  const closeInstance = vi.spyOn(DuckDBInstance.prototype, "closeSync");
  const closeConnection = vi.spyOn(DuckDBConnection.prototype, "closeSync");

  await expect(createDuckdbClient(path)).rejects.toThrow("no such zone");
  expect(run).toHaveBeenCalledExactlyOnceWith("SET GLOBAL TimeZone = 'UTC'");
  expect(closeInstance).toHaveBeenCalledTimes(1);
  expect(closeConnection).toHaveBeenCalledTimes(1);

  const db = await createDuckdbClient(path);
  expect(await db.all("SELECT 1 AS n")).toEqual([{ n: 1 }]);
  await db.close();
});

it("reports the original error when closing fails too, and still closes the rest", async () => {
  const connect = DuckDBInstance.prototype.connect;
  vi.spyOn(DuckDBInstance.prototype, "connect")
    .mockImplementationOnce(function (this: DuckDBInstance) {
      return connect.call(this);
    })
    .mockRejectedValueOnce(new Error("no connection"));
  vi.spyOn(DuckDBConnection.prototype, "closeSync").mockImplementationOnce(() => {
    throw new Error("can't close");
  });
  const closeInstance = vi.spyOn(DuckDBInstance.prototype, "closeSync");

  await expect(createDuckdbClient(":memory:")).rejects.toThrow("no connection");
  expect(closeInstance).toHaveBeenCalledTimes(1);
});
