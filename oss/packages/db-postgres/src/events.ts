import {
  collectEvents,
  nodeSampleRowToEvent,
  postgresDialect,
  rangeConditions,
  readSessionPages,
  reserveEventOrder,
  SESSION_PAGE_ROWS,
  toEventRow,
  toNodeSampleRow,
  type EventRow,
  type NodeSampleRow,
  type SessionMeta,
  type SessionPageSource,
} from "@uptimizr/db";
import { anyEventSchema, type AnyEvent, type NodeTransformEvent } from "@uptimizr/schema";
import type { PostgresClient, PostgresExecutor } from "./client.js";

export type { SessionMeta };

/**
 * Column order of the wide `events` table as written by {@link insertEvents}
 * (migrations `0001_events` and `0022_events_event_order`; `inserted_at` is engine-defaulted).
 */
const EVENT_COLUMNS = [
  "project_id",
  "session_id",
  "visitor_id",
  "event_type",
  "ts",
  "sdk_version",
  "url",
  "scene_id",
  "source",
  "handedness",
  "source_id",
  "ray_origin",
  "ray_direction",
  "position",
  "direction",
  "hit_point",
  "screen",
  "mesh",
  "fps",
  "visible_ms",
  "centered_ms",
  "screen_fraction",
  "texture_bytes",
  "geometry_bytes",
  "triangles",
  "vertices",
  "js_heap_bytes",
  "cap_from",
  "cap_to",
  "frame_time_ms",
  "frame_time_p95_ms",
  "long_frames",
  "dpr",
  "render_scale",
  "fov",
  "aspect",
  "near",
  "name",
  "payload",
  "event_order",
] as const satisfies ReadonlyArray<keyof EventRow | "event_order">;

/** Column order of `node_samples` as written by {@link insertEvents}. */
const NODE_SAMPLE_COLUMNS = [
  "project_id",
  "session_id",
  "ts",
  "sdk_version",
  "scene_id",
  "node_id",
  "bone_id",
  "position",
  "rotation",
  "scale",
  "child_path",
  "event_order",
] as const satisfies ReadonlyArray<keyof NodeSampleRow | "event_order">;

/**
 * Rows per multi-row `INSERT`. Postgres caps a statement at 65535 bound
 * parameters; 39 columns × 500 rows stays well under it.
 */
const INSERT_CHUNK_ROWS = 500;

/**
 * Multi-row `INSERT INTO table (cols) VALUES ($1,…),($n,…)` in chunks. Column
 * types are taken from the target table, so `pg`'s text encoding of arrays
 * (`{1,2,3}`), timestamps (naive-UTC strings) and JSON needs no explicit casts.
 */
