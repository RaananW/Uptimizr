import { randomBytes } from "node:crypto";
import { readDbSettings } from "@uptimizr/db";
import { createClickhouseClient, type ClickhouseClient } from "../client.js";
import { assertSafeIdentifier, migrateClickhouse } from "../migrations.js";

const SETTINGS = readDbSettings().clickhouse;

/**
 * Probe the server's `/ping` so the live suites can skip when it is unreachable
 * (default `pnpm test` / CI must stay Docker-free).
 *
 * Set `CLICKHOUSE_PARITY_REQUIRED=1` (the "Store parity (ClickHouse)" CI job
 * does) to turn an unreachable server into a hard failure instead of a skip, so
 * an outage of the service container can never pass as a green run.
 */
export async function clickhouseReachable(): Promise<boolean> {
  let reason: unknown;
  try {
    const res = await fetch(`${SETTINGS.url.replace(/\/$/, "")}/ping`, {
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) return true;
    reason = new Error(`HTTP ${res.status}`);
  } catch (error) {
    reason = error;
  }
  if (process.env.CLICKHOUSE_PARITY_REQUIRED) {
    throw new Error(
      `CLICKHOUSE_PARITY_REQUIRED is set but ClickHouse is unreachable at ${SETTINGS.url}`,
      { cause: reason },
    );
  }
  return false;
}

/**
 * Name of the throwaway database for one suite. It is unique per run, so that runs which
 * share a server never drop each other's tables. It holds the start time (UTC) and the
 * process id, to tell what a killed run left behind (see the contributing guide).
 *
 * `CLICKHOUSE_TEST_DATABASE` replaces the unique part. Runs with the same value do collide.
 */
export function testDatabaseName(suite: string): string {
  const started = new Date().toISOString().slice(0, 16).replace(/\D/g, "");
  const unique = `uptimizr_run_${started}_${process.pid}_${randomBytes(4).toString("hex")}`;
  return `${process.env.CLICKHOUSE_TEST_DATABASE || unique}_${suite}_test`;
}

/** Drop `database` over a connection to `default`, which works even if it was never created. */
async function dropDatabase(database: string): Promise<void> {
  const admin = createClickhouseClient({ ...SETTINGS, database: "default" });
  try {
    await admin.command(`DROP DATABASE IF EXISTS ${assertSafeIdentifier(database)}`);
  } finally {
    await admin.close();
  }
}

/**
 * Create a throwaway database with the store's tables for one suite, and a client
 * bound to it. The suite drops it with {@link discardTestDatabase} on teardown.
 */
export async function openTestDatabase(database: string): Promise<ClickhouseClient> {
  await dropDatabase(database);
  const settings = { ...SETTINGS, database };
  const client = createClickhouseClient(settings);
  await migrateClickhouse(client, settings);
  return client;
}

export async function discardTestDatabase(
  client: ClickhouseClient | undefined,
  database: string,
): Promise<void> {
  await client?.close();
  await dropDatabase(database);
}
