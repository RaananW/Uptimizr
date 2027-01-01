import { randomUUID } from "node:crypto";
import {
  clampAuditTool,
  type AgentAuditEntry,
  type AgentAuditInput,
  type AuditQueryOptions,
  type AuditSurface,
} from "@uptimizr/db";
import type { ClickhouseClient } from "./client.js";

/**
 * Agent audit log for the single-tenant ClickHouse store (#309, ADR 0051 §7).
 *
 * Mirrors the DuckDB accessors column-for-column. One row per authenticated
 * request made with a non-dashboard API key; `params` is redacted and bounded by
 * the caller before it arrives, and the subject is the key's **id**, never the
 * key or its hash (ADR 0003).
 *
 * The table is append-only (`MergeTree`), so writes are ordinary inserts and the
 * retention sweep is a lightweight delete.
 */

interface AuditReadRow {
  id: string;
  project_id: string;
  key_id: string;
  at_ms: number;
  surface: string;
  tool_or_path: string;
  params: string;
  row_count: number | null;
  duration_ms: number;
  status: number;
}

/**
 * A row's time in epoch ms. Up to 2.4.1, `recordAudit` sent `at` as a bare
 * JSON number of milliseconds, which ClickHouse 26.8 and later read as **seconds**
 * (ClickHouse/ClickHouse#108091). The column holds exactly 1000 times the right
 * value in those rows, so dividing restores it. The two can't be confused: 10^14 ms is
 * the year 5138, and 1000 times any time after March 1973 is above it. `at` is in the
 * table's sorting and partition key, so the rows can't be updated in place.
 */
const AT_MS = `if(toUnixTimestamp64Milli(at) >= 100000000000000,
              intDiv(toUnixTimestamp64Milli(at), 1000), toUnixTimestamp64Milli(at))`;

const AUDIT_COLS = `id, project_id, key_id, ${AT_MS} AS at_ms, surface,
            tool_or_path, params, row_count, duration_ms, status`;

function toEntry(row: AuditReadRow): AgentAuditEntry {
  return {
    id: row.id,
    projectId: row.project_id,
    keyId: row.key_id,
    at: new Date(Number(row.at_ms)),
    surface: row.surface as AuditSurface,
    toolOrPath: row.tool_or_path,
    params: row.params,
    rowCount: row.row_count == null ? null : Number(row.row_count),
    durationMs: Number(row.duration_ms),
    status: Number(row.status),
  };
}

/** Append one audit row. */
export async function recordAudit(client: ClickhouseClient, entry: AgentAuditInput): Promise<void> {
  await client.insert("agent_audit", [
    {
      id: randomUUID(),
      project_id: entry.projectId,
      key_id: entry.keyId,
      // Epoch ms as a **string**, which a `DateTime64(3)` takes as milliseconds. Other forms
      // depend on the server: a JSON number is milliseconds before 26.8 and seconds from 26.8
      // on, `"1767268800.123"` is refused by 24.8 and 25.3 if `date_time_input_format` is
      // `best_effort`, and `"2026-01-01 12:00:00.123"` is read in the server's time zone.
      // It needs 13 digits, so a time from 2001 to 2286. The collector always records "now".
      at: String(entry.at?.getTime() ?? Date.now()),
      surface: entry.surface,
      tool_or_path: clampAuditTool(entry.toolOrPath),
      params: entry.params,
      row_count: entry.rowCount ?? null,
      duration_ms: Math.trunc(entry.durationMs),
      status: Math.trunc(entry.status),
    },
  ]);
}

/** Read a project's audit rows, newest first, within an optional time range. */
export async function listAudit(
  client: ClickhouseClient,
  projectId: string,
  opts: AuditQueryOptions = {},
): Promise<AgentAuditEntry[]> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 1000);
  const params: Record<string, unknown> = { projectId };
  const where = ["project_id = {projectId:String}"];
  if (opts.since != null) {
    where.push(`${AT_MS} >= {since:Int64}`);
    params.since = Math.trunc(opts.since);
  }
  if (opts.until != null) {
    where.push(`${AT_MS} < {until:Int64}`);
    params.until = Math.trunc(opts.until);
  }
  const rows = await client.query<AuditReadRow>(
    `SELECT ${AUDIT_COLS}
       FROM agent_audit
      WHERE ${where.join(" AND ")}
      ORDER BY at_ms DESC
      LIMIT ${limit}`,
    params,
  );
  return rows.map(toEntry);
}

/**
 * Delete audit rows older than `cutoffMs` (epoch ms). ClickHouse's lightweight
 * `DELETE` is asynchronous but idempotent — re-running it over an
 * already-emptied range is a no-op — so the collector can run it on a timer.
 */
export async function pruneAudit(client: ClickhouseClient, cutoffMs: number): Promise<void> {
  await client.command(`DELETE FROM agent_audit WHERE ${AT_MS} < ${Math.trunc(cutoffMs)}`);
}
