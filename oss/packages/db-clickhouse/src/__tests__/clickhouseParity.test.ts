/**
 * OSS cross-engine parity suite — ClickHouse vs golden (Phase C, ADR 0020).
 *
 * Runs every dialect-agnostic aggregation through ClickHouse against the shared
 * fixtures and asserts equality with the engine-independent golden output under
 * the documented tolerance rules. Because DuckDB also matches that same golden
 * (see `@uptimizr/db`'s `duckdbParity.test.ts`), a passing run here proves
 * DuckDB↔ClickHouse parity by transitivity.
 *
 * The suite is **skipped gracefully** when no ClickHouse server is reachable
 * (unless `CLICKHOUSE_PARITY_REQUIRED` is set), so it never fails a dev run or
 * the default `build` job without the optional scale engine. Point it at a
 * server with the `CLICKHOUSE_*` env vars (defaults to the local docker-compose
 * instance). It uses a throwaway database that it drops on teardown.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PARITY_CASES,
  PARITY_CHANNELS_PROJECT_ID,
  PARITY_EVENTS,
  clickhouseDialect,
  diffParity,
  diffRowSchema,
  diffSessionOrder,
  numericColumnsForSpec,
} from "@uptimizr/db";
import type { ClickhouseClient } from "../client.js";
import { getSessionEvents, insertEvents, streamSessionEvents } from "../events.js";
import { runClickhouseQuery } from "../queries.js";
import {
  clickhouseReachable,
  discardTestDatabase,
  openTestDatabase,
  testDatabaseName,
} from "./probe.js";

const DATABASE = testDatabaseName("parity");

const UNREADABLE_DATABASE = testDatabaseName("unreadable");

const available = await clickhouseReachable();

describe.skipIf(!available)("clickhouse parity (vs golden)", () => {
  let ch: ClickhouseClient;

  beforeAll(async () => {
    ch = await openTestDatabase(DATABASE);
    await insertEvents(ch, [...PARITY_EVENTS]);
  });

  afterAll(() => discardTestDatabase(ch, DATABASE));

  it("covers every aggregation, plus the query DSL and the insight bucket series", () => {
    expect(PARITY_CASES.map((c) => c.name)).toEqual([
      "listSessions",
      "pointerHeatmap",
      "meshUvHeatmap",
      "meshUvHeatmapByMesh",
      "worldHeatmap",
      "worldHeatmapStats",
      "worldHeatmapRegion",
      "gazeHeatmap",
      "gazeHeatmapStats",
      "cameraDirectionHeatmap",
      "viewCoverageHistogram",
      "viewCoverageHistogramFull",
      "cameraPositionHeatmap",
      "sessionTrajectory",
      "aggregateTrajectories",
      "aggregateTrajectoriesRegion",
      "clickGazeRay",
      "flowHeatmap",
      "flowHeatmapByStandpoint",
      "topMeshes",
      "topMeshesCapped",
      "meshDwell",
      "meshBlindSpots",
      "meshBlindSpotsEngaged",
      "topMeshesBySource",
      "topMeshesTrend",
      "meshInteractionKinds",
      "reachability",
      "topInputActions",
      "customEventVocabulary",
      "perfSummary",
      "renderScaleTruth",
      "perfDistribution",
      "fpsHistogram",
      "frameTimePercentiles",
      "jankRate",
      "perfChurn",
      "perfChurnEmpty",
      "perfByDevice",
      "perfByDeviceDetails",
      "perfByScene",
      "resourcePercentiles",
      "resourcePercentilesEmpty",
      "stabilityCounts",
      "stabilityCountsEmpty",
      "graphicsDiagnosticCounts",
      "errorHeatmap",
      "boundaryHeatmap",
      "boundaryHeatmapStats",
      "boundaryContacts",
      "renderingTechnology",
      "deadClicks",
      "deadClicksMissed",
      "rageClicks",
      "hoverDwell",
      "compileStalls",
      "arPlacementTimeToPlace",
      "arPlacementAttempts",
      "arPlacementSurfaces",
      "resourceSummary",
      "resourceSummaryEmpty",
      "capabilityChanges",
      "cameraGestures",
      "perfDaily",
      "eventsDaily",
      "distinctScenes",
      "timeseries",
      "eventTypeCounts",
      "eventTypeCountsChannels",
      "sceneCoverage",
      "perfHeatmap",
      "cameraDistance",
      "navigationStats",
      "backtrackRatio",
      "xrRotationRate",
      "xrSourceUsage",
      "xrAbandonment",
      "xrLocomotion",
      "trackingQuality",
      "interactionsBySource",
      "interactionsBySourceChannels",
      "funnel",
      "sceneRetention",
      "loadBounceFunnel",
      "variantLeaderboard",
      "variantLeaderboardRest",
      "listSessionsWalk",
      "sessionTrajectoryWalk",
      "aggregateTrajectoriesWalk",
      "cameraPositionHeatmapWalk",
      "sceneCoverageWalk",
      "backtrackRatioWalk",
      "perfHeatmapWalk",
      "boundaryHeatmapWalk",
      "errorHeatmapWalk",
      "clickGazeRayWalk",
      "flowHeatmapByStandpointWalk",
      "arPlacementTimeToPlaceTiny",
      "loadBounceFunnelHuge",
      // Compiled through the query DSL rather than called directly (ADR 0051 §3):
      // the delegated compiler's specs must execute here like any other.
      "dsl:topMeshes",
      "dsl:meshSourcesFiltered",
      "dsl:funnel",
      // Compiled through the generic group-by tier (#304): one shared
      // `SELECT <dims>, <measures> … GROUP BY <dims>` rendered from registry
      // data, at a grain the metric’s own builder cannot produce.
      "dsl:genericMeshesByEventType",
      "dsl:genericMeshesByScene",
      "dsl:genericEventCountsByScene",
      "dsl:genericEventCountsByEngine",
      "dsl:genericEventCountsByOs",
      "dsl:genericMeshSourcesByScene",
      "dsl:genericInteractionsByCameraMode",
      // The one query behind both insight primitives (ADR 0051 §4), one case per
      // aggregate shape its measure catalog can render.
      "metricBuckets:count",
      "metricBuckets:sessions",
      "metricBuckets:quantile",
      "metricBuckets:sum",
      "metricBuckets:geometry",
      "metricBuckets:emptySeries",
      "metricBuckets:dayGrain",
      // --- anomalies (#306): the grouped split behind contributor attribution.
      "metricBuckets:splitEventType",
      "metricBuckets:splitMesh",
      "metricBuckets:splitScene",
      // --- significance / scene health (#307) ---
      "metricBuckets:rateDenominator",
      "metricBuckets:longFrames",
      "metricBuckets:tailQuantile",
    ]);
  });

  it("reads every channel back as it was sent", async () => {
    const events = PARITY_EVENTS.filter((e) => e.projectId === PARITY_CHANNELS_PROJECT_ID);
    for (const session of new Set(events.map((e) => e.sessionId))) {
      expect(await getSessionEvents(ch, PARITY_CHANNELS_PROJECT_ID, session)).toEqual(
        events.filter((e) => e.sessionId === session),
      );
    }
  });

  it("reads events of the same millisecond in the order they were sent", async () => {
    const errors = await diffSessionOrder({
      dialect: clickhouseDialect,
      insert: (events) => insertEvents(ch, events),
      stream: (...args) => streamSessionEvents(ch, ...args),
      query: (spec) => runClickhouseQuery(ch, spec),
    });
    expect(errors, errors.join("\n")).toEqual([]);
  }, 60_000);

  for (const parityCase of PARITY_CASES) {
    it(`matches golden: ${parityCase.name}`, async () => {
      const spec = parityCase.build(clickhouseDialect);
      const rows = await runClickhouseQuery<Record<string, unknown>>(ch, spec);
      const errors = diffParity(rows, parityCase.golden, {
        sortKeys: parityCase.sortKeys,
        ignoreColumns: parityCase.ignoreColumns,
        // Tolerance rule 5 (ADR 0051 §2): ClickHouse is the engine that renders
        // 64-bit integers and decimals as JSON strings over HTTP, so this is the
        // suite that most needs to prove `runClickhouseQuery` coerces at the edge.
        numericColumns: numericColumnsForSpec(spec),
      });
      errors.push(...diffRowSchema(parityCase, spec, rows));
      expect(errors, errors.join("\n")).toEqual([]);
    });
  }
});

/**
 * ClickHouse 24.8 can't parse a payload that has an integer of 2^64 or more in it, so every
 * field read from it is NULL. Newer versions can. The schema allows such a number, for example in a
 * `position`. One event like that must not make an endpoint fail, which it does when a
 * NULL ends up in a column the registry declares non-nullable.
 */
