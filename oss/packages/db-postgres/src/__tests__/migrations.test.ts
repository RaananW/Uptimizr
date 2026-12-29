import { describe, expect, it } from "vitest";
import type { PostgresClient } from "../client.js";
import { POSTGRES_MIGRATIONS, migratePostgres } from "../migrations.js";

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
          return sql.includes("lock") ? [{ locked }] : [{ found: indexExists }];
        },
      });
    },
  } as unknown as PostgresClient;
  return { client, transactions, log, onProgress: (line: string) => void log.push(line) };
}

const SETTINGS = { url: "postgres://unused", schema: "public", poolMax: 1 };
const slow = POSTGRES_MIGRATIONS.filter((m) => m.slowIndex);
const columns = POSTGRES_MIGRATIONS.filter((m) => m.newColumn);
const quick = POSTGRES_MIGRATIONS.filter((m) => !m.slowIndex && !m.newColumn);

describe("migratePostgres", () => {
  it("names the index that each separate migration builds", () => {
    expect(slow.map((m) => m.slowIndex)).toEqual(["node_samples_session_ts_idx"]);
    for (const { slowIndex, sql } of slow) expect(sql).toContain(slowIndex);
  });

  it("commits every other migration before it builds a slow index, each under the lock", async () => {
    const { client, transactions, log, onProgress } = recorder();
    await migratePostgres(client, SETTINGS, { onProgress });

    expect(transactions).toHaveLength(4);
    for (const statements of transactions) {
      expect(statements[0]).toBe("SET LOCAL statement_timeout = 0");
      expect(statements[1]).toContain("pg_try_advisory_xact_lock");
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
    await migratePostgres(client, SETTINGS, { onProgress });
    for (const { sql } of [...slow, ...columns]) expect(transactions.flat()).not.toContain(sql);
    expect(log).toEqual([]);
  });

  it("says so when another instance holds the lock, and waits for it", async () => {
    const { client, transactions, log, onProgress } = recorder({
      indexExists: true,
      locked: false,
    });
    await migratePostgres(client, SETTINGS, { onProgress });
    expect(log).toEqual(Array(4).fill(expect.stringContaining("Waiting for another instance")));
    for (const statements of transactions) {
      expect(statements[2]).toContain("SELECT pg_advisory_xact_lock");
    }
  });

  it("doesn't report a failed build as done", async () => {
    const { client, log, onProgress } = recorder({
      fail: "CREATE INDEX IF NOT EXISTS node_samples_session_ts_idx",
    });
    await expect(migratePostgres(client, SETTINGS, { onProgress })).rejects.toThrow("build failed");
    expect(log).toHaveLength(1);
  });
});
