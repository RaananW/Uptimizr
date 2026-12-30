import type { PostgresSettings } from "@uptimizr/db";
import { assertSafeIdentifier, type PostgresClient, type PostgresExecutor } from "./client.js";

/** One migration. */
export interface PostgresMigration {
  id: string;
  sql: string;
  /**
   * Name of the index that `sql` builds, if that can take long on a large table. It then
   * runs in a transaction of its own, after all other migrations and only if the index is
   * missing, so that the build keeps no other table locked.
   */
  slowIndex?: string;
  /**
   * The column that `sql` adds to a table that collectors use all the time. It then runs in
   * a transaction of its own, only if the column is missing, and gives the table free every
   * few seconds while it waits for a long query on it.
   */
  newColumn?: { table: "events" | "node_samples"; column: string };
}

/** Options of {@link migratePostgres}. */
export interface MigratePostgresOptions {
  /**
   * Called with a line of text before and after each index build that can take long, and
   * when another instance holds the migration lock or a table is in use.
   */
  onProgress?: (message: string) => void;
  /**
   * How long to keep trying to change a table that is in use before the migration fails, in milliseconds. Default: two minutes.
   */
  lockTimeoutMs?: number;
}

/**
 * Ordered, forward-only Postgres migrations for the optional single-tenant
 * relational store (ADR 0020 / ADR 0007, #84). Append new statements; never edit
 * a shipped one. All statements are idempotent (`IF NOT EXISTS` /
 * `CREATE OR REPLACE VIEW`), so {@link migratePostgres} is safe to run on every
 * boot — and, because several collector instances may share one database, each
 * transaction is serialized behind a transaction-scoped advisory lock.
 *
 * This store is **single-tenant**: there is no `org_id` and no tenant isolation
 * (those live only in the proprietary scale layer). The schema mirrors the
 * DuckDB single-file store column-for-column so the dialect-agnostic
 * aggregations render unchanged and the cross-engine parity suite holds.
 *
 * Row-store choices (the parts the SQL Server port, #85, mirrors 1:1):
 * - Vectors are native `double precision[]` (1-indexed like DuckDB/ClickHouse,
 *   so `position[1]` in the shared SQL is untouched); the full validated event
 *   is preserved in a `jsonb` `payload` so reads stay replay-complete.
 * - `ts` is a naive `timestamp` holding wall-clock UTC (never `timestamptz`), so
 *   ordering, `::date` truncation and epoch extraction are session-TZ-independent
 *   and identical to the other engines.
 * - Promoted numeric columns default to 0 (the aggregations use `nullIf(x, 0)`
 *   where 0 is not a meaningful sample), so they need no NULL handling.
 * - There are **no MergeTree-style rollups**: the daily aggregates are plain
 *   views recomputed at query time (`perf_daily`, `events_daily`), acceptable at
 *   the single-tenant scale this store targets. The multi-writer rollups remain
 *   the scale tier.
 * - Indexes cover the two access paths the aggregations use: the per-type range
 *   scan `(project_id, event_type, ts)` and the per-session nearest-row lookup
 *   `(project_id, session_id, ts)` that the ASOF emulation (`LATERAL … LIMIT 1`)
 *   relies on.
 */