async function insertRows(
  tx: PostgresExecutor,
  table: string,
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): Promise<void> {
  for (let start = 0; start < rows.length; start += INSERT_CHUNK_ROWS) {
    const chunk = rows.slice(start, start + INSERT_CHUNK_ROWS);
    const values: unknown[] = [];
    const tuples = chunk.map((row) => {
      const placeholders = columns.map((col) => `$${values.push(row[col])}`);
      return `(${placeholders.join(", ")})`;
    });
    await tx.query(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES ${tuples.join(", ")}`,
      values,
    );
  }
}

/**
 * Batched insert of validated events. Reuses the shared {@link toEventRow} mapper
 * so the promoted columns match the DuckDB store exactly; `ts` is bound as the
 * naive-UTC literal every engine accepts and `payload` lands in `jsonb`.
 *
 * `node_transform` events (ADR 0027) are split out into the dedicated
 * `node_samples` table rather than the wide `events` table. Both inserts run in
 * one transaction, so a batch is never partially applied.
 */
export async function insertEvents(
  client: PostgresClient,
  events: readonly AnyEvent[],
): Promise<void> {
  if (events.length === 0) return;

  const wideRows: Record<string, unknown>[] = [];
  const nodeRows: Record<string, unknown>[] = [];
  let eventOrder = reserveEventOrder(events.length);
  for (const event of events) {
    const event_order = eventOrder++;
    if (event.type === "node_transform") {
      nodeRows.push({ ...toNodeSampleRow(event as NodeTransformEvent), event_order });
    } else {
      wideRows.push({ ...toEventRow(event), event_order });
    }
  }

  await client.transaction(async (tx) => {
    if (wideRows.length > 0) await insertRows(tx, "events", EVENT_COLUMNS, wideRows);
    if (nodeRows.length > 0) await insertRows(tx, "node_samples", NODE_SAMPLE_COLUMNS, nodeRows);
  });
}

/** Raw `node_samples` row shape as read back from Postgres. */
interface NodeSampleReadRow {
  ts_ms: number;
  sdk_version: string;
  scene_id: string;
  node_id: string;
  bone_id: string;
  child_path: string;
  position: number[];
  rotation: number[];
  scale: number[];
}

/**
 * `pg` parses `jsonb` columns into objects already; accept a JSON string too so
 * the mapper is robust to a `text`-typed projection.
 */
function parsePayload(payload: unknown): AnyEvent | undefined {
  const value = typeof payload === "string" ? JSON.parse(payload) : payload;
  const parsed = anyEventSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** An epoch-ms parameter as a naive-UTC `timestamp`. */
const epochToTimestamp = (param: string) =>
  `to_timestamp(${param}::double precision / 1000) AT TIME ZONE 'utc'`;

/** The queries behind a paged session read (ADR 0063). */
function sessionPageSource(
  client: PostgresClient,
  projectId: string,
  sessionId: string,
): SessionPageSource {
  return {
    async pageEnds(pageRows) {
      const rows = await client.query<{ ts_ms: number }>(
        `SELECT (EXTRACT(EPOCH FROM ts) * 1000)::bigint AS ts_ms FROM (
           SELECT ts, row_number() OVER (ORDER BY ts) AS n FROM (
             SELECT ts FROM events WHERE project_id = $1 AND session_id = $2
             UNION ALL
             SELECT ts FROM node_samples WHERE project_id = $1 AND session_id = $2
           ) AS stored
         ) AS numbered
         WHERE n % $3 = 0
         ORDER BY ts ASC`,
        [projectId, sessionId, pageRows],
      );
      return rows.map((row) => row.ts_ms);
    },

    async events(range) {
      const params: unknown[] = [projectId, sessionId];
      const inRange = rangeConditions(range, (ms) => epochToTimestamp(`$${params.push(ms)}`));
      const rows = await client.query<{ payload: unknown }>(
        `SELECT payload FROM events
         WHERE project_id = $1 AND session_id = $2${inRange}
         ORDER BY ts ASC, ${postgresDialect.storedOrder("mixed")}`,
        params,
      );
      const events: AnyEvent[] = [];
      for (const row of rows) {
        const event = parsePayload(row.payload);
        if (event) events.push(event);
      }
      return events;
    },

    async nodeSamples(range) {
      const params: unknown[] = [projectId, sessionId];
      const inRange = rangeConditions(range, (ms) => epochToTimestamp(`$${params.push(ms)}`));
      const rows = await client.query<NodeSampleReadRow>(
        `SELECT (EXTRACT(EPOCH FROM ts) * 1000)::bigint AS ts_ms, sdk_version, scene_id, node_id, bone_id,
                child_path, position, rotation, scale
         FROM node_samples
         WHERE project_id = $1 AND session_id = $2${inRange}
         ORDER BY ts ASC, ${postgresDialect.storedOrder("single")}`,
        params,
      );
      return rows.map((row) =>
        nodeSampleRowToEvent(
          {
            project_id: projectId,
            session_id: sessionId,
            sdk_version: row.sdk_version,
            scene_id: row.scene_id,
            node_id: row.node_id,
            bone_id: row.bone_id,
            child_path: row.child_path,
            position: row.position ?? [],
            rotation: row.rotation ?? [],
            scale: row.scale ?? [],
          },
          row.ts_ms,
        ),
      );
    },
  };
}

/**
 * Read a session for replay, one event at a time in `ts` order (the path behind the
 * collector's NDJSON replay response, ADR 0015). Rows are read page by page, so a
 * long session is never held in memory as a whole (ADR 0063). Each payload is
 * validated again, because one stored by an older version may no longer fit the
 * schema; such rows are skipped.
 *
 * Merges the wide `events` table with the dedicated `node_samples` table (ADR 0027
 * §9). Gated upstream by `ENABLE_RAW_SESSION_RETENTION` (ADR 0003): this function
 * does not enforce it.
 */
export function streamSessionEvents(
  client: PostgresClient,
  projectId: string,
  sessionId: string,
  pageRows = SESSION_PAGE_ROWS,
): AsyncGenerator<AnyEvent> {
  return readSessionPages(sessionPageSource(client, projectId, sessionId), pageRows);
}

/** {@link streamSessionEvents}, collected into an array. */
export function getSessionEvents(
  client: PostgresClient,
  projectId: string,
  sessionId: string,
): Promise<AnyEvent[]> {
  return collectEvents(streamSessionEvents(client, projectId, sessionId));
}

/**
 * Read a session's stored metadata (`device`/`scene`/`user`) from its
 * `session_start` event. Returns `null` when the session has no start event.
 */
export async function getSessionMeta(
  client: PostgresClient,
  projectId: string,
  sessionId: string,
): Promise<SessionMeta | null> {
  const rows = await client.query<{ payload: unknown; ts: string }>(
    `SELECT payload, CAST(ts AS TEXT) AS ts FROM events
     WHERE project_id = $1 AND session_id = $2
       AND event_type = 'session_start'
     ORDER BY ts ASC
     LIMIT 1`,
    [projectId, sessionId],
  );
  const row = rows[0];
  if (!row) return null;

  const parsed = parsePayload(row.payload);
  const event = parsed?.type === "session_start" ? parsed : undefined;
  return {
    sessionId,
    startedAt: row.ts,
    device: event?.device,
    scene: event?.scene,
    user: event?.user,
  };
}

/**
 * Delete stored events older than `cutoffMs` (epoch ms): the
 * `EVENT_RETENTION_DAYS` sweep (ADR 0052). A `node_transform` event lives in
 * `node_samples` rather than `events` (ADR 0027), so both tables are pruned;
 * leaving either behind would keep raw per-session data past the window.
 *
 * Compares `ts`, the column every aggregate filters on, so aggregates lose
 * exactly the purged rows. Idempotent, so the collector can run it on a timer; a
 * partial failure is finished by the next sweep.
 */
export async function pruneEvents(client: PostgresClient, cutoffMs: number): Promise<void> {
  const cutoff = Math.trunc(cutoffMs);
  const before = `ts < ${epochToTimestamp("$1")}`;
  await client.query(`DELETE FROM events WHERE ${before}`, [cutoff]);
  await client.query(`DELETE FROM node_samples WHERE ${before}`, [cutoff]);
}
