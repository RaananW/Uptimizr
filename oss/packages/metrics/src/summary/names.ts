/**
 * What a ranked summary calls its rows.
 *
 * A name has to say which row is meant, so no two different rows may share one. The metric's
 * `label` column is enough for a leaderboard of meshes, but not for one row per mesh *and* input
 * source. Such a metric declares `rowKey`, and a query that regroups a metric names `dimensions`.
 */

import { dimensionColumn, genericDimensions } from "../query.js";
import type { ColumnUnit, DimensionId, MetricDefinition } from "../registry.js";
import { groupLabel, labelColumn } from "./columns.js";
import { humanizeColumn, UNATTRIBUTED } from "./format.js";

type Row = Readonly<Record<string, unknown>>;

/** The name of a row. `alphabetical` orders rows that are tied on the measure. */
export interface RowName {
  name: string;
  alphabetical: readonly string[];
}

/** More parts than this are too long to read, so only those that are needed are used. */
const MAX_PARTS = 3;

/**
 * The dimensions a regrouped result has to be named by, because the metric's own label
 * column is missing from its rows or doesn't tell them apart. `undefined` when the rows are
 * the metric's own (the caller asked for no grouping), or when that column does name them.
 */
export function regroupedBy(
  metric: MetricDefinition,
  dimensions: readonly string[] | undefined,
): readonly DimensionId[] | undefined {
  if (metric.genericGroupBy == null || dimensions == null || dimensions.length === 0) {
    return undefined;
  }
  const asked = [...new Set(dimensions as readonly DimensionId[])];
  const byOwnLabel = asked.every(
    (dimension) => dimensionColumn(metric, dimension) === labelColumn(metric)?.[0],
  );
  return byOwnLabel ? undefined : asked;
}

/** The title of a result. That of the metric describes its own rows, so other groups are added. */
export function titleOf(metric: MetricDefinition, regrouped?: readonly DimensionId[]): string {
  return regrouped == null ? metric.title : `${metric.title} (grouped by ${regrouped.join(", ")})`;
}

/** Joined, a missing value needs a word, or nothing shows which one is missing. Alone, it is `""`. */
function join(row: Row, columns: readonly string[]): string {
  return groupLabel(row, columns, columns.length > 1 ? UNATTRIBUTED : "");
}

/**
 * A value as one part of a name. A time is written as a date. A bare number or boolean says
 * nothing next to other parts, so it gets the name of its column: `door · bucket 3`.
 */
function partOf(column: string, value: unknown, unit: ColumnUnit | undefined): unknown {
  if (typeof value === "number") {
    const isTime = unit === "epoch-ms" || unit === "timestamp";
    const date = isTime ? new Date(value) : undefined;
    // Never shortened, so that names sort by time.
    if (date != null && !Number.isNaN(date.getTime())) return date.toISOString();
    return `${humanizeColumn(column)} ${value}`;
  }
  // `is_mobile` reaches the API as text.
  if (typeof value === "boolean" || value === "true" || value === "false") {
    return `${humanizeColumn(column)} ${String(value)}`;
  }
  return value;
}

/**
 * The columns of a long key that this result needs, taken in the order of the key: one is
 * left out when it differs between no two rows that would otherwise share a name.
 */
function neededColumns(rows: readonly Row[], key: readonly string[]): readonly string[] {
  const needed = key.slice(0, 1);
  for (const column of key.slice(1)) {
    const seen = new Map<string, string>();
    const splits = rows.some((row) => {
      const name = join(row, needed);
      const value = String(row[column] ?? "");
      const other = seen.get(name);
      seen.set(name, value);
      return other != null && other !== value;
    });
    if (splits) needed.push(column);
  }
  return needed;
}

/** Names every row of a ranked result, in the order the rows came. */
export function nameRows(
  metric: MetricDefinition,
  rows: readonly Row[],
  dimensions: readonly string[] | undefined,
): RowName[] {
  const regrouped = regroupedBy(metric, dimensions);
  if (regrouped != null) {
    const columns = regrouped.map((dimension) => dimensionColumn(metric, dimension));
    return rows.map((row) => {
      const name = join(row, columns);
      return { name, alphabetical: [name] };
    });
  }

  const label = labelColumn(metric)?.[0];
  const labels = label == null ? [] : [label];
  // A regroupable metric that was asked for its label alone, or for no dimension at all,
  // returns rows without the other columns of its key.
  const ownRows = dimensions == null || genericDimensions(metric).length === 0;
  const key = (ownRows ? metric.rowKey : undefined) ?? labels;
  const columns = key.length > MAX_PARTS ? neededColumns(rows, key) : key;
  return rows.map((row) => {
    const own = join(row, labels);
    if (columns.length < 2) return { name: own, alphabetical: [own] };
    const parts = columns.map((column) => [
      column,
      partOf(column, row[column], metric.columns[column]?.unit),
    ]);
    const name = join(Object.fromEntries(parts) as Row, columns);
    return { name, alphabetical: [own, name] };
  });
}