export const POSTGRES_MIGRATIONS: ReadonlyArray<PostgresMigration> = [
  // --- Events ---------------------------------------------------------------
  {
    id: "0001_events",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS events (
        project_id        text NOT NULL,
        session_id        text NOT NULL,
        visitor_id        text NOT NULL DEFAULT '',
        event_type        text NOT NULL,
        ts                timestamp NOT NULL,
        sdk_version       text NOT NULL DEFAULT '',
        url               text NOT NULL DEFAULT '',
        scene_id          text NOT NULL DEFAULT 'default',
        source            text NOT NULL DEFAULT 'mouse',
        handedness        text NOT NULL DEFAULT '',
        source_id         text NOT NULL DEFAULT '',
        ray_origin        double precision[] NOT NULL DEFAULT '{}',
        ray_direction     double precision[] NOT NULL DEFAULT '{}',
        position          double precision[] NOT NULL DEFAULT '{}',
        direction         double precision[] NOT NULL DEFAULT '{}',
        hit_point         double precision[] NOT NULL DEFAULT '{}',
        screen            double precision[] NOT NULL DEFAULT '{}',
        mesh              text NOT NULL DEFAULT '',
        fps               double precision NOT NULL DEFAULT 0,
        visible_ms        double precision NOT NULL DEFAULT 0,
        centered_ms       double precision NOT NULL DEFAULT 0,
        screen_fraction   double precision NOT NULL DEFAULT 0,
        texture_bytes     double precision NOT NULL DEFAULT 0,
        geometry_bytes    double precision NOT NULL DEFAULT 0,
        triangles         double precision NOT NULL DEFAULT 0,
        vertices          double precision NOT NULL DEFAULT 0,
        js_heap_bytes     double precision NOT NULL DEFAULT 0,
        cap_from          text NOT NULL DEFAULT '',
        cap_to            text NOT NULL DEFAULT '',
        frame_time_ms     double precision NOT NULL DEFAULT 0,
        frame_time_p95_ms double precision NOT NULL DEFAULT 0,
        long_frames       double precision NOT NULL DEFAULT 0,
        dpr               double precision NOT NULL DEFAULT 0,
        render_scale      double precision NOT NULL DEFAULT 0,
        fov               double precision NOT NULL DEFAULT 0,
        aspect            double precision NOT NULL DEFAULT 0,
        near              double precision NOT NULL DEFAULT 0,
        name              text NOT NULL DEFAULT '',
        payload           jsonb NOT NULL,
        inserted_at       timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc')
      );
    `,
  },
  {
    id: "0002_events_type_ts_idx",
    sql: /* sql */ `
      CREATE INDEX IF NOT EXISTS events_project_type_ts_idx
        ON events (project_id, event_type, ts);
    `,
  },
  // Per-session ordered access: session reads (replay) and the nearest-row
  // ASOF emulation's correlated lookup (`WHERE session_id = … AND ts <= …
  // ORDER BY ts DESC LIMIT 1`) both walk this index.
  {
    id: "0003_events_session_ts_idx",
    sql: /* sql */ `
      CREATE INDEX IF NOT EXISTS events_project_session_ts_idx
        ON events (project_id, session_id, ts);
    `,
  },
  // --- Scene-actor transforms (node_transform, ADR 0027) --------------------
  // The highest-cardinality signal gets its own transform-shaped table instead
  // of padding `events` with quaternion/bone columns. `bone_id` is '' for the
  // Tier-1 node/root tier; `scale` is empty when it never left identity;
  // `child_path` (ADR 0033) is '' for the root and for bone rows.
  {
    id: "0004_node_samples",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS node_samples (
        project_id   text NOT NULL,
        session_id   text NOT NULL,
        ts           timestamp NOT NULL,
        sdk_version  text NOT NULL DEFAULT '',
        scene_id     text NOT NULL DEFAULT 'default',
        node_id      text NOT NULL,
        bone_id      text NOT NULL DEFAULT '',
        position     double precision[] NOT NULL DEFAULT '{}',
        rotation     double precision[] NOT NULL DEFAULT '{}',
        scale        double precision[] NOT NULL DEFAULT '{}',
        child_path   text NOT NULL DEFAULT '',
        inserted_at  timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc')
      );
    `,
  },
  {
    id: "0005_node_samples_idx",
    sql: /* sql */ `
      CREATE INDEX IF NOT EXISTS node_samples_session_node_ts_idx
        ON node_samples (project_id, session_id, node_id, ts);
    `,
  },
  // --- Metadata (single-tenant: `projects` has no `org_id`) ------------------
  {
    id: "0006_projects",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS projects (
        id          text PRIMARY KEY,
        name        text NOT NULL,
        created_at  timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc')
      );
    `,
  },
  // API keys are stored as SHA-256 hashes (never plaintext). `capability`
  // scopes a key to `ingest` | `query` (enforced at the read boundaries).
  {
    id: "0007_api_keys",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS api_keys (
        id          text PRIMARY KEY,
        project_id  text NOT NULL,
        key_hash    text NOT NULL UNIQUE,
        key_prefix  text NOT NULL,
        capability  text NOT NULL DEFAULT 'query',
        created_at  timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        revoked_at  timestamp
      );
    `,
  },
  // One representation per (project, scene): a developer-supplied label plus an
  // optional engine-agnostic proxy (ADR 0010/0014). `bounds`/`proxy` are JSON
  // text parsed by the row mapper, exactly as in the DuckDB store.
  {
    id: "0008_scene_representations",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS scene_representations (
        project_id     text NOT NULL,
        scene_id       text NOT NULL,
        label          text,
        kind           text NOT NULL DEFAULT 'none',
        up_axis        text NOT NULL DEFAULT 'y',
        unit_scale     double precision NOT NULL DEFAULT 1,
        bounds         text,
        proxy          text,
        asset_url      text,
        content_hash   text,
        proxy_version  integer,
        captured_at    timestamp,
        updated_at     timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        PRIMARY KEY (project_id, scene_id)
      );
    `,
  },
  // --- Query-time rollups ---------------------------------------------------
  // No incremental materialized views: the daily rollups read by
  // `buildPerfDaily`/`buildEventsDaily` are plain views that pre-group by
  // `(project_id, …, day)` and recompute on every read. Column names match the
  // shared read queries, so each read GROUP BY sees exactly one source row per
  // group and the `-Merge` combinators pass the precomputed value through.
  //
  // A view that exists is skipped. To change one, create it under a new name in a new
  // migration, and read that name. A new definition under the old name would never reach an
  // existing database, and collectors up to 2.7 put the old one back whenever they start.
  {
    id: "0009_perf_daily_view",
    sql: /* sql */ `
      CREATE OR REPLACE VIEW perf_daily AS
      SELECT
        project_id,
        CAST(ts AS DATE) AS day,
        count(*) AS samples_state,
        avg(fps) AS avg_fps_state,
        min(fps) AS min_fps,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY fps) AS p50_fps_state
      FROM events
      WHERE event_type = 'frame_perf'
      GROUP BY project_id, CAST(ts AS DATE);
    `,
  },
  {
    id: "0010_events_daily_view",
    sql: /* sql */ `
      CREATE OR REPLACE VIEW events_daily AS
      SELECT
        project_id,
        event_type,
        CAST(ts AS DATE) AS day,
        count(*) AS events
      FROM events
      GROUP BY project_id, event_type, CAST(ts AS DATE);
    `,
  },
  // --- Agent-scoped keys (#309, ADR 0051 §7) --------------------------------
  // The singular `capability` column becomes a capability *set*, stored as a
  // canonical comma-separated token list in a plain `text` column (mirrors the
  // DuckDB store, so no engine needs a JSON type). Forward-only and additive:
  // `0007_api_keys` is untouched and its column keeps feeding the read path as
  // the fallback for any row this backfill has not reached.
  {
    id: "0011_api_keys_capabilities",
    sql: /* sql */ `
      ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS capabilities text;
      ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS label text;
      ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS rate_limit_max bigint;
      ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS rate_limit_window_ms bigint;
    `,
  },
  // Idempotent backfill: promote each legacy single capability to a one-element
  // set, exactly once. Guarded on NULL/'' so re-running on every boot is a no-op
  // after the first (and never clobbers a key minted with a set).
  {
    id: "0012_api_keys_capabilities_backfill",
    sql: /* sql */ `
      UPDATE api_keys
         SET capabilities = coalesce(nullif(capability, ''), 'query')
       WHERE capabilities IS NULL OR capabilities = '';
    `,
  },
  // Agent audit log: one row per authenticated request made with a non-dashboard
  // key. `params` is bounded and redacted before it is written (never the key);
  // rows expire after AUDIT_RETENTION_DAYS. Metadata, not events.
  {
    id: "0013_agent_audit",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS agent_audit (
        id            text PRIMARY KEY,
        project_id    text NOT NULL,
        key_id        text NOT NULL,
        at            timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        surface       text NOT NULL DEFAULT 'http',
        tool_or_path  text NOT NULL,
        params        text NOT NULL DEFAULT '',
        row_count     bigint,
        duration_ms   bigint NOT NULL DEFAULT 0,
        status        integer NOT NULL DEFAULT 200
      );
      CREATE INDEX IF NOT EXISTS agent_audit_project_at_idx ON agent_audit (project_id, at DESC);
    `,
  },
  // Scene regions (ADR 0051 §2 / sketch §B.2): developer-named, labelled boxes
  // that extend the scene registry (ADR 0014) with a vocabulary for *where*.
  // One row per region, keyed by (project, scene, region); regions may overlap.
  // `bounds` is JSON text (the `[minX,…,maxZ]` tuple) parsed by the row mapper,
  // exactly as `scene_representations.bounds` is.
  {
    id: "0014_scene_regions",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS scene_regions (
        project_id   text NOT NULL,
        scene_id     text NOT NULL,
        region_id    text NOT NULL,
        label        text NOT NULL,
        description  text,
        bounds       text NOT NULL,
        updated_at   timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        PRIMARY KEY (project_id, scene_id, region_id)
      );
    `,
  },
  // Project metadata (ADR 0051 §5 / sketch §E.2): annotations, glossary and
  // saved analyses — the three tables a person or an agent can write to, gated
  // by the `annotate` capability and audited on every write. Mirrors the DuckDB
  // tables column-for-column; the events tables are untouched.
  {
    id: "0015_annotations",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS annotations (
        id            text PRIMARY KEY,
        project_id    text NOT NULL,
        target_kind   text NOT NULL,
        target_id     text,
        since         timestamp,
        until         timestamp,
        text          text NOT NULL,
        author_kind   text NOT NULL DEFAULT 'user',
        author_key_id text,
        created_at    timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        updated_at    timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc')
      );
      CREATE INDEX IF NOT EXISTS annotations_project_created_idx
        ON annotations (project_id, created_at DESC);
    `,
  },
  {
    id: "0016_glossary",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS glossary (
        project_id  text NOT NULL,
        term        text NOT NULL,
        meaning     text NOT NULL,
        updated_at  timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        PRIMARY KEY (project_id, term)
      );
    `,
  },
  {
    id: "0017_saved_analyses",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS saved_analyses (
        id            text PRIMARY KEY,
        project_id    text NOT NULL,
        title         text NOT NULL,
        query         text NOT NULL DEFAULT '{}',
        conclusion    text,
        author_kind   text NOT NULL DEFAULT 'user',
        author_key_id text,
        created_at    timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc')
      );
      CREATE INDEX IF NOT EXISTS saved_analyses_project_created_idx
        ON saved_analyses (project_id, created_at DESC);
    `,
  },
  // Conditional subscriptions (#311, ADR 0051 §6 / sketch §F.1–F.2). One row per
  // standing question; the declaration lives in a JSON `config` column and the
  // scalars beside it are exactly what the store filters (`project_id`,
  // `enabled`), orders (`created_at`) or updates (`last_fired_at`, `failures`).
  //
  // `webhook_secret` is the shared HMAC key: deliberately NOT hashed — a one-way
  // digest cannot sign an outbound body — and never selected by any read path
  // other than `getWebhookSecret`.
  {
    id: "0018_subscriptions",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS subscriptions (
        id             text PRIMARY KEY,
        project_id     text NOT NULL,
        name           text NOT NULL,
        metric         text NOT NULL,
        config         text NOT NULL,
        webhook_secret text,
        enabled        boolean NOT NULL DEFAULT true,
        created_at     timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        updated_at     timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        last_fired_at  timestamp,
        last_error     text,
        failures       bigint NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS subscriptions_project_idx
        ON subscriptions (project_id, created_at);
    `,
  },
  // The bounded firing log: `{ subscriptionId, at, payload }`, last 100 per
  // subscription, trimmed in the same transaction as the insert.
  {
    id: "0019_subscription_events",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS subscription_events (
        id              text PRIMARY KEY,
        subscription_id text NOT NULL,
        project_id      text NOT NULL,
        at              timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        payload         text NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS subscription_events_sub_at_idx
        ON subscription_events (subscription_id, at DESC);
    `,
  },
  // Declarative panel specs (#315, ADR 0051 §7 / sketch §G.3). A fourth
  // metadata table: what an agent left behind when an answer was worth keeping.
  // The spec is a closed document validated at the request boundary and never
  // queried *into*, so it lives in one JSON column like a subscription's config.
  //
  // The index ascends, unlike the other metadata tables': these rows are grid
  // positions rather than a feed, and are listed oldest-first so pinning a new
  // panel does not shuffle the ones already there.
  {
    id: "0020_panel_specs",
    sql: /* sql */ `
      CREATE TABLE IF NOT EXISTS panel_specs (
        id            text PRIMARY KEY,
        project_id    text NOT NULL,
        spec          text NOT NULL,
        author_kind   text NOT NULL DEFAULT 'user',
        author_key_id text,
        created_at    timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
        updated_at    timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'utc')
      );
      CREATE INDEX IF NOT EXISTS panel_specs_project_created_idx
        ON panel_specs (project_id, created_at);
    `,
  },
  // A session is read for replay in ranges of `ts` (ADR 0063). `node_samples_session_node_ts_idx`
  // has `node_id` before `ts`, so each page would walk every sample of the session.
  {
    id: "0021_node_samples_session_ts_idx",
    slowIndex: "node_samples_session_ts_idx",
    sql: /* sql */ `
      CREATE INDEX IF NOT EXISTS node_samples_session_ts_idx
        ON node_samples (project_id, session_id, ts);
    `,
  },
  // Orders the events of a batch that share a `ts` (ADR 0065). NULL in rows stored before
  // it. Without a default, adding it changes the catalog only and rewrites no row.
  {
    id: "0022_events_event_order",
    newColumn: { table: "events", column: "event_order" },
    sql: /* sql */ `
      ALTER TABLE events ADD COLUMN IF NOT EXISTS event_order bigint;
    `,
  },
  {
    id: "0023_node_samples_event_order",
    newColumn: { table: "node_samples", column: "event_order" },
    sql: /* sql */ `
      ALTER TABLE node_samples ADD COLUMN IF NOT EXISTS event_order bigint;
    `,
  },
];

/**
 * Stable advisory-lock key that serializes concurrent boots of several
 * collector instances against one database. DDL is transactional in Postgres,
 * so an interrupted run leaves nothing half done.
 */
const MIGRATION_LOCK_KEY = 0x7570_7469; // "upti"

/** Run `fn` in a transaction that holds the migration lock and has no statement time limit. */
async function migrationTransaction(
  client: PostgresClient,
  onProgress: MigratePostgresOptions["onProgress"],
  fn: (tx: PostgresExecutor) => Promise<void>,
): Promise<void> {
  await client.transaction(async (tx) => {
    // A limit set on the role or the database would cancel a long index build, or the wait
    // for another instance's, on every start.
    await tx.command("SET LOCAL statement_timeout = 0");
    await tx.command("SET LOCAL lock_timeout = 0");
    const [row] = await tx.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_xact_lock(${MIGRATION_LOCK_KEY}) AS locked`,
    );
    if (!row?.locked) {
      onProgress?.("Waiting for another instance to finish the database migrations.");
      await tx.command(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`);
    }
    await fn(tx);
  });
}

/** How long one attempt waits for a table that is in use, and the pause after it. */
const LOCK_WAIT_MS = 2_000;
const LOCK_RETRY_PAUSE_MS = 3_000;

/** SQLSTATE of a statement that waited longer than `lock_timeout`. */
const LOCK_NOT_AVAILABLE = "55P03";

/**
 * Run `fn` like {@link migrationTransaction}, for statements that need a table to
 * themselves. While one waits for a long query or a `pg_dump`, everything that comes after it
 * waits behind it, and so does whoever needs a table the transaction has already locked. That
 * would stop ingest. So a statement waits for {@link LOCK_WAIT_MS} at most. Then the
 * transaction is rolled back, which lets the others through, and starts again.
 */
async function retriedTransaction(
  client: PostgresClient,
  { onProgress, lockTimeoutMs = 120_000 }: MigratePostgresOptions,
  { waiting, failed }: { waiting: string; failed: string },
  fn: (tx: PostgresExecutor) => Promise<void>,
): Promise<void> {
  const wait = Math.max(1, Math.min(LOCK_WAIT_MS, Math.trunc(lockTimeoutMs)));
  // Time spent on another instance's migrations doesn't count.
  let waited = 0;
  for (let attempt = 1; ; attempt += 1) {
    let started = Date.now();
    try {
      await migrationTransaction(client, onProgress, async (tx) => {
        started = Date.now();
        await tx.command(`SET LOCAL lock_timeout = ${wait}`);
        await fn(tx);
      });
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== LOCK_NOT_AVAILABLE) throw error;
      waited += Date.now() - started + LOCK_RETRY_PAUSE_MS;
      if (waited >= lockTimeoutMs) {
        throw new Error(`${failed} Wait for long queries and backups to end, then start again.`, {
          cause: error,
        });
      }
      if (attempt === 1) onProgress?.(waiting);
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_PAUSE_MS));
    }
  }
}

/** The names of the indexes and views, and of the columns as `table.column`, in `schema`. */
async function existingNames(tx: PostgresExecutor, schema: string): Promise<Set<string>> {
  // `to_regnamespace` reads the name like the unquoted one in `CREATE SCHEMA`: in lower case.
  const rows = await tx.query<{ name: string }>(
    `SELECT c.relname AS name
     FROM pg_class c
     WHERE c.relnamespace = to_regnamespace($1) AND c.relkind IN ('i', 'I', 'v')
     UNION ALL
     SELECT c.relname || '.' || a.attname
     FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE c.relnamespace = to_regnamespace($1) AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`,
    [schema],
  );
  return new Set(rows.map((row) => row.name));
}

/**
 * The statements of a migration that have something to do. With `IF NOT EXISTS`, Postgres
 * locks the table before it looks: `CREATE INDEX` against writes, and `ALTER TABLE` against
 * everything. `CREATE OR REPLACE VIEW` locks the view against reads. Without this, every
 * start of a collector would need each table and view for a moment.
 *
 * So a second definition of a view under the same name is never applied. A test makes sure
 * that there is none.
 */
export function pendingStatements(sql: string, existing: ReadonlySet<string>): string[] {
  return sql
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => {
      const index = /^CREATE INDEX IF NOT EXISTS (\w+)/.exec(statement);
      const column = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/.exec(statement);
      const view = /^CREATE OR REPLACE VIEW (\w+)/.exec(statement);
      const name = column ? `${column[1]}.${column[2]}` : (index ?? view)?.[1];
      return statement !== "" && !(name && existing.has(name));
    });
}

/**
 * Apply all Postgres migrations in order, creating the configured schema first.
 * Idempotent — safe to run on every boot, concurrently from multiple instances.
 *
 * The database named in `settings.url` must already exist (creating databases
 * needs a connection to another database and elevated privileges — the
 * docker-compose service and most managed providers create it for you).
 *
 * The migrations share one transaction, except for the index builds marked
 * `slowIndex` and the columns marked `newColumn`. A lock is held until its transaction
 * ends, so a long build in the shared one would stop running collectors from looking up
 * API keys. During a build of its own, they only can't write to that index's table. The
 * build isn't `CONCURRENTLY`: interrupted, that leaves an invalid index, which `IF NOT
 * EXISTS` then skips.
 *
 * On a schema that is up to date, a start waits for no reader. Apart from an index
 * build, a start never keeps other collectors waiting for longer than a few seconds, see
 * {@link retriedTransaction}.
 */
export async function migratePostgres(
  client: PostgresClient,
  settings: PostgresSettings,
  options: MigratePostgresOptions = {},
): Promise<void> {
  const { onProgress } = options;
  const schema = assertSafeIdentifier(settings.schema);
  await retriedTransaction(
    client,
    options,
    {
      waiting: "Waiting for a table that is in use, to migrate the database.",
      failed: "Could not migrate the database, because a table stayed in use.",
    },
    async (tx) => {
      await tx.command(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
      const existing = await existingNames(tx, schema);
      for (const { slowIndex, newColumn, sql } of POSTGRES_MIGRATIONS) {
        if (slowIndex || newColumn) continue;
        for (const statement of pendingStatements(sql, existing)) await tx.command(statement);
      }
    },
  );

  for (const { slowIndex, newColumn, sql } of POSTGRES_MIGRATIONS) {
    if (newColumn) {
      const { table, column } = newColumn;
      await retriedTransaction(
        client,
        options,
        {
          waiting: `Waiting for the table ${table}, which is in use, to add a column.`,
          failed: `Could not add the column ${column} to ${table}, because the table stayed in use.`,
        },
        async (tx) => {
          const existing = await existingNames(tx, schema);
          for (const statement of pendingStatements(sql, existing)) await tx.command(statement);
        },
      );
    }
    if (!slowIndex) continue;
    let started: number | undefined;
    await migrationTransaction(client, onProgress, async (tx) => {
      const pending = pendingStatements(sql, await existingNames(tx, schema));
      if (pending.length === 0) return;
      started = Date.now();
      onProgress?.(`Building the index ${slowIndex}. This can take minutes on a large table.`);
      for (const statement of pending) await tx.command(statement);
    });
    if (started !== undefined) {
      onProgress?.(`Built the index ${slowIndex} in ${Date.now() - started} ms.`);
    }
  }
}
