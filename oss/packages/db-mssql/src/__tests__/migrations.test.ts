import { describe, expect, it } from "vitest";
import type { MssqlClient } from "../client.js";
import { MSSQL_MIGRATIONS, migrateMssql } from "../migrations.js";

/** Records each transaction as the list of statements it ran. */
function recorder({ indexExists = false, fail = "", locked = true } = {}) {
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
          if (sql.includes("sp_getapplock")) return [{ result: locked ? 0 : -1 }];
          return indexExists ? [{ found: 1 }] : [];
        },
      });
    },
  } as unknown as MssqlClient;
  return { client, transactions, log, onProgress: (line: string) => void log.push(line) };
}

const slow = MSSQL_MIGRATIONS.filter((m) => m.slowIndex);
const columns = MSSQL_MIGRATIONS.filter((m) => m.newColumn);
const quick = MSSQL_MIGRATIONS.filter((m) => !m.slowIndex && !m.newColumn);

describe("migrateMssql", () => {
  it("names the index that each separate migration builds", () => {
    expect(slow.map((m) => m.slowIndex)).toEqual(["node_samples_session_ts_idx"]);
    for (const { slowIndex, sql } of slow) expect(sql).toContain(slowIndex);
  });

  it("commits every other migration before it builds a slow index, each under the lock", async () => {
    const { client, transactions, log, onProgress } = recorder();
    await migrateMssql(client, { onProgress });

    expect(transactions).toHaveLength(4);
    for (const statements of transactions) {
      expect(statements[0]).toMatch(/sp_getapplock[^;]*@LockTimeout = 0;/);
    }
    const [first, second, ...rest] = transactions;
    for (const { id, sql } of quick) {
      expect(first, id).toContain(sql);
      expect(second, id).not.toContain(sql);
    }
    expect(first).not.toContain(slow[0]!.sql);
    expect(second).toContain(slow[0]!.sql);
    // So that no collector waits for more than one table at a time.
    expect(columns.map((m) => m.newColumn!.table)).toEqual(["events", "node_samples"]);
    columns.forEach(({ sql }, i) => {
      expect(transactions.filter((statements) => statements.includes(sql))).toEqual([rest[i]]);
    });
    expect(log).toEqual([
      expect.stringContaining("Building the index node_samples_session_ts_idx"),
      expect.stringMatching(/^Built the index node_samples_session_ts_idx in \d+ ms\.$/),
    ]);
  });

  it("runs no statement on the table and logs nothing when the index exists", async () => {
    const { client, transactions, log, onProgress } = recorder({ indexExists: true });
    await migrateMssql(client, { onProgress });
    for (const { sql } of [...slow, ...columns]) expect(transactions.flat()).not.toContain(sql);
    expect(log).toEqual([]);
  });

  it("says so when another instance holds the lock, and waits for it", async () => {
    const { client, transactions, log, onProgress } = recorder({
      indexExists: true,
      locked: false,
    });
    await migrateMssql(client, { onProgress });
    expect(log).toEqual(
      Array(4).fill(expect.stringContaining("Waiting up to two minutes for another instance")),
    );
    for (const statements of transactions) {
      expect(statements[1]).toMatch(/sp_getapplock[^;]*@LockTimeout = 120000;/);
      expect(statements[1]).toContain("IF @lock < 0 THROW");
    }
  });

  it("doesn't report a failed build as done", async () => {
    const { client, log, onProgress } = recorder({
      fail: "CREATE INDEX node_samples_session_ts_idx",
    });
    await expect(migrateMssql(client, { onProgress })).rejects.toThrow("build failed");
    expect(log).toHaveLength(1);
  });

  it.each([
    ["two minutes by default", {}, 120_000],
    ["the given time", { lockTimeoutMs: 5000 }, 5000],
  ])("limits the wait for a table to %s, and lifts the limit again", async (_, options, limit) => {
    const { client, transactions } = recorder();
    await migrateMssql(client, options);
    expect(transactions).toHaveLength(4);
    // A new column gets the time in short attempts instead.
    for (const [i, statements] of transactions.entries()) {
      expect(statements[1]).toBe(`SET LOCK_TIMEOUT ${i < 2 ? limit : 2000}`);
      expect(statements.at(-1)).toBe("SET LOCK_TIMEOUT -1");
    }
  });
});
