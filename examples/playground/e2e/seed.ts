/**
 * Deterministic store provisioning for the e2e harness.
 *
 * The end-to-end suite runs the collector against a real store (ADR 0020), not the
 * in-memory one, so the dashboard's analytics aggregations have real data to render.
 * It is the single-file DuckDB store unless `COLLECTOR_STORE` selects another (see
 * `store.ts`). DuckDB is single-writer, so this script MUST run to completion (and
 * close its handle) *before* the collector opens the same file: the Playwright
 * `webServer` command chains it with `&&`.
 *
 * It recreates the store from scratch on every run (deleting what an earlier run left)
 * and seeds one project + a fixed API key so the playground, collector, and dashboard
 * all agree on the same `projectId` / key without dynamic plumbing. The rows are
 * written directly because the stores' own `createProject` / `createApiKey`, which the
 * `uptimizr` CLI uses, only generate random ids and keys. API keys are stored only as
 * SHA-256 hashes, so the fixed plaintext is hashed here exactly as the collector will
 * hash the incoming `x-api-key`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import {
  apiKeyPrefix,
  createDuckdbClient,
  hashApiKey,
  migrateDuckdb,
  readDbSettings,
  toApiKeyColumns,
  type ApiKeyCapability,
} from "@uptimizr/db";
import { createClickhouseClient, migrateClickhouse } from "@uptimizr/db-clickhouse";
import {
  createMssqlClient,
  dropMssqlDatabase,
  ensureMssqlDatabase,
  migrateMssql,
} from "@uptimizr/db-mssql";
import { createPostgresClient, migratePostgres } from "@uptimizr/db-postgres";

import {
  API_KEY,
  DELIVERY_API_KEY,
  DELIVERY_PROJECT_ID,
  DUCKDB_PATH,
  PROJECT_ID,
  QUERY_ONLY_API_KEY,
  QUERY_ONLY_KEY_ID,
  RAW_API_KEY,
  RAW_KEY_ID,
  RENDERER_API_KEY,
  RENDERER_PROJECT_ID,
} from "./constants.js";
import { resolveE2eStore, type E2eStore } from "./store.js";

type Row = Record<string, string | null>;

/** The little of a store that seeding needs. */
interface SeedStore {
  insert(table: string, row: Row): Promise<unknown>;
  close(): Promise<void>;
}

/** An `INSERT` for the SQL engines, which differ in how they write the nth parameter. */
function insertSql(table: string, row: Row, parameter: (n: number) => string): string {
  const columns = Object.keys(row);
  return `INSERT INTO ${table} (${columns.join(", ")})
          VALUES (${columns.map((_, i) => parameter(i + 1)).join(", ")})`;
}

/**
 * Stop before anything is written when the server puts unqualified names somewhere else
 * than in `target`. An address can do that in more ways than `store.ts` could list.
 */
function assertBoundTo(target: string, rows: Record<string, unknown>[]): void {
  if (rows[0]?.name === target) return;
  throw new Error(`The store's address leads to another schema or database than ${target}.`);
}

/**
 * Empty the selected store and migrate it. What it deletes is always `target`, whose
 * name `resolveE2eStore` has checked, and never whatever the connection points at.
 */
