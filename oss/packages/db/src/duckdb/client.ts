/**
 * DuckDB client — the OSS single-file store (ADR 0020).
 *
 * DuckDB is in-process and ACID, but a single connection is *not* safe for
 * concurrent statements. The client therefore owns two connections to one
 * instance and runs each one's operations one at a time, through a promise chain:
 *
 * - the **main** connection takes every write and the small metadata reads
 *   (`run`, `all`, `exclusive`), so there is still a single writer;
 * - the **read** connection takes the analytics queries and session reads
 *   (`read`), so ingest never waits for a dashboard (ADR 0062).
 *
 * DuckDB gives each statement a consistent snapshot of committed data, so a read
 * that starts after a write was awaited sees it.
 *
 * Values returned by the Neo client are post-processed by {@link convertValue}
 * into plain JS so the rest of the codebase never sees DuckDB value wrappers.
 */

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";

/** A row of already-converted, plain-JS values. */
export type DuckdbRow = Record<string, unknown>;

export interface DuckdbClient {
  /** Run a statement, ignoring any result set. */
  run(sql: string, params?: Record<string, unknown>): Promise<void>;
  /** Run a query and return all rows as plain JS objects. */
  all<T = DuckdbRow>(sql: string, params?: Record<string, unknown>): Promise<T[]>;
  /**
   * Like `all`, on the read connection: it doesn't wait for writes, and writes
   * don't wait for it. For `SELECT`s only, so that writes keep a single queue.
   */
  read<T = DuckdbRow>(sql: string, params?: Record<string, unknown>): Promise<T[]>;
  /**
   * Acquire exclusive access to the main connection for a unit of work (e.g. a
   * bulk append). No other write runs until `fn` settles; a `read` may, and sees
   * only what is committed.
   */
  exclusive<T>(fn: (con: DuckDBConnection) => Promise<T>): Promise<T>;
  /** Finish what is queued, then close both connections and release the instance. */
  close(): Promise<void>;
}

/**
 * Convert a single DuckDB Neo value into a plain JS value:
 * - `bigint` (from BIGINT/COUNT) → `number`
 * - list values (`{ items: [...] }`) → arrays (recursively converted)
 * - timestamp/date values → naive-UTC string via `toString()`
 * - everything else (string/number/boolean/null) passes through unchanged.
 */
export function convertValue(value: unknown): unknown {
  if (typeof value === "bigint") return Number(value);
  if (value == null || typeof value !== "object") return value;
  // DuckDBListValue exposes `.items`; arrays already plain.
  if (Array.isArray(value)) return value.map(convertValue);
  const obj = value as Record<string, unknown>;
  if (Array.isArray(obj.items)) return (obj.items as unknown[]).map(convertValue);
  // DuckDBTimestampValue (`micros`) / DuckDBDateValue (`days`) → naive-UTC text.
  if ("micros" in obj || "days" in obj) return String(value);
  return value;
}

function convertRow(row: DuckdbRow): DuckdbRow {
  const out: DuckdbRow = {};
  for (const key of Object.keys(row)) out[key] = convertValue(row[key]);
  return out;
}

/** Run operations one at a time, in order. One that rejects doesn't stop the next. */
function createQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (fn) => {
    const result = tail.then(fn, fn);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

async function readAll<T>(
  connection: DuckDBConnection,
  sql: string,
  params?: Record<string, unknown>,
): Promise<T[]> {
  const reader = params
    ? await connection.runAndReadAll(sql, params as Record<string, never>)
    : await connection.runAndReadAll(sql);
  return reader.getRowObjects().map(convertRow) as T[];
}

/** Open the connections of a client, or close the instance if that fails: it locks the file. */
async function openConnections(instance: DuckDBInstance) {
  const opened: DuckDBConnection[] = [];
  try {
    const connection = await instance.connect();
    opened.push(connection);
    // `now()` in a `TIMESTAMP` column is stored in the session's time zone, by default
    // the host's, and every reader takes it as UTC. `GLOBAL` covers both connections.
    // Don't pass it to `create`: DuckDB applies options before it loads its built-in ICU,
    // so it would download another copy, and fail to open without a network.
    await connection.run("SET GLOBAL TimeZone = 'UTC'");
    const readConnection = await instance.connect();
    return { connection, readConnection };
  } catch (error) {
    for (const resource of [...opened, instance]) {
      try {
        resource.closeSync();
      } catch {
        // The error that made opening fail says more, and the rest still has to be closed.
      }
    }
    throw error;
  }
}

/** Open (or create) a DuckDB store at `path`. Use `":memory:"` for tests. */
export async function createDuckdbClient(path: string): Promise<DuckdbClient> {
  // DuckDB opens/creates the file but not its parent directory; ensure it
  // exists first so a fresh checkout (e.g. ./data/uptimizr.duckdb) doesn't fail
  // with ENOENT. Skip for the in-memory store, which has no filesystem path.
  if (path !== ":memory:") {
    await mkdir(dirname(path), { recursive: true });
  }
  const instance = await DuckDBInstance.create(path);
  const { connection, readConnection } = await openConnections(instance);
  const enqueue = createQueue();
  const enqueueRead = createQueue();

  return {
    run(sql, params) {
      return enqueue(async () => {
        if (params) await connection.run(sql, params as Record<string, never>);
        else await connection.run(sql);
      });
    },
    all<T = DuckdbRow>(sql: string, params?: Record<string, unknown>) {
      return enqueue(() => readAll<T>(connection, sql, params));
    },
    read<T = DuckdbRow>(sql: string, params?: Record<string, unknown>) {
      return enqueueRead(() => readAll<T>(readConnection, sql, params));
    },
    exclusive<T>(fn: (con: DuckDBConnection) => Promise<T>) {
      return enqueue(() => fn(connection));
    },
    close() {
      return enqueue(async () => {
        await enqueueRead(async () => readConnection.closeSync());
        connection.closeSync();
        // Closing the connections alone leaves the instance holding the database
        // file. POSIX tolerates reopening it anyway; Windows keeps an exclusive
        // lock, so the next `createDuckdbClient(path)` on the same file fails.
        instance.closeSync();
      });
    },
  };
}
