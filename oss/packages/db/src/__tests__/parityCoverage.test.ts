/**
 * Fails when an aggregation or an event channel has no parity case (#321).
 *
 * The parity suites compare the engines only on what the shared fixtures and cases
 * reach. A builder without a case, a case over no events or a column that is always
 * NULL, 0 or empty would go unnoticed there, because every engine agrees about nothing.
 *
 * To fix a failure, add the event to `CHANNEL_EVENTS` in `parity/fixtures.ts` or a
 * case to `parity/cases.ts`, with a golden worked out by hand from the fixtures.
 */

import { describe, expect, it } from "vitest";
import { EVENT_TYPES, anyEventSchema } from "@uptimizr/schema";
import {
  AGGREGATION_BUILDER_NAMES,
  metricForBuilder,
  type AggregationBuilderName,
  type MetricId,
} from "@uptimizr/metrics";
import { GENERIC_PARITY_CASE_NAMES, PARITY_CASES } from "../parity/cases.js";
import { PARITY_EVENTS } from "../parity/fixtures.js";
import { duckdbDialect } from "../query/duckdbDialect.js";

/** Columns that TypeScript adds to the rows, so no engine returns them. */
const FOLDED_COLUMNS: Partial<Record<MetricId, readonly string[]>> = {
  custom_event_vocabulary: ["props"],
  variant_leaderboard: ["p", "ci95"],
};

/** Whether a golden value shows that an engine read something. A count of nothing is 0. */
const isValue = (value: unknown) => value != null && value !== 0 && value !== "";

/** The cases that run a builder and find something, by the metric of that builder. */
function casesWithRows(builder: AggregationBuilderName) {
  const metric = metricForBuilder(builder)?.id;
  return PARITY_CASES.filter(
    (parityCase) =>
      parityCase.golden.length > 0 &&
      // These run the shared group-by instead of the metric's builder.
      !GENERIC_PARITY_CASE_NAMES.includes(parityCase.name) &&
      parityCase.build(duckdbDialect).metric === metric,
  );
}

describe("parity coverage", () => {
  it("seeds every event type", () => {
    const seeded = new Set<string>(PARITY_EVENTS.map((event) => event.type));
    const missing = EVENT_TYPES.filter((type) => !seeded.has(type));
    expect(missing, `event types with no parity fixture: ${missing.join(", ")}`).toEqual([]);
  });

  it("seeds only events the collector would accept", () => {
    const invalid = PARITY_EVENTS.flatMap((event) => {
      const parsed = anyEventSchema.safeParse(event);
      return parsed.success
        ? []
        : [`${event.sessionId} ${event.type}: ${JSON.stringify(parsed.error.issues)}`];
    });
    expect(invalid, invalid.join("\n")).toEqual([]);
  });

  it("has a case with rows for every aggregation", () => {
    const missing = AGGREGATION_BUILDER_NAMES.filter((name) => casesWithRows(name).length === 0);
    expect(missing, `builders with no parity case: ${missing.join(", ")}`).toEqual([]);
  });

  it("compares a value in every column of every aggregation", () => {
    const missing: string[] = [];
    for (const builder of AGGREGATION_BUILDER_NAMES) {
      const metric = metricForBuilder(builder)!;
      const covered = new Set<string>(FOLDED_COLUMNS[metric.id]);
      for (const parityCase of casesWithRows(builder)) {
        // Left out of the comparison on purpose, each with its reason.
        for (const column of parityCase.ignoreColumns ?? []) covered.add(column);
        for (const row of parityCase.golden) {
          for (const [column, value] of Object.entries(row))
            if (isValue(value)) covered.add(column);
        }
      }
      for (const column of Object.keys(metric.row.shape)) {
        if (!covered.has(column)) missing.push(`${builder}.${column}`);
      }
    }
    expect(missing, `columns no golden has a value for: ${missing.join(", ")}`).toEqual([]);
  });

  it("names every case once", () => {
    const names = PARITY_CASES.map((parityCase) => parityCase.name);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });
});
