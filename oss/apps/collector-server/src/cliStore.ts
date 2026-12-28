import { resolve } from "node:path";
import type { SceneRegion } from "@uptimizr/schema";
import {
  createDuckdbClient,
  duckdbCreateApiKey,
  duckdbCreateProject,
  duckdbGetProject,
  duckdbGetSceneRegions,
  duckdbListApiKeys,
  duckdbPutSceneRegions,
  duckdbRevokeApiKey,
  migrateDuckdb,
  readDbSettings,
  type ApiKeyCapability,
  type ApiKeyRecord,
  type CreateApiKeyOptions,
  type SceneRegionRecord,
} from "@uptimizr/db";
import {
  createApiKey as chCreateApiKey,
  createClickhouseClient,
  createProject as chCreateProject,
  getProject as chGetProject,
  getSceneRegions as chGetSceneRegions,
  listApiKeys as chListApiKeys,
  migrateClickhouse,
  putSceneRegions as chPutSceneRegions,
  revokeApiKey as chRevokeApiKey,
} from "@uptimizr/db-clickhouse";
import {
  createApiKey as msCreateApiKey,
  createMssqlClient,
  createProject as msCreateProject,
  ensureMssqlDatabase,
  getProject as msGetProject,
  getSceneRegions as msGetSceneRegions,
  listApiKeys as msListApiKeys,
  migrateMssql,
  putSceneRegions as msPutSceneRegions,
  revokeApiKey as msRevokeApiKey,
  resolveMssqlConfig,
} from "@uptimizr/db-mssql";
import {
  createApiKey as pgCreateApiKey,
  createPostgresClient,
  createProject as pgCreateProject,
  getProject as pgGetProject,
  getSceneRegions as pgGetSceneRegions,
  listApiKeys as pgListApiKeys,
  migratePostgres,
  putSceneRegions as pgPutSceneRegions,
  revokeApiKey as pgRevokeApiKey,
} from "@uptimizr/db-postgres";

/**
 * The persistent stores the `uptimizr` CLI can bootstrap (`init` / `new-project`
 * / `migrate`). Mirrors the `COLLECTOR_STORE` values `serve` accepts, minus
 * `memory`, which keeps nothing between processes and so has nothing to
 * initialise.
 */
export const CLI_STORES = ["duckdb", "postgres", "mssql", "clickhouse"] as const;

export type CliStoreKind = (typeof CLI_STORES)[number];

/**
 * The slice of a store the CLI needs: mint projects and API keys against an
 * already-migrated store, then release the connection. Each engine's
 * `createProject` / `createApiKey` live in its own package; this narrows them
 * to one engine-neutral shape so the commands stay store-agnostic.
 */
export interface CliStore {
  createProject(name: string): Promise<{ id: string; name: string }>;
  /**
   * Issue an API key; the plaintext is returned exactly once. Defaults to the
   * `query` (read-only) capability when no options are given; `init` and
   * `new-project` pass {@link OWNER_KEY_CAPABILITIES} instead.
   */
  createApiKey(
    projectId: string,
    options?: CreateApiKeyOptions,
  ): Promise<{ key: string; record: ApiKeyRecord }>;
  /** Every key, revoked ones included, optionally for one project. Never the key or its hash. */
  listApiKeys(projectId?: string): Promise<ApiKeyRecord[]>;
  /** Revoke a key by id; `null` when there is no such key. Keeps the first revocation time. */
  revokeApiKey(id: string): Promise<ApiKeyRecord | null>;
  /** Look a project up so a command can fail fast on a wrong `--project`. */
  getProject(projectId: string): Promise<{ id: string; name: string } | null>;
  /**
   * Replace a scene's region set (ADR 0051 §2) — the CLI's `regions set`, the
   * offline sibling of `PUT /api/v1/scenes/:sceneId/regions`.
   */
  putSceneRegions(
    projectId: string,
    sceneId: string,
    regions: readonly SceneRegion[],
  ): Promise<SceneRegionRecord[]>;
  /** Read a scene's regions — the CLI's `regions get`. */
  getSceneRegions(projectId: string, sceneId: string): Promise<SceneRegionRecord[]>;
  close(): Promise<void>;
}

/**
 * The capability set `init` and `new-project` mint their **first** key with.
 *
 * That key is the operator's own — it goes into the dashboard, not into an
 * agent — so it carries everything the operator's own surfaces need:
 *
 * - `query` — the aggregate analytics API.
 * - `query:raw` — session replay and the live per-session follow. Inert on its
 *   own: those routes are gated twice and also need `ENABLE_RAW_SESSION_RETENTION`
 *   on the collector (ADR 0003), so granting it here turns nothing on. Without
 *   it, switching retention on later made replay answer `403` until a second key
 *   was minted and swapped into the dashboard.
 * - `annotate` — the project metadata write path (scene regions today).
 *
 * Narrower keys stay deliberate: `uptimizr new-key` still defaults to `query`
 * alone, which is what an agent or MCP client should be handed (ADR 0051 §7).
 */
