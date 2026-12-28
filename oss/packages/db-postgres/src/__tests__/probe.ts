import { randomBytes } from "node:crypto";
import pg from "pg";
import { assertSafeIdentifier, type PostgresClient } from "../client.js";

/**
 * Probe a Postgres server so the live suites can skip when it is unreachable
 * (default `pnpm test` / CI must stay Docker-free). A short connect timeout
 * keeps the skip decision fast on machines with no server at all.
 *
 * Set `POSTGRES_PARITY_REQUIRED=1` (the "Store parity (Postgres)" CI job does)
 * to turn an unreachable server into a hard failure instead of a skip, so an
 * outage of the service container can never pass as a green run.
 */
export async function postgresReachable(connectionString: string): Promise<boolean> {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch (error) {
    if (process.env.POSTGRES_PARITY_REQUIRED) {
      throw new Error(
        `POSTGRES_PARITY_REQUIRED is set but Postgres is unreachable at ${connectionString}`,
        { cause: error },
      );
    }
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Name of the throwaway schema for one suite. It is unique per run, so that runs which
 * share a server never drop each other's tables. It holds the start time (UTC) and the
 * process id, to tell what a killed run left behind (see the contributing guide).
 *
 * `POSTGRES_TEST_SCHEMA` replaces the unique part. Runs with the same value do collide.
 */
export function testSchemaName(suite: string): string {
  const started = new Date().toISOString().slice(0, 16).replace(/\D/g, "");
  const unique = `uptimizr_run_${started}_${process.pid}_${randomBytes(4).toString("hex")}`;
  // Lower case, which is what Postgres makes of an unquoted name. The suites also look the
  // schema up by name, and there `Agent_A` would not match.
  const name = `${process.env.POSTGRES_TEST_SCHEMA || unique}_${suite}_test`.toLowerCase();
  // Postgres cuts off a longer name, which could make two suites share a schema.
  if (name.length > 63) throw new Error(`POSTGRES_TEST_SCHEMA is too long: ${name}`);
  return name;
}

/** Drop a suite's schema: on teardown, and before it starts in case the name was used before. */
export async function dropTestSchema(client: PostgresClient, schema: string): Promise<void> {
  await client.command(`DROP SCHEMA IF EXISTS ${assertSafeIdentifier(schema)} CASCADE`);
}
