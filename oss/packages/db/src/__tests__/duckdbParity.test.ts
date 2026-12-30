/**
 * OSS cross-engine parity suite — DuckDB vs golden (Phase C, ADR 0020).
 *
 * Runs every dialect-agnostic aggregation through DuckDB against the shared
 * fixtures and asserts equality with the engine-independent golden output under
 * the documented tolerance rules. Because the golden is authored as truth, a
 * second engine (ClickHouse in the scale tier) that also matches it is, by
 * transitivity, in parity with DuckDB — which is how the separately-licensed
 * DuckDB-vs-ClickHouse suite reuses these exact cases and golden.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PARITY_CASES,
  PARITY_CHANNELS_PROJECT_ID,
  PARITY_EVENTS,
  diffParity,
  diffRowSchema,
  diffSessionOrder,
  duckdbDialect,
  numericColumnsForSpec,
} from "../index.js";
import { createDuckdbClient, type DuckdbClient } from "../duckdb/client.js";
import { migrateDuckdb } from "../duckdb/migrations.js";
import { getSessionEvents, insertEvents, streamSessionEvents } from "../duckdb/events.js";
import { runDuckdbQuery } from "../duckdb/queries.js";

describe("duckdb parity (vs golden)", () => {
  let db: DuckdbClient;

  beforeAll(async () => {
    db = await createDuckdbClient(":memory:");
    await migrateDuckdb(db);
    await insertEvents(db, PARITY_EVENTS);
  });

  afterAll(async () => {
    await db.close();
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
      // Compiled through the query DSL rather than called directly (ADR 0051 §3).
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
      expect(await getSessionEvents(db, PARITY_CHANNELS_PROJECT_ID, session)).toEqual(
        events.filter((e) => e.sessionId === session),
      );
    }
  });

  it("reads events of the same millisecond in the order they were sent", async () => {
    const errors = await diffSessionOrder({
      dialect: duckdbDialect,
      insert: (events) => insertEvents(db, events),
      stream: (...args) => streamSessionEvents(db, ...args),
      query: (spec) => runDuckdbQuery(db, spec),
    });
    expect(errors, errors.join("\n")).toEqual([]);
  }, 60_000);

  for (const parityCase of PARITY_CASES) {
    it(`matches golden: ${parityCase.name}`, async () => {
      const spec = parityCase.build(duckdbDialect);
      const rows = await runDuckdbQuery<Record<string, unknown>>(db, spec);
      const errors = diffParity(rows, parityCase.golden, {
        sortKeys: parityCase.sortKeys,
        ignoreColumns: parityCase.ignoreColumns,
        // Tolerance rule 5 (ADR 0051 §2): every column the registry declares
        // numeric must be a JS number, not a string — the store's runner is
        // responsible for that, and this is where it is proven per engine.
        numericColumns: numericColumnsForSpec(spec),
      });
      errors.push(...diffRowSchema(parityCase, spec, rows));
      expect(errors, errors.join("\n")).toEqual([]);
    });
  }
});
