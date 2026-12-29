import {
  clickhouseDialect,
  collectEvents,
  nodeSampleRowToEvent,
  rangeConditions,
  readSessionPages,
  reserveEventOrder,
  SESSION_PAGE_ROWS,
  toEventRow,
  toNodeSampleRow,
  type SessionMeta,
  type SessionPageSource,
} from "@uptimizr/db";
import { anyEventSchema, type AnyEvent, type NodeTransformEvent } from "@uptimizr/schema";
import type { ClickhouseClient } from "./client.js";

export type { SessionMeta };

/**
 * Batched insert of validated events. Reuses the shared {@link toEventRow} mapper
 * so the promoted columns match the DuckDB store exactly; rows are written via
 * `JSONEachRow`, with `ts` bound as the naive-UTC literal both engines accept.
 *
 * `node_transform` events (ADR 0027) are split out into the dedicated
 * `node_samples` table rather than the wide `events` table. Both inserts are
 * issued for the same batch; ClickHouse inserts are atomic per block, so each
 * table sees a consistent slice.
 */
export async function insertEvents(
  client: ClickhouseClient,
  events: readonly AnyEvent[],
): Promise<void> {
  if (events.length === 0) return;

  const wideRows: Record<string, unknown>[] = [];
  const nodeRows: Record<string, unknown>[] = [];
  let eventOrder = reserveEventOrder(events.length);
  for (const event of events) {
    const event_order = eventOrder++;
    if (event.type === "node_transform") {
      const row = toNodeSampleRow(event as NodeTransformEvent);
      nodeRows.push({
        project_id: row.project_id,
        session_id: row.session_id,
        ts: row.ts,
        sdk_version: row.sdk_version,
        scene_id: row.scene_id,
        node_id: row.node_id,
        bone_id: row.bone_id,
        position: row.position,
        rotation: row.rotation,
        scale: row.scale,
        child_path: row.child_path,
        event_order,
      });
    } else {
      const row = toEventRow(event);
      // Drop the engine-defaulted `inserted_at`; every other field maps 1:1 to a
      // column (JSONEachRow fills omitted columns from their DEFAULT).
      wideRows.push({
        project_id: row.project_id,
        session_id: row.session_id,
        visitor_id: row.visitor_id,
        event_type: row.event_type,
        ts: row.ts,
        sdk_version: row.sdk_version,
        url: row.url,
        scene_id: row.scene_id,
        source: row.source,
        handedness: row.handedness,
        source_id: row.source_id,
        ray_origin: row.ray_origin,
        ray_direction: row.ray_direction,
        position: row.position,
        direction: row.direction,
        hit_point: row.hit_point,
        screen: row.screen,
        mesh: row.mesh,
        fps: row.fps,
        visible_ms: row.visible_ms,
        centered_ms: row.centered_ms,
        screen_fraction: row.screen_fraction,
        texture_bytes: row.texture_bytes,
        geometry_bytes: row.geometry_bytes,
        triangles: row.triangles,
        vertices: row.vertices,
        js_heap_bytes: row.js_heap_bytes,
        cap_from: row.cap_from,
        cap_to: row.cap_to,
        frame_time_ms: row.frame_time_ms,
        frame_time_p95_ms: row.frame_time_p95_ms,
        long_frames: row.long_frames,
        dpr: row.dpr,
        render_scale: row.render_scale,
        fov: row.fov,
        aspect: row.aspect,
        near: row.near,
        name: row.name,
        payload: row.payload,
        event_order,
      });
    }
  }

  if (wideRows.length > 0) await client.insert("events", wideRows);
  if (nodeRows.length > 0) await client.insert("node_samples", nodeRows);
}

/** Raw `node_samples` row shape as read back from ClickHouse. */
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

/** An epoch-ms value as a ClickHouse `DateTime64(3)`. */
const timestampAt = (epochMs: number) =>
  `fromUnixTimestamp64Milli(toInt64(${Math.trunc(epochMs)}))`;

/** The queries behind a paged session read (ADR 0063). */
function sessionPageSource(
  client: ClickhouseClient,
  projectId: string,
  sessionId: string,
): SessionPageSource {
  return {
    async pageEnds(pageRows) {
      const rows = await client.query<{ ts_ms: number }>(
        `SELECT toUnixTimestamp64Milli(ts) AS ts_ms FROM (
           SELECT ts, row_number() OVER (ORDER BY ts) AS n FROM (
             SELECT ts FROM events WHERE project_id = {projectId:String} AND session_id = {sessionId:String}
             UNION ALL
             SELECT ts FROM node_samples WHERE project_id = {projectId:String} AND session_id = {sessionId:String}
           ) AS stored
         ) AS numbered
         WHERE n % {pageRows:UInt32} = 0
         ORDER BY ts ASC`,
        { projectId, sessionId, pageRows },
      );
      return rows.map((row) => row.ts_ms);
    },

    async events(range) {
      const rows = await client.query<{ payload: string }>(
        `SELECT payload FROM events
         WHERE project_id = {projectId:String} AND session_id = {sessionId:String}${rangeConditions(range, timestampAt)}
         ORDER BY ts ASC, ${clickhouseDialect.storedOrder("mixed")}, payload`,
        { projectId, sessionId },
      );
      const events: AnyEvent[] = [];
      for (const row of rows) {
        const parsed = anyEventSchema.safeParse(JSON.parse(row.payload));
        if (parsed.success) events.push(parsed.data);
      }
      return events;
    },

    async nodeSamples(range) {
      const rows = await client.query<NodeSampleReadRow>(
        `SELECT toUnixTimestamp64Milli(ts) AS ts_ms, sdk_version, scene_id, node_id, bone_id,
                child_path, position, rotation, scale
         FROM node_samples
         WHERE project_id = {projectId:String} AND session_id = {sessionId:String}${rangeConditions(range, timestampAt)}
         ORDER BY ts ASC, ${clickhouseDialect.storedOrder("single")}, node_id, bone_id, child_path`,
        { projectId, sessionId },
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
  client: ClickhouseClient,
  projectId: string,
  sessionId: string,
  pageRows = SESSION_PAGE_ROWS,
): AsyncGenerator<AnyEvent> {
  return readSessionPages(sessionPageSource(client, projectId, sessionId), pageRows);
}

/** {@link streamSessionEvents}, collected into an array. */
export function getSessionEvents(
  client: ClickhouseClient,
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
  client: ClickhouseClient,
  projectId: string,
  sessionId: string,
): Promise<SessionMeta | null> {
  const rows = await client.query<{ payload: string; ts: string }>(
    `SELECT payload, toString(ts) AS ts FROM events
     WHERE project_id = {projectId:String} AND session_id = {sessionId:String}
       AND event_type = 'session_start'
     ORDER BY ts ASC
     LIMIT 1`,
    { projectId, sessionId },
  );
  const row = rows[0];
  if (!row) return null;

  const parsed = anyEventSchema.safeParse(JSON.parse(row.payload));
  const event = parsed.success && parsed.data.type === "session_start" ? parsed.data : undefined;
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
 *
 * Uses the same lightweight `DELETE` as `pruneAudit`: rows stop being visible
 * at once and leave disk when their parts next merge.
 */
export async function pruneEvents(client: ClickhouseClient, cutoffMs: number): Promise<void> {
  const before = `toUnixTimestamp64Milli(ts) < ${Math.trunc(cutoffMs)}`;
  await client.command(`DELETE FROM events WHERE ${before}`);
  await client.command(`DELETE FROM node_samples WHERE ${before}`);
}
