import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import {
  buildVariantLeaderboard,
  duckdbDialect,
  foldMetricRows,
  foldVariantLeaderboard,
  twoProportionTest,
} from "../index.js";
import type {
  FunnelStepInput,
  VariantLeaderboardCountsRow,
  VariantLeaderboardRow,
} from "../index.js";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import { migrateDuckdb } from "../duckdb/migrations.js";
import { insertEvents } from "../duckdb/events.js";
import { runDuckdbQuery } from "../duckdb/queries.js";

/**
 * Variant → conversion leaderboard (#150) — focused DuckDB tests for the
 * per-variant view/session/conversion/dwell semantics: grouping by the custom
 * `name`, ordered first-touch conversions, and dwell to the next boundary (a
 * switch to a different variant or the conversion event), with same-variant
 * re-views and boundary-less views handled correctly.
 */

const PID = "variant-project";
const T0 = Date.UTC(2024, 5, 16, 10, 0, 0);
const RANGE = { since: T0 - 60_000, until: T0 + 60_000 };
const CONVERSION: FunnelStepInput = { type: "custom", name: "add_to_cart" };

/** A `custom` variant/conversion event carrying `name` as the discriminator. */
function ev(sessionId: string, name: string, ts: number): AnyEvent {
  return {
    type: "custom",
    projectId: PID,
    sessionId,
    ts,
    sdkVersion: "0.1.0",
    sceneId: "lobby",
    name,
  } as AnyEvent;
}

async function run(
  db: DuckdbClient,
  opts: Parameters<typeof buildVariantLeaderboard>[1],
): Promise<VariantLeaderboardRow[]> {
  return foldVariantLeaderboard(await counts(db, opts));
}

/** The rows as the query returns them, before the statistics are added. */
function counts(
  db: DuckdbClient,
  opts: Parameters<typeof buildVariantLeaderboard>[1],
): Promise<VariantLeaderboardCountsRow[]> {
  return runDuckdbQuery<VariantLeaderboardCountsRow>(
    db,
    buildVariantLeaderboard(PID, opts, duckdbDialect),
  );
}

/**
 * `sessions` one-variant sessions named after `name`, of which the first
 * `conversions` go on to purchase.
 */
function cohort(name: string, sessions: number, conversions: number): AnyEvent[] {
  return Array.from({ length: sessions }, (_, i) => [
    ev(`${name}-${i}`, name, T0),
    ...(i < conversions ? [ev(`${name}-${i}`, "purchase", T0 + 1_000)] : []),
  ]).flat();
}

/** The fixture used by most cases (see per-assertion reasoning inline). */
async function seed(db: DuckdbClient): Promise<void> {
  await insertEvents(db, [
    // sA: red → blue → add_to_cart (converts).
    ev("sA", "red", T0),
    ev("sA", "blue", T0 + 2_000),
    ev("sA", "add_to_cart", T0 + 5_000),
    // sB: red → red (re-view, not a switch) → green; never converts.
    ev("sB", "red", T0 + 1_000),
    ev("sB", "red", T0 + 4_000),
    ev("sB", "green", T0 + 8_000),
    // sC: blue only.
    ev("sC", "blue", T0),
  ]);
}

function byVariant(rows: VariantLeaderboardRow[]): Record<string, VariantLeaderboardRow> {
  return Object.fromEntries(rows.map((r) => [r.variant, r]));
}

