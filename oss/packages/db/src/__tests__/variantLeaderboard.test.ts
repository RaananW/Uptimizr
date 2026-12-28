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
        started_sessions: null,
        started_conversions: null,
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
      // The counts behind the test stay in the row.
      expect(v.red).toMatchObject({ started_sessions: 100, started_conversions: 40 });
      expect(v.red).toMatchObject({ rest_sessions: 140, rest_conversions: 28 });
    });

    it("assigns a session to the first variant it viewed, and to no other", async () => {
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
      // They are in every variant's own columns, but started with red only.
      expect(raw.red).toMatchObject({ sessions: 140, conversions: 70 });
      expect(raw.red).toMatchObject({ started_sessions: 140, started_conversions: 70 });
      expect(raw.red).toMatchObject({ rest_sessions: 140, rest_conversions: 42 });
      expect(raw.green).toMatchObject({ sessions: 100, conversions: 58 });
      expect(raw.green).toMatchObject({ started_sessions: 60, started_conversions: 18 });
      expect(raw.green).toMatchObject({ rest_sessions: 220, rest_conversions: 94 });
    });

    it("sees no difference when buyers simply leave", async () => {
      // 100 sessions start with each variant. 30 of them buy at once and leave;
      // the other 70 go on to the other variant and never buy.
      const journeys = (first: string, second: string): AnyEvent[] =>
        Array.from({ length: 100 }, (_, i) => [
          ev(`${first}-${i}`, first, T0),
          ev(`${first}-${i}`, i < 30 ? "purchase" : second, T0 + 1_000),
        ]).flat();
      await insertEvents(db, [...journeys("red", "blue"), ...journeys("blue", "red")]);
      const v = byVariant(await run(db, OPTS));
      // Everyone who never viewed red had bought blue: by "viewed it or not", red
      // converts at 30 of 170 against 30 of 30, and so does blue.
      expect(twoProportionTest(30, 170, 30, 30).p).toBeLessThan(1e-9);
      for (const row of [v.red, v.blue]) {
        expect(row).toMatchObject({ sessions: 170, conversions: 30, p: 1 });
        expect(row).toMatchObject({ started_sessions: 100, started_conversions: 30 });
      }
    });

    it("reports nothing when every session starts with the same variant", async () => {
      const defaults = Array.from({ length: 100 }, (_, i) => ev(`blue-${i}`, "red", T0 - 1_000));
      await insertEvents(db, [...cohort("blue", 100, 40), ...defaults, ...cohort("red", 100, 20)]);
      const v = byVariant(await run(db, OPTS));
      expect(v.red).toMatchObject({ started_sessions: 200, rest_sessions: 0, ...UNTESTED });
      expect(v.blue).toMatchObject({ sessions: 100, started_sessions: 0, ...UNTESTED });
    });

    it("leaves out a session that saw two variants first, whatever their names", async () => {
      // Two events in one millisecond have no order; the later green has one.
      const both = Array.from({ length: 50 }, (_, i) => [
        ev(`both-${i}`, "red", T0),
        ev(`both-${i}`, "blue", T0),
        ev(`both-${i}`, "green", T0 + 1_000),
        ev(`both-${i}`, "purchase", T0 + 2_000),
      ]).flat();
      await insertEvents(db, [...both, ...cohort("red", 100, 40), ...cohort("blue", 80, 16)]);
      const v = byVariant(await run(db, OPTS));
      expect(v.red).toMatchObject({ sessions: 150, started_sessions: 100, rest_sessions: 80 });
      expect(v.blue).toMatchObject({ sessions: 130, started_sessions: 80, rest_sessions: 100 });
      expect(v.green).toMatchObject({ sessions: 50, started_sessions: 0, rest_sessions: 180 });
    });

    it("leaves out a session that converted before its first variant", async () => {
      const early = Array.from({ length: 50 }, (_, i) => [
        ev(`early-${i}`, "purchase", T0 - 1),
        ev(`early-${i}`, "red", T0),
        // A second purchase doesn't bring the session back.
        ...(i < 20 ? [ev(`early-${i}`, "purchase", T0 + 1_000)] : []),
      ]).flat();
      // A purchase in the same millisecond as the first variant counts as after it.
      const same = Array.from({ length: 10 }, (_, i) => [
        ev(`same-${i}`, "red", T0),
        ev(`same-${i}`, "purchase", T0),
      ]).flat();
      await insertEvents(db, [
        ...early,
        ...same,
        ...cohort("red", 100, 40),
        ...cohort("blue", 80, 16),
      ]);
      const v = byVariant(await run(db, OPTS));
      expect(v.red).toMatchObject({ sessions: 160, conversions: 70 });
      expect(v.red).toMatchObject({ started_sessions: 110, started_conversions: 50 });
      expect(v.blue).toMatchObject({ rest_sessions: 110, rest_conversions: 50 });
    });

    it("doesn't judge a receipt by the people who bought without viewing a variant", async () => {
      // 60 sessions buy first, so the receipt is the first "variant" they see.
      const direct = Array.from({ length: 60 }, (_, i) => [
        ev(`direct-${i}`, "purchase", T0),
        ev(`direct-${i}`, "receipt", T0 + 1_000),
        ev(`direct-${i}`, "red", T0 + 2_000),
      ]).flat();
      await insertEvents(db, [...cohort("red", 100, 30), ...cohort("blue", 100, 30), ...direct]);
      const v = byVariant(await run(db, OPTS));
      expect(v.receipt).toMatchObject({ sessions: 60, started_sessions: 0, ...UNTESTED });
      expect(v.blue).toMatchObject({ rest_sessions: 100, rest_conversions: 30, p: 1 });
    });

    it("says nothing about an event that only follows the conversion", async () => {
      const receipts = [...Array(30).keys()].flatMap((i) => [
        ev(`red-${i}`, "receipt", T0 + 2_000),
        ev(`blue-${i}`, "receipt", T0 + 2_000),
      ]);
      // Two people open their receipt from a mail, in a session of its own.
      const mailed = [ev("mail-1", "receipt", T0), ev("mail-2", "receipt", T0)];
      await insertEvents(db, [
        ...cohort("red", 100, 30),
        ...cohort("blue", 100, 30),
        ...receipts,
        ...mailed,
      ]);
      const v = byVariant(await run(db, OPTS));
      expect(v.receipt).toMatchObject({ sessions: 62, started_sessions: 2, ...UNTESTED });
      expect(v.red.p).toBeGreaterThan(0.5);
    });

    it("agrees with a session-by-session count on random journeys", async () => {
      // Deterministic: a small linear congruential generator.
      let state = 7;
      const random = (n: number): number => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((state / 2_147_483_648) * n);
      };
      const names = ["red", "blue", "green", "black", "purchase"];
      // Every third step or so shares its timestamp with the one before.
      const journeys = Array.from({ length: 300 }, () => {
        let ts = T0;
        return Array.from({ length: 1 + random(5) }, () => ({
          name: names[random(names.length)]!,
          ts: (ts += random(3) === 0 ? 0 : 1_000),
        }));
      });
      await insertEvents(
        db,
        journeys.flatMap((journey, i) => journey.map(({ name, ts }) => ev(`j${i}`, name, ts))),
      );
      const outcomes = journeys.flatMap((journey) => {
        const variants = journey.filter(({ name }) => name !== "purchase");
        const first = variants.filter(({ ts }) => ts === variants[0]!.ts);
        if (first.length === 0 || first.some(({ name }) => name !== first[0]!.name)) return [];
        const [{ name: start, ts: since }] = first as [{ name: string; ts: number }];
        const purchases = journey.filter(({ name }) => name === "purchase");
        if (purchases.some(({ ts }) => ts < since)) return [];
        return [{ start, converted: purchases.length > 0 }];
      });
      expect(outcomes.length).toBeLessThan(journeys.length);
      const rows = (await counts(db, OPTS)).filter(({ variant }) => variant !== "purchase");
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        const own = outcomes.filter(({ start }) => start === row.variant);
        const rest = outcomes.filter(({ start }) => start !== row.variant);
        expect(row, row.variant).toMatchObject({
          started_sessions: own.length,
          started_conversions: own.filter(({ converted }) => converted).length,
          rest_sessions: rest.length,
          rest_conversions: rest.filter(({ converted }) => converted).length,
        });
        expect(row.rest_conversions, row.variant).toBeGreaterThan(0);
      }
    });

    it("recognises the conversion event by its mesh as well as its name", () => {
      const untestable = (variant: FunnelStepInput, conversion: FunnelStepInput): boolean => {
        const spec = buildVariantLeaderboard(PID, { ...RANGE, variant, conversion }, duckdbDialect);
        return /NULL AS started_sessions/.test(spec.query);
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
      expect(byVariant(await run(db, OPTS)).red).toMatchObject({
        ...{
          started_sessions: 100,
          started_conversions: 40,
          rest_sessions: 0,
          rest_conversions: 0,
        },
        ...UNTESTED,
      });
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
  const counted = (own: [number, number], rest: [number, number]): VariantLeaderboardCountsRow => ({
    ...row,
    started_conversions: own[0],
    started_sessions: own[1],
    rest_conversions: rest[0],
    rest_sessions: rest[1],
  });
  const p = (...sides: Parameters<typeof counted>): number | null =>
    foldVariantLeaderboard([counted(...sides)])[0]!.p;

  it("starts reporting at an expected count of exactly five", () => {
    // 9 of 200 on 100 sessions expects 4.5 conversions, 10 of 200 expects 5.
    expect(p([5, 100], [4, 100])).toBeNull();
    expect(p([6, 100], [4, 100])).not.toBeNull();
    // Exactly 5 that don't convert, which `1 - 18 / 28` rounds down to 4.99….
    expect(14 * (1 - 18 / 28)).toBeLessThan(5);
    expect(p([9, 14], [9, 14])).toBe(1);
  });

  it("goes by the counts of the starting variant, not by the row's own rate", () => {
    // The row converts at 40%, as well as anyone; those who started with it don't.
    const [judged] = foldVariantLeaderboard([counted([10, 100], [40, 100])]);
    expect(judged!.p).toBeLessThan(0.001);
    expect(judged!.ci95[1]).toBeLessThan(0);
    expect(judged).toMatchObject(counted([10, 100], [40, 100]));
  });

  it("applies to variant_leaderboard only when run by metric id", () => {
    const rows = [
      {
        ...row,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
      },
    ];
    expect(foldMetricRows("variant_leaderboard", rows)).toEqual([
      { ...rows[0], p: null, ci95: [null, null] },
    ]);
    expect(foldMetricRows("top_meshes", rows)).toBe(rows);
  });
});