export const OWNER_KEY_CAPABILITIES: readonly ApiKeyCapability[] = [
  "query",
  "query:raw",
  "annotate",
] as const;

/** Label written on the first key, so `whoami` and the audit log can name it. */
export const OWNER_KEY_LABEL = "owner";

/**
 * Mint the operator's first key on a freshly created project — the single key
 * `init` and `new-project` issue.
 */
export function createOwnerApiKey(
  store: CliStore,
  projectId: string,
): Promise<{ key: string; record: ApiKeyRecord }> {
  return store.createApiKey(projectId, {
    capabilities: OWNER_KEY_CAPABILITIES,
    label: OWNER_KEY_LABEL,
  });
}

/**
 * Normalise `COLLECTOR_STORE` for the CLI: unset (or blank) selects the OSS
 * DuckDB default; `memory` and unknown values throw with an actionable message
 * rather than silently bootstrapping the wrong store.
 */
export function resolveCliStoreKind(env: NodeJS.ProcessEnv = process.env): CliStoreKind {
  const value = env.COLLECTOR_STORE?.trim() || "duckdb";
  if ((CLI_STORES as readonly string[]).includes(value)) return value as CliStoreKind;
  if (value === "memory") {
    throw new Error(
      "COLLECTOR_STORE=memory keeps nothing between runs, so there is no store to initialise. " +
        "Seed its project and key with COLLECTOR_MEMORY_PROJECT_ID / COLLECTOR_MEMORY_API_KEY instead.",
    );
  }
  throw new Error(`Unknown COLLECTOR_STORE "${value}". Expected one of: ${CLI_STORES.join(", ")}.`);
}

/**
 * Connection variables `init` copies from the environment into a fresh `.env`
 * (when set), so the store it bootstrapped is the one `serve` opens next run.
 */
const STORE_ENV_KEYS: Record<CliStoreKind, readonly string[]> = {
  duckdb: ["DUCKDB_PATH"],
  postgres: ["POSTGRES_URL", "DATABASE_URL", "POSTGRES_SCHEMA", "POSTGRES_POOL_MAX"],
  mssql: [
    "MSSQL_URL",
    "MSSQL_SERVER",
    "MSSQL_PORT",
    "MSSQL_DATABASE",
    "MSSQL_USER",
    "MSSQL_PASSWORD",
    "MSSQL_ENCRYPT",
    "MSSQL_TRUST_SERVER_CERTIFICATE",
    "MSSQL_POOL_MAX",
  ],
  clickhouse: ["CLICKHOUSE_URL", "CLICKHOUSE_DATABASE", "CLICKHOUSE_USER", "CLICKHOUSE_PASSWORD"],
};

/**
 * The `.env` `uptimizr init` writes when none exists: the secret, the selected
 * store, and whichever of that store's connection variables were set.
 */
export function renderEnv(
  secret: string,
  store: CliStoreKind,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const lines = [
    "# Uptimizr collector configuration (generated by 'uptimizr init').",
    store === "duckdb"
      ? "# OSS default store is DuckDB — no Docker, no external database."
      : `# Store: ${store} — connection settings captured when 'uptimizr init' ran.`,
    "",
    `VISITOR_HASH_SECRET=${secret}`,
    `COLLECTOR_STORE=${store}`,
  ];
  for (const key of STORE_ENV_KEYS[store]) {
    const value = env[key];
    if (value !== undefined) lines.push(`${key}=${value}`);
  }
  if (store === "duckdb" && env.DUCKDB_PATH === undefined) {
    lines.push("DUCKDB_PATH=./data/uptimizr.duckdb");
  }
  lines.push(`COLLECTOR_PORT=${env.COLLECTOR_PORT ?? 4318}`);
  return `${lines.join("\n")}\n`;
}

/** A database or schema name. In a malformed setting it can hold more, such as a password. */
const plainName = /^[\w.%-]*$/;
/** The same for a host, which may be an IPv6 address and have a port. */
const plainHost = /^([\w.%-]*|\[[\da-f:.]+\])(:\d+)?$/i;

/**
 * The URL, if its host can be shown. A password with an unescaped `/`, `?` or `#`
 * ends the host early, so `host` and what follows hold parts of the password. The
 * `@` that belongs before the host then comes after it.
 */
function displayableUrl(value: string, protocols: readonly string[]): URL | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (!protocols.includes(url.protocol) || !plainHost.test(url.host)) return null;
  return `${url.pathname}${url.search}${url.hash}`.includes("@") ? null : url;
}

/**
 * Which store the CLI is about to open, so a wrong one is noticed. Never shows
 * credentials: unless every part is plainly a name, it is only the kind of store.
 */
