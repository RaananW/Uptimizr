/**
 * Judging each variant against **the rest** (#365).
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
 * The sessions that viewed the variant, against the sessions that viewed another
 * variant and never this one. Every session is on one side only, which is what a
 * two-proportion test assumes. On both sides a session converted if it did so at
 * or after its first variant.
 *
 * ## When there is no number
 *
 * `p` is `null` and `ci95` is `[null, null]`, always together, when
 *
 * - no `conversion` predicate was given;
 * - the row is the conversion event itself;
 * - nobody is left to compare with: there is no other variant, or every session
 *   viewed this one;
 * - an expected count is below {@link VARIANT_TEST_MIN_EXPECTED};
 * - the test finds a difference that the row's own rate doesn't show.
 *
 * The expected count covers the interval as well as the p-value on purpose. One
 * session converting out of one, against none out of three, has a 95% interval
 * of [0.03, 1]: it excludes 0, so printing it would announce a winner from four
 * sessions.
 *
 * The last one is about order. `conversions` counts from the first view of the
 * variant, the test from the session's first variant. An event that follows the
 * conversion, such as `purchase_confirmed`, has 0 conversions in its row and
 * nearly all of them in the test, which would call it the best variant of all.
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

/** Does the interval name a direction that the row's own difference doesn't share? */
function contradictsRow(
  [low, high]: readonly [number | null, number | null],
  rowDifference: number,
): boolean {
  if (low == null || high == null) return false;
  return (low > 0 && rowDifference <= 0) || (high < 0 && rowDifference >= 0);
}

/**
 * Turn the counted rows into leaderboard rows: replace `tested_conversions`,
 * `rest_sessions` and `rest_conversions` with `p` and `ci95`, in the order the
 * query ranked them.
 *
 * The counts are read with `Number()` because these three columns are not in the
 * registry row, so the numeric coercion at the store edge leaves them alone and
 * some drivers hand a 64-bit sum over as a string.
 */
export function foldVariantLeaderboard(
  rows: readonly VariantLeaderboardCountsRow[],
): VariantLeaderboardRow[] {
  return rows.map(({ tested_conversions, rest_sessions, rest_conversions, ...row }) => {
    const untested: VariantLeaderboardRow = { ...row, p: null, ci95: [null, null] };
    if (tested_conversions == null || rest_sessions == null || rest_conversions == null) {
      return untested;
    }
    const sessions = Number(row.sessions);
    const conversions = Number(tested_conversions);
    const restSessions = Number(rest_sessions);
    const restConversions = Number(rest_conversions);
    if (!isTestable(conversions, sessions, restConversions, restSessions)) return untested;
    const test = twoProportionTest(conversions, sessions, restConversions, restSessions);
    const rowDifference = Number(row.conversions) / sessions - restConversions / restSessions;
    if (contradictsRow(test.ci95, rowDifference)) return untested;
    return {
      ...row,
      p: round(test.p, SIGNIFICANCE_PRECISION),
      ci95: [
        round(test.ci95[0], SIGNIFICANCE_PRECISION),
        round(test.ci95[1], SIGNIFICANCE_PRECISION),
      ],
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
