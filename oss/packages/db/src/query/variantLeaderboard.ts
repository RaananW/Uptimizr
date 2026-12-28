/**
 * Judging each named variant against **the rest** (#365).
 *
 * `buildVariantLeaderboard` (in `aggregations.ts`) does the counting: views,
 * sessions and conversions per variant, plus the two sides of the comparison.
 * This module turns those counts into a p-value and an interval. It is the same
 * split every insight primitive uses (ADR 0051 §4): statistics never run in SQL,
 * so no two engines can disagree about them.
 *
 * It runs where a store hands its rows over, beside the numeric coercion, and
 * not in the route: the query DSL and the in-browser demo read the same
 * aggregation without going through `/api/v1/variant-leaderboard`.
 *
 * ## What is compared
 *
 * Of the variants named in `testVariants`: the sessions that **started** with this
 * one, against the sessions that started with another. A session that converted before
 * its first named variant is on neither side, so the starting variant is always
 * settled first. Which variants a session views after that depends on whether it
 * converted, so "viewed it or not" is no basis for a test. The four counts are in the row, because
 * `conversions / sessions` is about everybody who viewed it.
 *
 * This is the effect of **starting** on a variant, not a verdict on the variant.
 * Where visitors move through variants in a set order, it can credit one for the
 * variant that follows it.
 *
 * ## When there is no number
 *
 * `p` is `null` and `ci95` is `[null, null]`, always together, when
 *
 * - the row's variant is not in `testVariants`, or there is no `conversion`;
 * - one side is empty: nobody started with this variant, or everybody did;
 * - an expected count is below {@link VARIANT_TEST_MIN_EXPECTED}.
 *
 * The expected count covers the interval as well as the p-value on purpose. One
 * session converting out of one, against none out of three, has a 95% interval
 * of [0.03, 1]: it excludes 0, so printing it would announce a winner from four
 * sessions.
 */

import type { MetricId } from "@uptimizr/metrics";
import { SIGNIFICANCE_PRECISION, twoProportionTest } from "../insights/significance.js";
import { round } from "../insights/stats.js";
import type { VariantLeaderboardCountsRow, VariantLeaderboardRow } from "./types.js";

/**
 * The smallest **expected** count, in any of the four cells (converted or not,
 * this variant or the rest), at which a comparison is still reported. Five is the
 * usual textbook floor for the normal approximation behind the z-test.
 */
export const VARIANT_TEST_MIN_EXPECTED = 5;

/** Is there enough data for the comparison to mean anything? False for an empty rest. */
function isTestable(
  conversions: number,
  sessions: number,
  restConversions: number,
  restSessions: number,
): boolean {
  if (!(sessions > 0) || !(restSessions > 0)) return false;
  const total = sessions + restSessions;
  const converted = conversions + restConversions;
  // The smallest expected count is this product over `total`. Multiplied out, it
  // compares integers, so a count of exactly five is never rounded below five.
  const smallestCell = Math.min(sessions, restSessions) * Math.min(converted, total - converted);
  return smallestCell >= VARIANT_TEST_MIN_EXPECTED * total;
}

/** Add `p` and `ci95` to the counted rows, in the order the query ranked them. */
export function foldVariantLeaderboard(
  rows: readonly VariantLeaderboardCountsRow[],
): VariantLeaderboardRow[] {
  return rows.map((row) => {
    const { started_sessions, started_conversions, rest_sessions, rest_conversions } = row;
    if (
      started_sessions == null ||
      started_conversions == null ||
      rest_sessions == null ||
      rest_conversions == null ||
      !isTestable(started_conversions, started_sessions, rest_conversions, rest_sessions)
    ) {
      return { ...row, p: null, ci95: [null, null] };
    }
    const { p, ci95 } = twoProportionTest(
      started_conversions,
      started_sessions,
      rest_conversions,
      rest_sessions,
    );
    return {
      ...row,
      p: round(p, SIGNIFICANCE_PRECISION),
      ci95: [round(ci95[0], SIGNIFICANCE_PRECISION), round(ci95[1], SIGNIFICANCE_PRECISION)],
    };
  });
}

/**
 * The same fold for a store's generic `runMetric`, which runs any metric by id:
 * leaderboard rows are judged, every other metric's rows pass through untouched.
 */
export function foldMetricRows(
  metric: MetricId,
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  if (metric !== "variant_leaderboard") return rows;
  return foldVariantLeaderboard(
    rows as unknown as readonly VariantLeaderboardCountsRow[],
  ) as unknown as Record<string, unknown>[];
}