export function describeCliStore(env: NodeJS.ProcessEnv = process.env): string {
  const kind = resolveCliStoreKind(env);
  const settings = readDbSettings(env);
  switch (kind) {
    case "duckdb":
      return `duckdb (${resolve(settings.duckdb.path)})`;
    case "postgres": {
      const { schema } = settings.postgres;
      const url = displayableUrl(settings.postgres.url, ["postgres:", "postgresql:"]);
      return url && plainName.test(url.pathname.slice(1)) && plainName.test(schema)
        ? `postgres (${url.host}${url.pathname}, schema ${schema})`
        : kind;
    }
    case "mssql": {
      const { server, database = settings.mssql.database } = resolveMssqlConfig(settings.mssql);
      return server && plainName.test(server) && plainName.test(database)
        ? `mssql (${server}/${database})`
        : kind;
    }
    case "clickhouse": {
      const url = displayableUrl(settings.clickhouse.url, ["http:", "https:"]);
      const { database } = settings.clickhouse;
      return url && plainName.test(database) ? `clickhouse (${url.host}/${database})` : kind;
    }
  }
}

/**
 * Open the store selected by `COLLECTOR_STORE` and apply its migrations, the
 * same way `serve` does on boot, then hand back the metadata helpers the CLI
 * commands need. Connection settings come from the same env variables as
 * `serve` (`DUCKDB_PATH`, `POSTGRES_URL`, `MSSQL_URL`, `CLICKHOUSE_*`, …), so a
 * project minted here is the one the running collector will resolve.
 */
export async function openCliStore(env: NodeJS.ProcessEnv = process.env): Promise<CliStore> {
  const kind = resolveCliStoreKind(env);
  const settings = readDbSettings(env);

  switch (kind) {
    case "duckdb": {
      const db = await createDuckdbClient(settings.duckdb.path);
      await migrateDuckdb(db);
      return {
        createProject: (name) => duckdbCreateProject(db, name),
        createApiKey: (projectId, options) => duckdbCreateApiKey(db, projectId, options),
        listApiKeys: (projectId) => duckdbListApiKeys(db, projectId),
        revokeApiKey: (id) => duckdbRevokeApiKey(db, id),
        getProject: (projectId) => duckdbGetProject(db, projectId),
        putSceneRegions: (projectId, sceneId, regions) =>
          duckdbPutSceneRegions(db, projectId, sceneId, regions),
        getSceneRegions: (projectId, sceneId) => duckdbGetSceneRegions(db, projectId, sceneId),
        close: () => db.close(),
      };
    }
    case "postgres": {
      const pgc = createPostgresClient(settings.postgres);
      await migratePostgres(pgc, settings.postgres, { onProgress: console.error });
      return {
        createProject: (name) => pgCreateProject(pgc, name),
        createApiKey: (projectId, options) => pgCreateApiKey(pgc, projectId, options),
        listApiKeys: (projectId) => pgListApiKeys(pgc, projectId),
        revokeApiKey: (id) => pgRevokeApiKey(pgc, id),
        getProject: (projectId) => pgGetProject(pgc, projectId),
        putSceneRegions: (projectId, sceneId, regions) =>
          pgPutSceneRegions(pgc, projectId, sceneId, regions),
        getSceneRegions: (projectId, sceneId) => pgGetSceneRegions(pgc, projectId, sceneId),
        close: () => pgc.close(),
      };
    }
    case "mssql": {
      const database = resolveMssqlConfig(settings.mssql).database ?? settings.mssql.database;
      await ensureMssqlDatabase(settings.mssql, database);
      const msc = createMssqlClient(settings.mssql);
      await migrateMssql(msc, { onProgress: console.error });
      return {
        createProject: (name) => msCreateProject(msc, name),
        createApiKey: (projectId, options) => msCreateApiKey(msc, projectId, options),
        listApiKeys: (projectId) => msListApiKeys(msc, projectId),
        revokeApiKey: (id) => msRevokeApiKey(msc, id),
        getProject: (projectId) => msGetProject(msc, projectId),
        putSceneRegions: (projectId, sceneId, regions) =>
          msPutSceneRegions(msc, projectId, sceneId, regions),
        getSceneRegions: (projectId, sceneId) => msGetSceneRegions(msc, projectId, sceneId),
        close: () => msc.close(),
      };
    }
    case "clickhouse": {
      const ch = createClickhouseClient(settings.clickhouse);
      await migrateClickhouse(ch, settings.clickhouse);
      return {
        createProject: (name) => chCreateProject(ch, name),
        createApiKey: (projectId, options) => chCreateApiKey(ch, projectId, options),
        listApiKeys: (projectId) => chListApiKeys(ch, projectId),
        revokeApiKey: (id) => chRevokeApiKey(ch, id),
        getProject: (projectId) => chGetProject(ch, projectId),
        putSceneRegions: (projectId, sceneId, regions) =>
          chPutSceneRegions(ch, projectId, sceneId, regions),
        getSceneRegions: (projectId, sceneId) => chGetSceneRegions(ch, projectId, sceneId),
        close: () => ch.close(),
      };
    }
  }
}
