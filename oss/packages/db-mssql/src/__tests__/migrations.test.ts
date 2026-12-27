import { describe, expect, it } from "vitest";
import type { MssqlClient } from "../client.js";
import { MSSQL_MIGRATIONS, migrateMssql } from "../migrations.js";

/** Records each transaction as the list of statements it ran. */
function recorder({ indexExists = false, fail = "" } = {}) {
  const transactions: string[][] = [];
  const log: string[] = [];
  const client = {
    async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const statements: string[] = [];
      transactions.push(statements);
      return fn({
        command: async (sql: string) => {
          statements.push(sql);
          if (fail && sql.includes(fail)) throw new Error("build failed");
        },
        query: async (sql: string) => {
          statements.push(sql);
          return indexExists ? [{ found: 1 }] : [];
        },
      });
    },
  } as unknown as MssqlClient;
  return { client, transactions, log, onProgress: (line: string) => void log.push(line) };
}

const slow = MSSQL_MIGRATIONS.filter((m) => m.slowIndex);
const quick = MSSQL_MIGRATIONS.filter((m) => !m.slowIndex);

describe("migrateMssql", () => {
  it("names the index that each separate migration builds", () => {
    expect(slow.map((m) => m.slowIndex)).toEqual(["node_samples_session_ts_idx"]);
    for (const { slowIndex, sql } of slow) expect(sql).toContain(slowIndex);
  });

  it("commits every other migration before it builds a slow index, each under the lock", async () => {
    const { client, transactions, log, onProgress } = recorder();
    await migrateMssql(client, { onProgress });

    expect(transactions).toHaveLength(2);
    for (const statements of transactions) expect(statements[0]).toContain("sp_getapplock");
    const [first, second] = transactions;
    for (const { id, sql } of quick) {
      expect(first, id).toContain(sql);
      expect(second, id).not.toContain(sql);
    }
    expect(first).not.toContain(slow[0]!.sql);
    expect(second).toContain(slow[0]!.sql);
    expect(log).toEqual([
      expect.stringContaining("Building the index node_samples_session_ts_idx"),
      expect.stringMatching(/^Built the index node_samples_session_ts_idx in \d+ ms\.$/),
    ]);
  });

  it("runs no statement on the table and logs nothing when the index exists", async () => {
    const { client, transactions, log, onProgress } = recorder({ indexExists: true });
    await migrateMssql(client, { onProgress });
    expect(transactions.flat()).not.toContain(slow[0]!.sql);
    expect(log).toEqual([]);
  });

  it("doesn't report a failed build as done", async () => {
    const { client, log, onProgress } = recorder({
      fail: "CREATE INDEX node_samples_session_ts_idx",
    });
    await expect(migrateMssql(client, { onProgress })).rejects.toThrow("build failed");
    expect(log).toHaveLength(1);
  });

  it("limits the wait for a table, and lifts the limit again even after a failure", async () => {
    const { client, transactions } = recorder({ fail: "CREATE INDEX node_samples_session_ts_idx" });
    await expect(migrateMssql(client, { lockTimeoutMs: 5000 })).rejects.toThrow("build failed");
    for (const statements of transactions) {
      expect(statements[1]).toBe("SET LOCK_TIMEOUT 5000");
      expect(statements.at(-1)).toBe("SET LOCK_TIMEOUT -1");
    }
  });
});
