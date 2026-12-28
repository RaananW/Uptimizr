/**
 * Checks the rows an engine returned for a parity case against the registry
 * (ADR 0051 §1), so that every store's suite does it and not only DuckDB's.
 */

import { getMetric, type MetricId } from "@uptimizr/metrics";
import { foldCustomEventVocabulary } from "../query/customEventVocabulary.js";
import type { CustomEventVocabularySampleRow, QuerySpec } from "../query/types.js";
import { foldMetricRows } from "../query/variantLeaderboard.js";
import { GENERIC_PARITY_CASE_NAMES, type ParityCase } from "./cases.js";
import type { ParityRow } from "./compare.js";

/**
 * The rows the **API** serves for a metric, given the rows its builder produced.
 *
 * For all but two metrics these are the same thing, and the registry `row` schema
 * describes the builder output directly. `custom_event_vocabulary` is an exception
 * (ADR 0051 §5): its SQL emits the per-name totals repeated across the sampled raw
 * payloads, which `foldCustomEventVocabulary` turns into one row per name.
 * `variant_leaderboard` is the other: the query counts and `foldMetricRows` adds
 * the statistics (#365).
 */
export function parityApiRows(metric: MetricId, rows: readonly ParityRow[]): ParityRow[] {
  if (metric !== "custom_event_vocabulary") return foldMetricRows(metric, [...rows]);
  return foldCustomEventVocabulary(
    rows as unknown as readonly CustomEventVocabularySampleRow[],
  ) as unknown as ParityRow[];
}

/**
 * Compare a case's rows with the registry `row` schema of the metric its spec is
 * tagged with. Returns readable differences; an empty list means they fit.
 *
 * Two kinds of case have no row schema to compare with and always pass: a generic
 * group-by (#304), whose columns are the dimensions that were asked for, and the
 * insight bucket series, which is an input and carries no metric tag.
 */
export function diffRowSchema(
  parityCase: ParityCase,
  spec: QuerySpec,
  rows: readonly ParityRow[],
): string[] {
  if (spec.metric == null || GENERIC_PARITY_CASE_NAMES.includes(parityCase.name)) return [];
  const metric = getMetric(spec.metric);
  if (metric == null) return [`metric "${spec.metric}" is not in the registry`];
  const errors: string[] = [];
  parityApiRows(metric.id, rows).forEach((row, i) => {
    const extra = Object.keys(row).filter((column) => !(column in metric.row.shape));
    if (extra.length > 0) errors.push(`row ${i}: undeclared columns ${extra.join(", ")}`);
    const parsed = metric.row.safeParse(row);
    if (!parsed.success) errors.push(`row ${i}: ${JSON.stringify(parsed.error.issues)}`);
  });
  return errors;
}