async function recreateStore({ kind, target, env }: E2eStore): Promise<SeedStore> {
  const settings = readDbSettings({ ...process.env, ...env });
  switch (kind) {
    case "duckdb": {
      for (const suffix of ["", ".wal", ".tmp"]) {
        rmSync(`${target}${suffix}`, { force: true, recursive: true });
      }
      const db = await createDuckdbClient(target);
      await migrateDuckdb(db);
      return {
        insert: (table, row) =>
          db.run(
            insertSql(table, row, (n) => `$p${n}`),
            Object.fromEntries(Object.values(row).map((value, i) => [`p${i + 1}`, value])),
          ),
        close: () => db.close(),
      };
    }
    case "postgres": {
      const db = createPostgresClient(settings.postgres);
      await db.command(`DROP SCHEMA IF EXISTS ${target} CASCADE`);
      await db.command(`CREATE SCHEMA ${target}`);
      assertBoundTo(target, await db.query("SELECT current_schema() AS name"));
      await migratePostgres(db, settings.postgres);
      return {
        insert: (table, row) =>
          db.query(
            insertSql(table, row, (n) => `$${n}`),
            Object.values(row),
          ),
        close: () => db.close(),
      };
    }
    case "clickhouse": {
      // A connection bound to a database that does not exist yet cannot run anything.
      const admin = createClickhouseClient({ ...settings.clickhouse, database: "default" });
      try {
        await admin.command(`DROP DATABASE IF EXISTS ${target}`);
        await admin.command(`CREATE DATABASE ${target}`);
      } finally {
        await admin.close();
      }
      const db = createClickhouseClient(settings.clickhouse);
      assertBoundTo(target, await db.query("SELECT currentDatabase() AS name"));
      await migrateClickhouse(db, settings.clickhouse);
      return {
        insert: (table, row) => db.insert(table, [row]),
        close: () => db.close(),
      };
    }
    case "mssql": {
      await dropMssqlDatabase(settings.mssql, target);
      await ensureMssqlDatabase(settings.mssql, target);
      const db = createMssqlClient(settings.mssql, { database: target });
      await migrateMssql(db);
      return {
        insert: (table, row) =>
          db.query(
            insertSql(table, row, (n) => `@p${n}`),
            Object.values(row),
          ),
        close: () => db.close(),
      };
    }
  }
}

async function main(): Promise<void> {
  const store = await resolveE2eStore();
  // Also where the collector's log goes in CI (see `playwright.config.ts`).
  mkdirSync(dirname(DUCKDB_PATH), { recursive: true });

  const db = await recreateStore(store);
  const createProject = (id: string, name: string) => db.insert("projects", { id, name });
  /** Writes what a store's own `createApiKey` would, but with a given key and id. */
  const createApiKey = (
    projectId: string,
    key: string,
    capabilities: ApiKeyCapability[],
    options: { id?: string; label?: string } = {},
  ) => {
    const columns = toApiKeyColumns({ capabilities, label: options.label });
    return db.insert("api_keys", {
      id: options.id ?? randomUUID(),
      project_id: projectId,
      key_hash: hashApiKey(key),
      key_prefix: apiKeyPrefix(key),
      capability: columns.capabilities.split(",")[0]!,
      capabilities: columns.capabilities,
      label: columns.label,
    });
  };

  try {
    await createProject(PROJECT_ID, "E2E");
    // The harness key drives every spec, including the replay/live-follow ones
    // and the scene-regions spec, so it carries `query:raw` and `annotate`
    // alongside `query` (#309, ADR 0051 §7) — region authoring is a metadata
    // write and needs `annotate`. The collector still only honours `query:raw`
    // because the harness runs with `ENABLE_RAW_SESSION_RETENTION=1` (see
    // `playwright.config.ts`).
    await createApiKey(PROJECT_ID, API_KEY, ["query", "query:raw", "annotate"]);

    // The isolated projects of the 3D-renderer and the delivery spec (see constants).
    // Their keys read raw sessions too: the first for the session replay test, the
    // second to count what was stored. The renderer spec also annotates, to register
    // the scene proxy the empty-heatmap test needs.
    await createProject(RENDERER_PROJECT_ID, "E2E renderer");
    await createApiKey(RENDERER_PROJECT_ID, RENDERER_API_KEY, ["query", "query:raw", "annotate"]);
    await createProject(DELIVERY_PROJECT_ID, "E2E delivery");
    await createApiKey(DELIVERY_PROJECT_ID, DELIVERY_API_KEY, ["query", "query:raw"]);

    // Agent-scoped keys for the capability suite (#309, ADR 0051 §7), with the fixed
    // ids and labels its assertions name.
    await createApiKey(PROJECT_ID, QUERY_ONLY_API_KEY, ["query"], {
      id: QUERY_ONLY_KEY_ID,
      label: "e2e-query-only-agent",
    });
    await createApiKey(PROJECT_ID, RAW_API_KEY, ["query", "query:raw"], {
      id: RAW_KEY_ID,
      label: "e2e-replay-agent",
    });
  } finally {
    await db.close();
  }

  console.log(`✓ seeded e2e ${store.kind} store ${store.target} (project ${PROJECT_ID})`);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
