/**
 * Keeps the rows of a store to the columns their metric declares.
 *
 * A metric's own endpoint serialises through the registry `row`, which leaves out every other
 * column. The query endpoint serves any metric, so its response schema can't name the columns.
 * It uses this instead. Only the names of columns are checked, not the values inside them.
 */

import { genericResultColumns } from "@uptimizr/db";
import type { DimensionId, MetricDefinition, QueryTier } from "@uptimizr/metrics";

type Row = Record<string, unknown>;

/** The metric's own columns or, for a regrouped query, its dimensions and measures instead. */
export function declaredColumns(
  metric: MetricDefinition,
  tier: QueryTier,
  dimensions: readonly DimensionId[],
): ReadonlySet<string> {
  return new Set(
    tier === "generic" ? genericResultColumns(metric, dimensions) : Object.keys(metric.row.shape),
  );
}

/**
 * The rows with only these columns, and the names of the ones left out. Returns the input
 * array itself if there are none, and copies only the rows that had one.
 */
export function keepDeclaredColumns(
  rows: Row[],
  columns: ReadonlySet<string>,
): { rows: Row[]; dropped: string[] } {
  const dropped = new Set<string>();
  let out: Row[] | undefined;
  rows.forEach((row, index) => {
    const extra = Object.keys(row).filter((column) => !columns.has(column));
    if (extra.length === 0) return;
    for (const column of extra) dropped.add(column);
    out ??= [...rows];
    out[index] = Object.fromEntries(Object.entries(row).filter(([column]) => columns.has(column)));
  });
  return { rows: out ?? rows, dropped: [...dropped] };
}
