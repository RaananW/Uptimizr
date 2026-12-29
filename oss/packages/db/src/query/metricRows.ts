/**
 * From the rows a metric's builder returns to the rows the metric answers with.
 *
 * For most metrics these are the same. Two builders leave a step to TypeScript, and a
 * store's own method for the metric does that step. A store's generic `runMetric` runs any
 * metric by id, so it does the same step here.
 */

import type { MetricId } from "@uptimizr/metrics";
import { foldCustomEventVocabulary } from "./customEventVocabulary.js";
import type { CustomEventVocabularySampleRow, VariantLeaderboardCountsRow } from "./types.js";
import { foldVariantLeaderboard } from "./variantLeaderboard.js";

type Row = Record<string, unknown>;

/**
 * Finish the rows of `metric`, so that they have the columns of its registry `row`. The rows
 * of a metric whose builder returns those already pass through untouched.
 */
export function foldMetricRows(metric: MetricId, rows: Row[]): Row[] {
  switch (metric) {
    case "custom_event_vocabulary":
      return foldCustomEventVocabulary(
        rows as unknown as readonly CustomEventVocabularySampleRow[],
      ) as unknown as Row[];
    case "variant_leaderboard":
      return foldVariantLeaderboard(
        rows as unknown as readonly VariantLeaderboardCountsRow[],
      ) as unknown as Row[];
    default:
      return rows;
  }
}