describe("buildVariantLeaderboard", () => {
  let db: DuckdbClient;

  beforeEach(async () => {
    db = await createDuckdbClient(":memory:");
    await migrateDuckdb(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it("ranks variants by views with distinct-session counts", async () => {
    await seed(db);
    const rows = await run(db, { ...RANGE, conversion: CONVERSION });
    // red 3 views, blue 2, then a (1) / green (1) tie broken by variant ASC.
    expect(rows.map((r) => r.variant)).toEqual(["red", "blue", "add_to_cart", "green"]);
    const v = byVariant(rows);
    expect(v.red).toMatchObject({ views: 3, sessions: 2 });
    expect(v.blue).toMatchObject({ views: 2, sessions: 2 });
    expect(v.green).toMatchObject({ views: 1, sessions: 1 });
  });

  it("counts first-touch conversions (conversion at/after the first view)", async () => {
    await seed(db);
    const v = byVariant(await run(db, { ...RANGE, conversion: CONVERSION }));
    // sA converts after both red and blue; sB never converts; green has no conversion.
    expect(v.red.conversions).toBe(1);
    expect(v.blue.conversions).toBe(1);
    expect(v.green.conversions).toBe(0);
  });

  it("averages dwell to the next boundary, skipping same-variant re-views", async () => {
    await seed(db);
    const v = byVariant(await run(db, { ...RANGE, conversion: CONVERSION }));
    // red views: sA red→blue=2000; sB red@1000→green@8000=7000 (the red@4000
    // re-view is not a boundary); sB red@4000→green@8000=4000. avg = 13000/3.
    expect(v.red.avg_dwell_ms).toBeCloseTo(13_000 / 3, 3);
    // blue: sA blue@2000→add_to_cart@5000=3000; sC blue has no later boundary.
    expect(v.blue.avg_dwell_ms).toBeCloseTo(3_000, 3);
    // green (last view) has no later boundary → excluded → coalesced to 0.
    expect(v.green.avg_dwell_ms).toBe(0);
  });

  it("reports zero conversions when no conversion is configured (dwell still spans switches)", async () => {
    await seed(db);
    const v = byVariant(await run(db, { ...RANGE }));
    for (const row of Object.values(v)) expect(row.conversions).toBe(0);
    // `add_to_cart` is itself a `custom` variant, so it still bounds sA's blue
    // view as a switch — dwell is unchanged; only the conversion column drops.
    expect(v.blue.avg_dwell_ms).toBeCloseTo(3_000, 3);
    expect(v.red.avg_dwell_ms).toBeCloseTo(13_000 / 3, 3);
  });

  it("resolves the next boundary across a long variant-switch sequence", async () => {
    // sD: red → red (re-view) → blue → red (re-entry) → add_to_cart (converts).
    // A single session with two same-variant re-view runs and a re-entry to a
    // prior variant — proves the "nearest later switch-or-conversion" boundary
    // survives the mixed-column-join rewrite.
    await insertEvents(db, [
      ev("sD", "red", T0),
      ev("sD", "red", T0 + 1_000),
      ev("sD", "blue", T0 + 3_000),
      ev("sD", "red", T0 + 5_000),
      ev("sD", "add_to_cart", T0 + 9_000),
    ]);
    const v = byVariant(await run(db, { ...RANGE, conversion: CONVERSION }));
    // red views: red@0→blue@3000=3000 (the red@1000 re-view is not a boundary);
    // red@1000→blue@3000=2000; red@5000→add_to_cart@9000=4000. avg = 9000/3.
    expect(v.red).toMatchObject({ views: 3, sessions: 1, conversions: 1 });
    expect(v.red.avg_dwell_ms).toBeCloseTo(9_000 / 3, 3);
    // blue@3000→red@5000=2000 (a re-entry to an earlier variant is a switch).
    expect(v.blue).toMatchObject({ views: 1, conversions: 1 });
    expect(v.blue.avg_dwell_ms).toBeCloseTo(2_000, 3);
    // add_to_cart is the last view → no later boundary → dwell coalesced to 0.
    expect(v.add_to_cart.avg_dwell_ms).toBe(0);
  });

  it("honors a narrowing variant predicate and the row limit", async () => {
    await seed(db);
    // A specific variant predicate restricts the rows to that one custom name.
    const narrowed = await run(db, {
      ...RANGE,
      conversion: CONVERSION,
      variant: { type: "custom", name: "red" },
    });
    expect(narrowed.map((r) => r.variant)).toEqual(["red"]);
    expect(narrowed[0]).toMatchObject({ views: 3, sessions: 2, conversions: 1 });

    const limited = await run(db, { ...RANGE, conversion: CONVERSION, limit: 2 });
    expect(limited).toHaveLength(2);
    expect(limited.map((r) => r.variant)).toEqual(["red", "blue"]);
  });

  describe("significance against the rest (#365)", () => {
    const PURCHASE: FunnelStepInput = { type: "custom", name: "purchase" };
    const OPTS = { ...RANGE, conversion: PURCHASE };
    const UNTESTED = { p: null, ci95: [null, null] };

    it("tests each variant against all the others, without the conversion event", async () => {
      await insertEvents(db, [
        ...cohort("red", 100, 40),
        ...cohort("blue", 80, 16),
        ...cohort("green", 60, 12),
      ]);
      // `purchase` converts by definition; counting it would add 68 of 68 to
      // every rest and make all three variants look terrible.
      const raw = Object.fromEntries((await counts(db, OPTS)).map((r) => [r.variant, r]));
      expect(raw.red).toMatchObject({ rest_sessions: 140, rest_conversions: 28 });
      expect(raw.blue).toMatchObject({ rest_sessions: 160, rest_conversions: 52 });
      expect(raw.green).toMatchObject({ rest_sessions: 180, rest_conversions: 56 });
      expect(raw.purchase).toMatchObject({
        tested_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
      });

      const v = byVariant(await run(db, OPTS));
      // red 0.4 against 0.2, pooled 68/240: z = 0.2 / sqrt(p(1-p)(1/100 + 1/140)) = 3.39.
      expect(v.red.p).toBeCloseTo(0.000699, 5);
      expect(v.red.ci95[0]).toBeGreaterThan(0);
      expect(v.red.ci95[0]).toBeLessThan(0.2);
      expect(v.red.ci95[1]).toBeGreaterThan(0.2);
      expect(v.purchase).toMatchObject(UNTESTED);
      expect(v.red).not.toHaveProperty("tested_conversions");
      expect(v.red).not.toHaveProperty("rest_sessions");
      expect(v.red).not.toHaveProperty("rest_conversions");
    });

    it("puts every session on one side only, however many variants it viewed", async () => {
      // 40 sessions go through all three variants and convert at the end.
      const wanderers = Array.from({ length: 40 }, (_, i) => [
        ev(`all-${i}`, "red", T0),
        ev(`all-${i}`, "blue", T0 + 1_000),
        ev(`all-${i}`, "green", T0 + 2_000),
        ev(`all-${i}`, "purchase", T0 + 3_000),
      ]).flat();
      await insertEvents(db, [
        ...cohort("red", 100, 30),
        ...cohort("blue", 80, 24),
        ...cohort("green", 60, 18),
        ...wanderers,
      ]);
      const raw = Object.fromEntries((await counts(db, OPTS)).map((r) => [r.variant, r]));
      // The 40 are in every variant's sessions, so they are in nobody's rest.
      expect(raw.red).toMatchObject({ sessions: 140, tested_conversions: 70 });
      expect(raw.red).toMatchObject({ rest_sessions: 140, rest_conversions: 42 });
      expect(raw.green).toMatchObject({ sessions: 100, tested_conversions: 58 });
      expect(raw.green).toMatchObject({ rest_sessions: 180, rest_conversions: 54 });
    });

    it("reports nothing for a variant that every session viewed", async () => {
      const defaults = Array.from({ length: 100 }, (_, i) => ev(`blue-${i}`, "red", T0 - 1_000));
      await insertEvents(db, [...cohort("blue", 100, 40), ...defaults, ...cohort("red", 100, 20)]);
      const v = byVariant(await run(db, OPTS));
      expect(v.red).toMatchObject({ sessions: 200, conversions: 60, ...UNTESTED });
      // The other variant still has the 100 sessions that never viewed it.
      expect(v.blue.p).not.toBeNull();
    });

    it("does not hold it against a variant that people viewed it after converting", async () => {
      // Every session converts at 30%; half of all sessions view blue last,
      // purchase or not. Blue's own column misses those purchases.
      await insertEvents(
        db,
        Array.from({ length: 400 }, (_, i) => [
          ev(`s${i}`, "red", T0),
          ...(i % 10 < 3 ? [ev(`s${i}`, "purchase", T0 + 1_000)] : []),
          ...(Math.floor(i / 10) % 2 === 0
            ? [ev(`s${i}`, "blue", T0 + 2_000)]
            : [ev(`s${i}`, "green", T0 + 2_000)]),
        ]).flat(),
      );
      const v = byVariant(await run(db, OPTS));
      expect(v.blue).toMatchObject({ sessions: 200, conversions: 0, p: 1 });
      expect(v.blue.ci95[0]).toBeLessThan(0);
      expect(v.blue.ci95[1]).toBeGreaterThan(0);
    });

    it("does not call an event that follows the conversion the best variant", async () => {
      const receipts = Array.from({ length: 30 }, (_, i) => ev(`red-${i}`, "receipt", T0 + 2_000));
      await insertEvents(db, [...cohort("red", 100, 30), ...receipts]);
      const raw = (await counts(db, OPTS)).find((r) => r.variant === "receipt")!;
      // All 30 purchased, none of them after the receipt; the other 70 did not.
      expect(raw).toMatchObject({ conversions: 0, tested_conversions: 30, rest_conversions: 0 });
      expect(byVariant(await run(db, OPTS)).receipt).toMatchObject(UNTESTED);
    });

    it("agrees with a session-by-session count on random journeys", async () => {
      // Deterministic: a small linear congruential generator.
      let state = 7;
      const random = (n: number): number => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((state / 2_147_483_648) * n);
      };
      const names = ["red", "blue", "green", "black", "purchase"];
      const journeys = Array.from({ length: 300 }, () =>
        Array.from({ length: 1 + random(5) }, () => names[random(names.length)]!),
      );
      await insertEvents(
        db,
        journeys.flatMap((journey, i) =>
          journey.map((name, step) => ev(`j${i}`, name, T0 + step * 1_000)),
        ),
      );
      const outcomes = journeys
        .map((journey) => {
          const start = journey.findIndex((name) => name !== "purchase");
          return { journey, start, converted: journey.lastIndexOf("purchase") > start };
        })
        .filter(({ start }) => start >= 0);
      for (const row of await counts(db, OPTS)) {
        if (row.variant === "purchase") continue;
        const viewed = outcomes.filter(({ journey }) => journey.includes(row.variant));
        const rest = outcomes.filter(({ journey }) => !journey.includes(row.variant));
        expect(row, row.variant).toMatchObject({
          sessions: viewed.length,
          tested_conversions: viewed.filter(({ converted }) => converted).length,
          rest_sessions: rest.length,
          rest_conversions: rest.filter(({ converted }) => converted).length,
        });
        expect(row.rest_conversions, row.variant).toBeGreaterThan(0);
      }
    });

    it("recognises the conversion event by its mesh as well as its name", () => {
      const untestable = (variant: FunnelStepInput, conversion: FunnelStepInput): boolean => {
        const spec = buildVariantLeaderboard(PID, { ...RANGE, variant, conversion }, duckdbDialect);
        return /NULL AS tested_conversions/.test(spec.query);
      };
      const type = "mesh_interaction";
      // Each door tap is a conversion when any door tap, or any tap, converts…
      expect(untestable({ type, mesh: "door" }, { type, mesh: "door" })).toBe(true);
      expect(untestable({ type, mesh: "door" }, { type })).toBe(true);
      // …but not when only the window converts, or only some of the variant's taps do.
      expect(untestable({ type, mesh: "door" }, { type, mesh: "window" })).toBe(false);
      expect(untestable({ type }, { type, mesh: "window" })).toBe(false);
    });

    it("gives two variants one p-value and mirrored intervals", async () => {
      await insertEvents(db, [...cohort("red", 100, 40), ...cohort("blue", 80, 16)]);
      const v = byVariant(await run(db, OPTS));
      expect(v.red.p).not.toBeNull();
      expect(v.blue.p).toBe(v.red.p);
      expect(v.blue.ci95[0]).toBeCloseTo(-(v.red.ci95[1] as number), 6);
      expect(v.blue.ci95[1]).toBeCloseTo(-(v.red.ci95[0] as number), 6);
    });

    it("does not let limit shrink the rest", async () => {
      await insertEvents(db, [
        ...cohort("red", 100, 40),
        ...cohort("blue", 80, 16),
        ...cohort("green", 60, 12),
      ]);
      const all = byVariant(await run(db, OPTS));
      const [top, ...others] = await run(db, { ...OPTS, limit: 1 });
      expect(others).toEqual([]);
      expect(top).toEqual(all.red);
    });

    it("reports nothing for a single variant, or without a conversion", async () => {
      await insertEvents(db, cohort("red", 100, 40));
      expect(byVariant(await run(db, OPTS)).red).toMatchObject({ sessions: 100, ...UNTESTED });
      expect(await run(db, { ...OPTS, variant: { type: "custom", name: "red" } })).toMatchObject([
        { variant: "red", ...UNTESTED },
      ]);
      for (const row of await run(db, RANGE)) expect(row).toMatchObject(UNTESTED);
    });

    it("reports nothing when every variant is itself a conversion", async () => {
      await insertEvents(db, [...cohort("red", 100, 40), ...cohort("blue", 80, 16)]);
      for (const row of await run(db, { ...RANGE, conversion: { type: "custom" } })) {
        expect(row).toMatchObject(UNTESTED);
      }
    });

    it("reports nothing for a handful of sessions, however lopsided", async () => {
      // 3 of 3 against 0 of 3 would read as p = 0.014 with an interval clear of 0.
      await insertEvents(db, [...cohort("red", 3, 3), ...cohort("blue", 3, 0)]);
      const naive = twoProportionTest(3, 3, 0, 3);
      expect(naive.p).toBeLessThan(0.05);
      expect(naive.ci95[0]).toBeGreaterThan(0);
      const v = byVariant(await run(db, OPTS));
      expect(v.red).toMatchObject(UNTESTED);
      expect(v.blue).toMatchObject(UNTESTED);
    });

    it("does not call two zero rates equal", async () => {
      await insertEvents(db, [...cohort("red", 200, 0), ...cohort("blue", 200, 0)]);
      const v = byVariant(await run(db, OPTS));
      // twoProportionTest answers p = 1 here; with no conversion at all there is
      // no evidence either way.
      expect(v.red).toMatchObject(UNTESTED);
    });
  });
});

describe("foldVariantLeaderboard", () => {
  const row = { variant: "red", views: 1, sessions: 100, conversions: 40, avg_dwell_ms: 0 };

  it("reads counts a driver returned as strings", () => {
    const numbers = foldVariantLeaderboard([
      { ...row, tested_conversions: 40, rest_sessions: 140, rest_conversions: 28 },
    ]);
    const strings = foldVariantLeaderboard([
      { ...row, tested_conversions: "40", rest_sessions: "140", rest_conversions: "28" },
    ] as unknown as VariantLeaderboardCountsRow[]);
    expect(strings).toEqual(numbers);
    expect(numbers[0]!.p).not.toBeNull();
  });

  it("starts reporting at an expected count of exactly five", () => {
    const p = (own: number[], rest: number[]): number | null =>
      foldVariantLeaderboard([
        {
          ...row,
          conversions: own[0]!,
          sessions: own[1]!,
          tested_conversions: own[0]!,
          rest_conversions: rest[0]!,
          rest_sessions: rest[1]!,
        },
      ])[0]!.p;
    // 9 of 200 on 100 sessions expects 4.5 conversions, 10 of 200 expects 5.
    expect(p([5, 100], [4, 100])).toBeNull();
    expect(p([6, 100], [4, 100])).not.toBeNull();
    // Exactly 5 that don't convert, which `1 - 18 / 28` rounds down to 4.99….
    expect(14 * (1 - 18 / 28)).toBeLessThan(5);
    expect(p([9, 14], [9, 14])).toBe(1);
  });

  it("applies to variant_leaderboard only when run by metric id", () => {
    const rows = [
      { ...row, tested_conversions: null, rest_sessions: null, rest_conversions: null },
    ];
    expect(foldMetricRows("variant_leaderboard", rows)).toEqual([
      { ...row, p: null, ci95: [null, null] },
    ]);
    expect(foldMetricRows("top_meshes", rows)).toBe(rows);
  });
});
