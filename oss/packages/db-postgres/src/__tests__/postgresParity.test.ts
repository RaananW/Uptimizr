/**
 * OSS cross-engine parity suite — Postgres vs golden **and** Postgres vs DuckDB
 * (ADR 0020, #84).
 *
 * Runs every dialect-agnostic aggregation through Postgres against the shared
 * fixtures and asserts equality (under the documented tolerance rules) with
 * (a) the engine-independent golden output and (b) the rows the DuckDB store
 * returns for the very same builders — so the Postgres ⇄ DuckDB parity the
 * issue asks for is asserted directly, not only by transitivity.
 *
 * The suite is **skipped gracefully** when no Postgres server is reachable, so
 * it never fails a CI/dev run without the optional engine (default `pnpm test`
 * stays Docker-free). Point it at a server with `POSTGRES_URL` (or
 * `DATABASE_URL`; defaults to the local docker-compose instance). It works in a
 * throwaway schema that it drops on teardown.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PARITY_CASES,
  PARITY_EVENTS,
  createDuckdbClient,
  diffParity,
  duckdbDialect,
  duckdbInsertEvents,
  migrateDuckdb,
  numericColumnsForSpec,
  postgresDialect,
  readDbSettings,
  runDuckdbQuery,
  type DuckdbClient,
  type PostgresSettings,
} from "@uptimizr/db";
import { createPostgresClient, type PostgresClient } from "../client.js";
import { migratePostgres } from "../migrations.js";
import { insertEvents } from "../events.js";
import { runPostgresQuery } from "../queries.js";
import { postgresReachable } from "./probe.js";

const SETTINGS: PostgresSettings = {
  ...readDbSettings().postgres,
  schema: "uptimizr_pg_parity_test",
};

const available = await postgresReachable(SETTINGS.url);

describe.skipIf(!available)("postgres parity (vs golden, vs duckdb)", () => {
  let pg: PostgresClient;
  let duck: DuckdbClient;

  beforeAll(async () => {
    pg = createPostgresClient(SETTINGS);
    await migratePostgres(pg, SETTINGS);
    // Idempotent across local re-runs: wipe any rows from a previous run before
    // re-seeding the fixtures.
    await pg.command("TRUNCATE TABLE events, node_samples");
    await insertEvents(pg, PARITY_EVENTS);

    duck = await createDuckdbClient(":memory:");
    await migrateDuckdb(duck);
    await duckdbInsertEvents(duck, PARITY_EVENTS);
  });

  afterAll(async () => {
    if (pg) {
      await pg.command(`DROP SCHEMA IF EXISTS ${SETTINGS.schema} CASCADE`);
      await pg.close();
    }
    if (duck) await duck.close();
  });

  it("covers all 69 aggregations, plus the query DSL and the insight bucket series", () => {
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
      "cameraPositionHeatmap",
      "sessionTrajectory",
      "aggregateTrajectories",
      "clickGazeRay",
      "flowHeatmap",
      "flowHeatmapByStandpoint",
      "topMeshes",
      "topMeshesCapped",
      "meshDwell",
      "meshBlindSpots",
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
      "perfByDevice",
      "perfByScene",
      "resourcePercentiles",
      "stabilityCounts",
      "graphicsDiagnosticCounts",
      "errorHeatmap",
      "boundaryHeatmap",
      "boundaryHeatmapStats",
      "boundaryContacts",
      "renderingTechnology",
      "deadClicks",
      "rageClicks",
      "hoverDwell",
      "compileStalls",
      "arPlacementTimeToPlace",
      "arPlacementAttempts",
      "arPlacementSurfaces",
      "resourceSummary",
      "capabilityChanges",
      "cameraGestures",
      "perfDaily",
      "eventsDaily",
      "distinctScenes",
      "timeseries",
      "eventTypeCounts",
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
      "funnel",
      "loadBounceFunnel",
      "variantLeaderboard",
      "variantLeaderboardRest",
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

  for (const parityCase of PARITY_CASES) {
    it(`matches golden: ${parityCase.name}`, async () => {
      const spec = parityCase.build(postgresDialect);
      const rows = await runPostgresQuery<Record<string, unknown>>(pg, spec);
      const errors = diffParity(rows, parityCase.golden, {
        sortKeys: parityCase.sortKeys,
        ignoreColumns: parityCase.ignoreColumns,
        // Tolerance rule 5 (ADR 0051 §2): `pg` hands back int8/numeric as strings
        // unless a type parser is registered, so this asserts the store's runner
        // coerces at its edge rather than relying on the client's parser set.
        numericColumns: numericColumnsForSpec(spec),
      });
      expect(errors, errors.join("\n")).toEqual([]);
    });

    it(`matches duckdb: ${parityCase.name}`, async () => {
      const spec = parityCase.build(postgresDialect);
      const pgRows = await runPostgresQuery<Record<string, unknown>>(pg, spec);
      const duckRows = await runDuckdbQuery<Record<string, unknown>>(
        duck,
        parityCase.build(duckdbDialect),
      );
      const errors = diffParity(pgRows, duckRows, {
        sortKeys: parityCase.sortKeys,
        ignoreColumns: parityCase.ignoreColumns,
        numericColumns: numericColumnsForSpec(spec),
      });
      expect(errors, errors.join("\n")).toEqual([]);
    });
  }
});
