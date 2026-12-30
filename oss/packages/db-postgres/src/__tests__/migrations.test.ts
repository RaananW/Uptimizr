import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PostgresClient } from "../client.js";
import { POSTGRES_MIGRATIONS, migratePostgres, pendingStatements } from "../migrations.js";

/** Records each transaction as the list of statements it ran. */
function recorder({ existing = [] as string[], fail = "", locked = true } = {}) {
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
          return sql.includes("lock") ? [{ locked }] : existing.map((name) => ({ name }));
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
const NOTHING = new Set<string>();
/** The statements of a migration on an empty database. */
const all = (sql: string) => pendingStatements(sql, NOTHING);
/** Every index, view and column that a migration adds. */
const ADDED = POSTGRES_MIGRATIONS.flatMap(({ sql }) => [
  ...[...sql.matchAll(/CREATE OR REPLACE VIEW (\w+)/g)].map((m) => m[1]!),
  ...[...sql.matchAll(/CREATE INDEX IF NOT EXISTS (\w+)/g)].map((m) => m[1]!),
  ...[...sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/g)].map(
    (m) => `${m[1]}.${m[2]}`,
  ),
]);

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
      expect(statements[1]).toBe("SET LOCAL lock_timeout = 0");
      expect(statements[2]).toContain("pg_try_advisory_xact_lock");
    }
    const [first, second, ...rest] = transactions;
    for (const { id, sql } of quick) {
      for (const statement of all(sql)) {
        expect(first, id).toContain(statement);
        expect(second, id).not.toContain(statement);
      }
    }
    const [build] = all(slow[0]!.sql);
    expect(first).not.toContain(build);
    expect(second).toContain(build);
    // So that no collector waits for more than one table at a time.
    expect(columns.map((m) => m.newColumn!.table)).toEqual(["events", "node_samples"]);
    columns.forEach(({ sql }, i) => {
      const [add] = all(sql);
      expect(transactions.filter((statements) => statements.includes(add!))).toEqual([rest[i]]);
    });
    expect(log).toEqual([
      expect.stringContaining("Building the index node_samples_session_ts_idx"),
      expect.stringMatching(/^Built the index node_samples_session_ts_idx in \d+ ms\.$/),
    ]);
  });

  it("runs no statement that locks a table or view when the schema is up to date, and logs nothing", async () => {
    // `IF NOT EXISTS` doesn't help: Postgres takes the lock before it looks. During a
    // `pg_dump`, one waits for the dump and the others keep every collector from writing.
    const { client, transactions, log, onProgress } = recorder({ existing: ADDED });
    await migratePostgres(client, SETTINGS, { onProgress });
    expect(ADDED.length).toBeGreaterThan(10);
    expect(transactions.flat().filter((sql) => /\b(INDEX|ALTER|VIEW)\b/.test(sql))).toEqual([]);
    expect(log).toEqual([]);
  });

  it("runs only what is missing of a migration", () => {
    const sql =
      "ALTER TABLE t ADD COLUMN IF NOT EXISTS a text; CREATE INDEX IF NOT EXISTS i ON t (a);";
    expect(pendingStatements(sql, new Set(["t.a"]))).toEqual([
      "CREATE INDEX IF NOT EXISTS i ON t (a)",
    ]);
    expect(pendingStatements(sql, new Set(["i", "other.a"]))).toEqual([
      "ALTER TABLE t ADD COLUMN IF NOT EXISTS a text",
    ]);
  });

  it("changes no view under its old name", () => {
    // A view that exists is skipped, so a change would never reach an existing database. If
    // this fails, restore the old definition and create the new one under a new name.
    const views = POSTGRES_MIGRATIONS.flatMap(({ sql }) => all(sql))
      .filter((statement) => /\bVIEW\b/.test(statement))
      .map((statement) => [
        /^CREATE OR REPLACE VIEW (\w+)/.exec(statement)?.[1],
        createHash("sha256").update(statement.replace(/\s+/g, " ")).digest("hex").slice(0, 12),
      ]);
    expect(views).toEqual([
      ["perf_daily", "39096a27e6a1"],
      ["events_daily", "b6e03e28fdb3"],
    ]);
  });

  it("says so when another instance holds the lock, and waits for it", async () => {
    const { client, transactions, log, onProgress } = recorder({
      existing: ADDED,
      locked: false,
    });
    await migratePostgres(client, SETTINGS, { onProgress });
    expect(log).toEqual(Array(4).fill(expect.stringContaining("Waiting for another instance")));
    for (const statements of transactions) {
      expect(statements[3]).toContain("SELECT pg_advisory_xact_lock");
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