describe.skipIf(!available)("clickhouse with unreadable payloads", () => {
  let ch: ClickhouseClient;

  beforeAll(async () => {
    ch = await openTestDatabase(UNREADABLE_DATABASE);
    // An extra field does the same to every event type, and leaves the columns as they are.
    await insertEvents(
      ch,
      PARITY_EVENTS.map((event) => ({ ...event, tooLarge: 1e20 })),
    );
    // On a version that reads the number, cut the payload off to get the same result.
    await ch.command(
      `ALTER TABLE events UPDATE payload = substring(payload, 1, length(payload) - 1)
       WHERE isValidJSON(payload) SETTINGS mutations_sync = 1`,
    );
  });

  afterAll(() => discardTestDatabase(ch, UNREADABLE_DATABASE));

  it("has payloads that can't be read", async () => {
    const rows = await ch.query<{ readable: number }>(
      "SELECT countIf(isValidJSON(payload)) AS readable FROM events",
    );
    expect(rows.map((row) => Number(row.readable))).toEqual([0]);
  });

  for (const parityCase of PARITY_CASES) {
    it(`fits the row schema: ${parityCase.name}`, async () => {
      const spec = parityCase.build(clickhouseDialect);
      const rows = await runClickhouseQuery<Record<string, unknown>>(ch, spec);
      const errors = diffRowSchema(parityCase, spec, rows);
      expect(errors, errors.join("\n")).toEqual([]);
    });
  }

  it("still counts a graphics diagnostic", async () => {
    const parityCase = PARITY_CASES.find((c) => c.name === "graphicsDiagnosticCounts")!;
    const rows = await runClickhouseQuery(ch, parityCase.build(clickhouseDialect));
    expect(rows).toEqual([{ severity: "", category: "", backend: "", incidents: 1 }]);
  });
});
