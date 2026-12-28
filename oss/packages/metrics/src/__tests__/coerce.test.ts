/**
 * Numbers that arrived as strings (ADR 0051 §2, #338): what counts as one, what must
 * be left alone, and every shape a collector answers in. What a store does with junk
 * is tested in `@uptimizr/db`.
 */

import { describe, expect, it, vi } from "vitest";
import { allMetrics, coerceAnswer, coerceRows } from "../index.js";

/** The same value with every number as a string, as an unhelpful driver sends it. */
function quoted<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_, v: unknown) =>
    typeof v === "number" ? String(v) : v,
  ) as T;
}

const count = (value: unknown): unknown =>
  (coerceRows("top_meshes", [{ mesh: "box", count: value }])[0] as { count: unknown }).count;

describe("coerceRows", () => {
  it.each([
    ["12", 12],
    ["-3", -3],
    ["0", 0],
    ["59.50", 59.5],
    ["1.5e-7", 1.5e-7],
    ["9007199254740991", Number.MAX_SAFE_INTEGER],
  ])("parses %j", (text, value) => {
    expect(count(text)).toBe(value);
  });

  it.each(["", " ", "many", "12 px", "0x10", "1,000", "Infinity", "NaN", "1e999", true])(
    "leaves %j, which is no number",
    (value) => {
      expect(count(value)).toBe(value);
    },
  );

  it("rejects a long run of digits in no time", () => {
    // Backtracking over every split of the digits would take more than ten seconds.
    const cells = ["1", "1.", ".1", "1e1"].map((start) => start + "1".repeat(100_000) + "x");
    const start = performance.now();
    for (const cell of cells) expect(count(cell)).toBe(cell);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it.each([null, undefined])("leaves %s: no data is not 0", (value) => {
    expect(count(value)).toBe(value);
  });

  it("leaves an integer it can't hold exactly, unless told to round", () => {
    const rows = [{ mesh: "box", count: "9007199254740993" }];
    expect(coerceRows("top_meshes", rows)).toBe(rows);
    const rounded = coerceRows("top_meshes", rows, { roundLargeIntegers: true });
    expect(rounded).toEqual([{ mesh: "box", count: 9007199254740992 }]);
  });

  it("leaves names that look like numbers, and columns it doesn't know", () => {
    const row = { mesh: "42", count: "7", cellSize: "0.5" };
    expect(coerceRows("top_meshes", [row])).toEqual([{ mesh: "42", count: 7, cellSize: "0.5" }]);
    const session = { session_id: "42", visitor_id: "7", events: 3, started_at: "2026" };
    const sessions = [session];
    expect(coerceRows("list_sessions", sessions)).toBe(sessions);
  });

  it("parses the numbers inside a column, and nothing else in it", () => {
    const row = { variant: "7", p: "0.04", ci95: ["-0.1", null] };
    expect(coerceRows("variant_leaderboard", [row])).toEqual([
      { variant: "7", p: 0.04, ci95: [-0.1, null] },
    ]);
  });

  it("copies only what changes and never the input", () => {
    const kept = { mesh: "a", count: 1 };
    const changed = { mesh: "b", count: "2" };
    const rows = [kept, changed];
    const out = coerceRows("top_meshes", rows);
    expect(out[0]).toBe(kept);
    expect(rows).toEqual([kept, { mesh: "b", count: "2" }]);
    expect(coerceRows("top_meshes", out)).toBe(out);
  });

  it("passes on an unknown metric and an item that is no row", () => {
    const rows = [{ count: "1" }];
    expect(coerceRows(undefined, rows)).toBe(rows);
    expect(coerceRows("not_a_metric" as never, rows)).toBe(rows);
    expect(coerceRows("top_meshes", [null, "x"])).toEqual([null, "x"]);
  });

  it("reports what it could not read, by column", () => {
    const onUnreadable = vi.fn();
    coerceRows("top_meshes", [{ mesh: "x", count: "many" }, { count: "3" }], { onUnreadable });
    expect(onUnreadable.mock.calls).toEqual([
      [{ metric: "top_meshes", column: "count", value: "many" }],
    ]);
  });

  it("repairs every number column of every metric", () => {
    for (const metric of allMetrics()) {
      for (const [column, schema] of Object.entries(metric.row.shape)) {
        const isNumber = schema.safeParse(1).success && !schema.safeParse("1").success;
        const [row] = coerceRows(metric, [{ [column]: "1" }]);
        expect(row, `${metric.id}.${column}`).toEqual({ [column]: isNumber ? 1 : "1" });
      }
    }
  });
});

describe("coerceAnswer", () => {
  const range = { since: 1, until: 2 };
  const sampleSize = { sessions: 3, events: null };
  const base = { metric: "perf_summary", range, filters: {}, sampleSize, total: null };
  const measure = { column: "count", unit: "count", additive: true };
  const text = { reading: "7 leads.", caveats: ["1"] };
  const interval = { low: 0.1, high: 0.2 };
  const compared = {
    key: { mesh: "7" },
    label: "7",
    current: 12,
    previous: 10,
    delta: 2,
    deltaPct: 0.2,
    significance: {
      test: "two-proportion-z",
      current: 0.5,
      previous: 0.4,
      diff: 0.1,
      z: 2,
      pValue: 0.04,
      significant: true,
      currentInterval: interval,
      previousInterval: interval,
    },
  };
  const side = { range, segment: { scene: "7" }, rows: 1, total: 12, sampleSize };
  const overall = {
    test: "welch-t",
    current: 1,
    previous: 2,
    diff: -1,
    t: 3,
    df: 4.5,
    pValue: 0.01,
    significant: true,
    currentSamples: 5,
    previousSamples: 6,
  };
  const sides = { metric: "top_meshes", basis: "range", measure, current: side, previous: side };
  const answers: Record<string, unknown> = {
    "bare rows": [{ mesh: "7", count: 1 }],
    "a single record": { mesh: "7", count: 1 },
    table: {
      meta: { ...base, rows: 1, truncated: false, limits: { maxRows: 5, maxSummaryRows: 5 } },
      rows: [{ mesh: "7", count: 1 }],
    },
    ranked: {
      ...base,
      ...text,
      kind: "ranked",
      measure,
      top: [{ label: "7", value: 1, share: 0.5, shareInterval: interval, drill: { mesh: "7" } }],
      rest: { rows: 1, value: 2, share: 0.5 },
    },
    series: {
      ...base,
      ...text,
      kind: "series",
      measure,
      series: { axis: "day", points: 2, first: 1, last: 2, firstLabel: "7", slope: 1 },
    },
    clusters: {
      ...base,
      ...text,
      kind: "clusters",
      measure,
      axes: ["gx"],
      occupiedCells: 3,
      densityThreshold: 1.5,
      clusters: [{ centroid: [1, 2], extent: { min: [1], max: [2] }, cells: 1, weight: 2 }],
      rest: { clusters: 0, cells: 0, weight: null, share: null },
    },
    comparison: { meta: { ...sides, rows: 1, truncated: false, overall }, rows: [compared] },
    "comparison rows": [compared],
    movers: { ...sides, ...text, kind: "movers", top: [compared], rest: { rows: 1, delta: 4 } },
    plan: { metric: "top_meshes", sql: "SELECT 1", params: [], rowsScanned: 9, sampleSize },
  };

  it.each(Object.entries(answers))("repairs %s and returns a good one as it is", (_, answer) => {
    expect(coerceAnswer("top_meshes", quoted(answer))).toEqual(answer);
    expect(coerceAnswer("top_meshes", answer)).toBe(answer);
  });

  it("repairs a significance block around a field it can't read", () => {
    const row = (diff: unknown, z: unknown) => ({
      ...compared,
      significance: { test: "two-proportion-z", diff, z },
    });
    expect(coerceAnswer("top_meshes", [row("many", "2")])).toEqual([row("many", 2)]);
    const unknownTest = [{ ...compared, significance: { test: "other", z: "2" } }];
    expect(coerceAnswer("top_meshes", unknownTest)).toBe(unknownTest);
  });

  it("repairs a record digest by the metric's own columns", () => {
    // The digest itself allows text there, as `list_sessions` has it.
    const digest = (record: object) => ({ ...base, ...text, kind: "record", measure, record });
    const rates = { samples: 3, avg_fps: 59.5, note: "7" };
    expect(
      coerceAnswer("perf_summary", digest({ samples: "3", avg_fps: "59.5", note: "7" })),
    ).toEqual(digest(rates));
  });

  it("passes on what is no answer", () => {
    for (const answer of [null, undefined, "7", 7]) {
      expect(coerceAnswer("top_meshes", answer)).toBe(answer);
    }
    const rows = [{ count: "1" }];
    expect(coerceAnswer(undefined, rows)).toBe(rows);
  });

  it("can tell a comparison by its `key`, which no metric has as a column", () => {
    expect(allMetrics().filter((metric) => "key" in metric.row.shape)).toEqual([]);
  });
});
