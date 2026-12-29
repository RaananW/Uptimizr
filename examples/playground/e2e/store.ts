import { DUCKDB_PATH } from "./constants.js";

/**
 * Which store the harness boots the collector against, read from the environment.
 *
 * `COLLECTOR_STORE` unset means the throwaway DuckDB file, which needs no service.
 * `postgres`, `clickhouse` and `mssql` need a running server, named by the same
 * variables the collector reads. Nothing falls back to a default address: a guess
 * could reach a database that belongs to something else.
 *
 * `e2e/seed.ts` empties the store before every run. So it only accepts a schema
 * (Postgres) or database (ClickHouse, SQL Server) whose name says that it was made
 * for these tests: `uptimizr_e2e`, the default, or `uptimizr_e2e_<something>`.
 */
export type E2eStoreKind = "duckdb" | "postgres" | "clickhouse" | "mssql";

export interface E2eStore {
  kind: E2eStoreKind;
  /** What the seed empties: the DuckDB file, the Postgres schema, or the database. */
  target: string;
  /** The variables that make the collector and the seed open this store. */
  env: Record<string, string>;
}

type Env = Record<string, string | undefined>;

const DEFAULT_TARGET = "uptimizr_e2e";
/** 63 characters is the longest name Postgres keeps without cutting it off. */
const TEST_TARGET = /^uptimizr_e2e(_[a-z0-9_]{1,50})?$/;

/** The value of `name`, or an error that says what to set. An empty value counts as unset. */
function required(env: Env, kind: E2eStoreKind, name: string, example: string): string {
  const value = env[name]?.trim();
  if (value) return value;
  throw new Error(`COLLECTOR_STORE=${kind} needs ${name} for the E2E run, such as ${example}`);
}

/**
 * Refuse a schema or database that may hold anything but data of these tests. The error
 * doesn't repeat the name: after a wrong separator, it can hold the password too.
 */
function testTarget(target: string, setting: string): string {
  if (TEST_TARGET.test(target)) return target;
  throw new Error(
    `The E2E run deletes everything in the store it uses, so it refuses the name in ` +
      `${setting}. Use ${DEFAULT_TARGET}, or a lower-case name that starts with ${DEFAULT_TARGET}_.`,
  );
}

/** Parse a URL without repeating it in an error, since it can hold a password. */
function parseUrl(value: string, name: string): URL {
  if (URL.canParse(value)) return new URL(value);
  throw new Error(`${name} is not a valid URL.`);
}

export async function resolveE2eStore(env: Env = process.env): Promise<E2eStore> {
  const kind = env.COLLECTOR_STORE?.trim() || "duckdb";
  switch (kind) {
    case "duckdb":
      // `DUCKDB_PATH` is not read: the seed deletes the file, and the variable may name
      // the one a developer's own collector uses.
      return { kind, target: DUCKDB_PATH, env: { COLLECTOR_STORE: kind, DUCKDB_PATH } };

    case "postgres": {
      const example = "postgresql://user:password@localhost:5432/database";
      const url = required(env, kind, "POSTGRES_URL", example);
      const schema = testTarget(env.POSTGRES_SCHEMA?.trim() || DEFAULT_TARGET, "POSTGRES_SCHEMA");
      if (parseUrl(url, "POSTGRES_URL").searchParams.has("options")) {
        // They would replace the client's own `search_path`, and with it the schema.
        throw new Error("Remove `options` from POSTGRES_URL for the E2E run.");
      }
      return {
        kind,
        target: schema,
        env: { COLLECTOR_STORE: kind, POSTGRES_URL: url, POSTGRES_SCHEMA: schema },
      };
    }

    case "clickhouse": {
      const url = required(env, kind, "CLICKHOUSE_URL", "http://localhost:8123");
      const database = testTarget(
        env.CLICKHOUSE_DATABASE?.trim() || DEFAULT_TARGET,
        "CLICKHOUSE_DATABASE",
      );
      const parsed = parseUrl(url, "CLICKHOUSE_URL");
      if (parsed.pathname !== "/" || parsed.searchParams.has("database")) {
        // The client prefers a database in the URL to the one in the settings.
        throw new Error("Set the database with CLICKHOUSE_DATABASE, not in CLICKHOUSE_URL.");
      }
      return {
        kind,
        target: database,
        env: { COLLECTOR_STORE: kind, CLICKHOUSE_URL: url, CLICKHOUSE_DATABASE: database },
      };
    }

    case "mssql": {
      const example =
        `Server=localhost,1433;Database=${DEFAULT_TARGET};User Id=sa;Password=…;` +
        "Encrypt=false;TrustServerCertificate=true";
      const url = required(env, kind, "MSSQL_URL", example);
      // Read the name as the collector does, which takes MSSQL_DATABASE when the connection
      // string has none. Loaded here, because the driver takes about a second to load.
      const { readDbSettings } = await import("@uptimizr/db");
      const { resolveMssqlConfig } = await import("@uptimizr/db-mssql");
      const settings = readDbSettings({ MSSQL_URL: url, MSSQL_DATABASE: env.MSSQL_DATABASE }).mssql;
      let name: string;
      try {
        name = resolveMssqlConfig(settings).database ?? settings.database;
      } catch {
        throw new Error("MSSQL_URL is not a valid connection string.");
      }
      const database = testTarget(name, "the Database of MSSQL_URL");
      return {
        kind,
        target: database,
        env: { COLLECTOR_STORE: kind, MSSQL_URL: url, MSSQL_DATABASE: database },
      };
    }

    default:
      throw new Error(
        `Unknown COLLECTOR_STORE ${JSON.stringify(kind)} for the E2E run. ` +
          "Expected duckdb, postgres, clickhouse or mssql.",
      );
  }
}
