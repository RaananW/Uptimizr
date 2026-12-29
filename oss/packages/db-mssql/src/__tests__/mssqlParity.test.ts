/**
 * OSS cross-engine parity suite — SQL Server vs golden **and** SQL Server vs
 * DuckDB (ADR 0020, #85).
 *
 * Runs every dialect-agnostic aggregation through SQL Server against the shared
 * fixtures and asserts equality (under the documented tolerance rules) with
 * (a) the engine-independent golden output and (b) the rows the DuckDB store
 * returns for the very same builders — so the MSSQL ⇄ DuckDB parity the issue
 * asks for is asserted directly, not only by transitivity.
 *
 * The suite is **skipped gracefully** when no SQL Server is reachable, so it
 * never fails a CI/dev run without the optional engine (default `pnpm test`
 * stays Docker-free). Point it at a server with `MSSQL_URL` (or the discrete
 * `MSSQL_*` variables; defaults to the local docker-compose instance). It works
 * in a throwaway database that it drops on teardown.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PARITY_CASES,
  PARITY_CHANNELS_PROJECT_ID,
  PARITY_EVENTS,
  createDuckdbClient,
  diffParity,
  diffRowSchema,
  diffSessionOrder,
  duckdbDialect,
  duckdbInsertEvents,
  migrateDuckdb,
  mssqlDialect,
  numericColumnsForSpec,
  readDbSettings,
  runDuckdbQuery,
  type DuckdbClient,
  type MssqlSettings,
} from "@uptimizr/db";
import type { MssqlClient } from "../client.js";
import { migrateMssql } from "../migrations.js";
import { getSessionEvents, insertEvents, streamSessionEvents } from "../events.js";
import { runMssqlQuery } from "../queries.js";
import {
  discardTestDatabase,
  mssqlReachable,
  openTestDatabase,
  testDatabaseName,
} from "./probe.js";

const SETTINGS: MssqlSettings = readDbSettings().mssql;
const DATABASE = testDatabaseName("parity");

const available = await mssqlReachable(SETTINGS);

describe.skipIf(!available)("mssql parity (vs golden, vs duckdb)", () => {
  let ms: MssqlClient;
  let duck: DuckdbClient;

  beforeAll(async () => {
    ms = await openTestDatabase(SETTINGS, DATABASE);
    await migrateMssql(ms);
    await insertEvents(ms, PARITY_EVENTS);

    duck = await createDuckdbClient(":memory:");
    await migrateDuckdb(duck);
    await duckdbInsertEvents(duck, PARITY_EVENTS);
  });

  afterAll(async () => {
    await discardTestDatabase(SETTINGS, ms, DATABASE);
    if (duck) await duck.close();
  });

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
      expect(await getSessionEvents(ms, PARITY_CHANNELS_PROJECT_ID, session)).toEqual(
        events.filter((e) => e.sessionId === session),
      );
    }
  });

  it("reads events of the same millisecond in the order they were sent", async () => {
    const errors = await diffSessionOrder({
      dialect: mssqlDialect,
      insert: (events) => insertEvents(ms, events),
      stream: (...args) => streamSessionEvents(ms, ...args),
      query: (spec) => runMssqlQuery(ms, spec),
    });
    expect(errors, errors.join("\n")).toEqual([]);
  }, 60_000);

  for (const parityCase of PARITY_CASES) {
    it(`matches golden: ${parityCase.name}`, async () => {
      const spec = parityCase.build(mssqlDialect);
      const rows = await runMssqlQuery<Record<string, unknown>>(ms, spec);
      const errors = diffParity(rows, parityCase.golden, {
        sortKeys: parityCase.sortKeys,
        ignoreColumns: parityCase.ignoreColumns,
        // Tolerance rule 5 (ADR 0051 §2): the `mssql` driver's bigint/decimal
        // handling is type-map-driven, so this asserts the store's runner
        // coerces at its edge for every metric, not per column type.
        numericColumns: numericColumnsForSpec(spec),
      });
      errors.push(...diffRowSchema(parityCase, spec, rows));
      expect(errors, errors.join("\n")).toEqual([]);
    });

    it(`matches duckdb: ${parityCase.name}`, async () => {
      const spec = parityCase.build(mssqlDialect);
      const msRows = await runMssqlQuery<Record<string, unknown>>(ms, spec);
      const duckRows = await runDuckdbQuery<Record<string, unknown>>(
        duck,
        parityCase.build(duckdbDialect),
      );
      const errors = diffParity(msRows, duckRows, {
        sortKeys: parityCase.sortKeys,
        ignoreColumns: parityCase.ignoreColumns,
        numericColumns: numericColumnsForSpec(spec),
      });
      expect(errors, errors.join("\n")).toEqual([]);
    });
  }
});
