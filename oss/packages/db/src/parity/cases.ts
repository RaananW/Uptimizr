/**
 * Cross-engine parity cases (Phase C, ADR 0020).
 *
 * Each case pairs one dialect-agnostic aggregation builder with the
 * engine-independent golden output it must produce for {@link PARITY_EVENTS}.
 * The golden is authored as truth (hand-verified from the fixtures) so that any
 * engine — DuckDB in OSS, ClickHouse in the scale tier — can be checked against
 * the same expectations. Two engines that both match the golden are, by
 * transitivity, in parity with each other.
 *
 * Comparison uses the tolerance rules in {@link diffParity}: order-insensitive,
 * float-tolerant on continuous columns, integer-exact on bin indices, and
 * temporal projection columns excluded.
 */

import {
  buildCameraDirectionHeatmap,
  buildViewCoverageHistogram,
  buildCameraDistance,
  buildCameraPositionHeatmap,
  buildClickGazeRay,
  buildDistinctScenes,
  buildEventTypeCounts,
  buildEventsDaily,
  buildFlowHeatmap,
  buildListSessions,
  buildMeshDwell,
  buildMeshBlindSpots,
  buildMeshInteractionKinds,
  buildReachability,
  buildTopInputActions,
  buildCustomEventVocabulary,
  buildDeadClicks,
  buildRageClicks,
  buildHoverDwell,
  buildCompileStalls,
  buildResourceSummary,
  buildCapabilityChanges,
  buildCameraGestures,
  buildNavigationStats,
  buildBacktrackRatio,
  buildXrRotationRate,
  buildXrSourceUsage,
  buildXrAbandonment,
  buildXrLocomotionComfort,
  buildTrackingQuality,
  buildInteractionsBySource,
  buildArPlacementTimeToPlace,
  buildArPlacementAttempts,
  buildArPlacementSurfaces,
  buildFunnel,
  buildLoadBounceFunnel,
  buildPerfChurn,
  buildPerfDaily,
  buildPerfSummary,
  buildRenderScaleTruth,
  buildPerfDistribution,
  buildFpsHistogram,
  buildFrameTimePercentiles,
  buildJankRate,
  buildPerfByDevice,
  buildPerfByScene,
  buildResourcePercentiles,
  buildStabilityCounts,
  buildGraphicsDiagnosticCounts,
  buildErrorHeatmap,
  buildBoundaryHeatmap,
  buildBoundaryHeatmapStats,
  buildBoundaryContacts,
  buildRenderingTechnology,
  buildPointerHeatmap,
  buildMeshUvHeatmap,
  buildSceneCoverage,
  buildSceneRetention,
  buildPerfHeatmap,
  buildSessionTrajectory,
  buildAggregateTrajectories,
  buildTimeseries,
  buildTopMeshes,
  buildVariantLeaderboard,
  buildTopMeshesBySource,
  buildTopMeshesTrend,
  buildWorldHeatmap,
  buildWorldHeatmapStats,
  buildGazeHeatmap,
  buildGazeHeatmapStats,
} from "../query/aggregations.js";
import { buildMetricBuckets } from "../insights/buckets.js";
import type { Dialect } from "../query/dialect.js";
import type { QuerySpec } from "../query/types.js";
import { compileQuery } from "../query/dsl/index.js";
import { queryV1Schema } from "@uptimizr/schema";
import type { ParityRow } from "./compare.js";
import {
  PARITY_CHANNELS_PROJECT_ID,
  PARITY_DAY,
  PARITY_DAY_RANGE,
  PARITY_PROJECT_ID,
  PARITY_RANGE,
  PARITY_T0,
  PARITY_VARIANT_PROJECT_ID,
  PARITY_WALK_PROJECT_ID,
} from "./fixtures.js";

export interface ParityCase {
  /** Stable identifier (also the test name). */
  readonly name: string;
  /** Render the aggregation for a given engine dialect. */
  build(dialect: Dialect): QuerySpec;
  /** Columns that together order a row for multiset comparison. */
  readonly sortKeys: readonly string[];
  /** Engine-specific temporal columns excluded from comparison. */
  readonly ignoreColumns?: readonly string[];
  /** Engine-independent expected output. */
  readonly golden: readonly ParityRow[];
}

const PID = PARITY_PROJECT_ID;
/** Holds the channels {@link PID} leaves empty. */
const CHANNELS = PARITY_CHANNELS_PROJECT_ID;
/** Has a camera path off the axes. */
const WALK = PARITY_WALK_PROJECT_ID;

const DELEGATED_PARITY_CASES: readonly ParityCase[] = [
  {
    name: "listSessions",
    build: (d) => buildListSessions(PID, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    ignoreColumns: ["started_at", "ended_at"],
    golden: [
      { session_id: "s1", visitor_id: "", events: 12 },
      { session_id: "s2", visitor_id: "", events: 11 },
    ],
  },
  {
    name: "pointerHeatmap",
    build: (d) => buildPointerHeatmap(PID, { ...PARITY_RANGE, bins: 10 }, d),
    sortKeys: ["gx", "gy"],
    golden: [
      { gx: 1, gy: 1, count: 1 },
      { gx: 5, gy: 5, count: 2 },
      { gx: 9, gy: 9, count: 1 },
    ],
  },
  {
    // Per-mesh UV heatmap (#149): the three fixture clicks carry texture-space uv
    // — box [0.15,0.25], sphere [0.95,0.85], floor [0.55,0.45]. With bins=10 each
    // lands in a distinct cell (floor(u*10), floor(v*10)); unfiltered spans all
    // three meshes.
    name: "meshUvHeatmap",
    build: (d) => buildMeshUvHeatmap(PID, { ...PARITY_RANGE, bins: 10 }, d),
    sortKeys: ["gx", "gy"],
    golden: [
      { gx: 1, gy: 2, count: 1 },
      { gx: 5, gy: 4, count: 1 },
      { gx: 9, gy: 8, count: 1 },
    ],
  },
  {
    // Same builder filtered to a single mesh: only the box click's uv survives.
    name: "meshUvHeatmapByMesh",
    build: (d) => buildMeshUvHeatmap(PID, { ...PARITY_RANGE, bins: 10, mesh: "box" }, d),
    sortKeys: ["gx", "gy"],
    golden: [{ gx: 1, gy: 2, count: 1 }],
  },
  {
    name: "worldHeatmap",
    build: (d) => buildWorldHeatmap(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    golden: [
      { vx: 0, vy: 0, vz: 0, count: 1 },
      { vx: 1, vy: 1, vz: 1, count: 2 },
      { vx: 5, vy: 5, vz: 5, count: 1 },
    ],
  },
  {
    // World heatmap totals (ADR 0040 §3): three occupied voxels above hold 4 hits
    // (1 + 2 + 1). Computed with no LIMIT, so cells/hits are the true scene totals.
    name: "worldHeatmapStats",
    build: (d) => buildWorldHeatmapStats(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["cells"],
    golden: [{ cells: 3, hits: 4 }],
  },
  {
    // Region drill-down (ADR 0040 §4): the AABB [0.5,0.5,0.5 .. 6,6,6] keeps the
    // [1,1,1] (x2) and [5,5,5] world hits but excludes [0.2,0.2,0.2].
    name: "worldHeatmapRegion",
    build: (d) =>
      buildWorldHeatmap(PID, { ...PARITY_RANGE, cellSize: 1, region: [0.5, 0.5, 0.5, 6, 6, 6] }, d),
    sortKeys: ["vx", "vy", "vz"],
    golden: [
      { vx: 1, vy: 1, vz: 1, count: 2 },
      { vx: 5, vy: 5, vz: 5, count: 1 },
    ],
  },
  {
    // Gaze heatmap (ADR 0030): voxel-binned `camera_sample.hitPoint`. Three camera
    // samples carry a gaze hit ([0.2,0.2,0.2], [1,1,1], [5,5,5]); at cellSize 1
    // they fall in three distinct voxels. Hand-verified from the fixtures.
    name: "gazeHeatmap",
    build: (d) => buildGazeHeatmap(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    golden: [
      { vx: 0, vy: 0, vz: 0, count: 1 },
      { vx: 1, vy: 1, vz: 1, count: 1 },
      { vx: 5, vy: 5, vz: 5, count: 1 },
    ],
  },
  {
    // Gaze totals (ADR 0040 §3): three occupied gaze voxels, one hit each → 3 hits.
    name: "gazeHeatmapStats",
    build: (d) => buildGazeHeatmapStats(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["cells"],
    golden: [{ cells: 3, hits: 3 }],
  },
  {
    name: "cameraDirectionHeatmap",
    build: (d) => buildCameraDirectionHeatmap(PID, { ...PARITY_RANGE, bins: 8 }, d),
    sortKeys: ["azimuth_bin", "elevation_bin"],
    // Hand-verified from the three camera directions ([2,1,2], [1,3,-2],
    // [-2,-1,1]) via azimuth=atan2(z,x), elevation=asin(y/|v|) into 8 bins.
    golden: [
      { azimuth_bin: 2, elevation_bin: 6, count: 1 },
      { azimuth_bin: 5, elevation_bin: 4, count: 1 },
      { azimuth_bin: 7, elevation_bin: 2, count: 1 },
    ],
  },
  {
    name: "viewCoverageHistogram",
    build: (d) => buildViewCoverageHistogram(PID, { ...PARITY_RANGE, bins: 2 }, d),
    sortKeys: ["bucket"],
    // A 2 x 2 grid (#146): s1 looks into two of the four cells (50%), s2 into one (25%).
    golden: [
      { bucket: 25, sessions: 1 },
      { bucket: 50, sessions: 1 },
    ],
  },
  {
    name: "viewCoverageHistogramFull",
    build: (d) => buildViewCoverageHistogram(PID, { ...PARITY_RANGE, bins: 1 }, d),
    sortKeys: ["bucket"],
    // With one cell both sessions cover 100%, which folds into the top bucket.
    golden: [{ bucket: 75, sessions: 2 }],
  },
  {
    name: "cameraPositionHeatmap",
    build: (d) => buildCameraPositionHeatmap(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["gx", "gz"],
    // The three camera positions [0,0,0], [10,0,0], [0,0,0] binned on X/Z at
    // cellSize 1: two samples share cell (0,0), one lands in (10,0).
    golden: [
      { gx: 0, gz: 0, avg_y: 0, count: 2 },
      { gx: 10, gz: 0, avg_y: 0, count: 1 },
    ],
  },
  {
    name: "sessionTrajectory",
    build: (d) => buildSessionTrajectory(PID, { ...PARITY_RANGE, session: "s1" }, d),
    sortKeys: ["x", "z"],
    ignoreColumns: ["ts"],
    // Session s1's two camera samples in order: [0,0,0] then [10,0,0].
    golden: [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    ],
  },
  {
    name: "aggregateTrajectories",
    build: (d) => buildAggregateTrajectories(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["session_id", "gx", "gz"],
    ignoreColumns: ["ts"],
    // All three camera samples binned on X/Z at cellSize 1, keyed by session:
    // s1 walks [0,0,0]->(0,0) then [10,0,0]->(10,0); s2 stands at [0,0,0]->(0,0).
    golden: [
      { session_id: "s1", gx: 0, gz: 0 },
      { session_id: "s1", gx: 10, gz: 0 },
      { session_id: "s2", gx: 0, gz: 0 },
    ],
  },
  {
    // Region clip (#325): the AABB [-1,-1,-1 .. 1,1,1] keeps the samples at the
    // origin and drops s1's step to [10,0,0], so s1's path is cut, not removed.
    name: "aggregateTrajectoriesRegion",
    build: (d) =>
      buildAggregateTrajectories(
        PID,
        { ...PARITY_RANGE, cellSize: 1, region: [-1, -1, -1, 1, 1, 1] },
        d,
      ),
    sortKeys: ["session_id", "gx", "gz"],
    ignoreColumns: ["ts"],
    golden: [
      { session_id: "s1", gx: 0, gz: 0 },
      { session_id: "s2", gx: 0, gz: 0 },
    ],
  },
  {
    name: "clickGazeRay",
    build: (d) => buildClickGazeRay(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["mesh"],
    golden: [
      {
        // Flat-pointer near-plane reconstruction (#22): the box click ASOF-joins to
        // the camera sample carrying intrinsics (pos [0,0,0], dir [2,1,2], fov π/2,
        // aspect 2, near 0.1) and screen [0.15, 0.15], so its origin is unprojected
        // onto the near plane instead of collapsing to the camera point. Verified
        // from the unproject formula; at cellSize 1 the origin voxel is (-1, 0, 0).
        cam_vx: -1,
        cam_vy: 0,
        cam_vz: 0,
        origin_x: -0.04882744092713605,
        origin_y: 0.09932996624407775,
        origin_z: 0.14916245780509718,
        hit_vx: 0,
        hit_vy: 0,
        hit_vz: 0,
        hit_x: 0.2,
        hit_y: 0.2,
        hit_z: 0.2,
        mesh: "box",
        count: 1,
      },
      {
        cam_vx: 0,
        cam_vy: 0,
        cam_vz: 0,
        origin_x: 0,
        origin_y: 0,
        origin_z: 0,
        hit_vx: 1,
        hit_vy: 1,
        hit_vz: 1,
        hit_x: 1,
        hit_y: 1,
        hit_z: 1,
        mesh: "floor",
        count: 1,
      },
      {
        cam_vx: 10,
        cam_vy: 0,
        cam_vz: 0,
        origin_x: 10,
        origin_y: 0,
        origin_z: 0,
        hit_vx: 5,
        hit_vy: 5,
        hit_vz: 5,
        hit_x: 5,
        hit_y: 5,
        hit_z: 5,
        mesh: "sphere",
        count: 1,
      },
    ],
  },
  {
    name: "flowHeatmap",
    build: (d) => buildFlowHeatmap(PID, { ...PARITY_RANGE, bins: 24 }, d),
    sortKeys: ["mesh"],
    // One link per (clicked mesh, ASOF-preceding gaze direction), binned into 24
    // azimuth/elevation buckets. Hand-verified from the fixtures.
    golden: [
      { azimuth_bin: 15, elevation_bin: 14, mesh: "box", count: 1 },
      { azimuth_bin: 22, elevation_bin: 8, mesh: "floor", count: 1 },
      { azimuth_bin: 7, elevation_bin: 19, mesh: "sphere", count: 1 },
    ],
  },
  {
    // Position-aware flow (§7.8): same three links, now also carrying the
    // ASOF-preceding camera *position* as a standpoint voxel. At cellSize 1 the
    // standpoints are box→(0,0,0), sphere→(10,0,0), floor→(0,0,0). The direction
    // bins are unchanged from `flowHeatmap`. Hand-verified from the fixtures.
    name: "flowHeatmapByStandpoint",
    build: (d) =>
      buildFlowHeatmap(PID, { ...PARITY_RANGE, bins: 24, cellSize: 1, groupByOrigin: true }, d),
    sortKeys: ["mesh"],
    golden: [
      {
        azimuth_bin: 15,
        elevation_bin: 14,
        origin_vx: 0,
        origin_vy: 0,
        origin_vz: 0,
        origin_x: 0,
        origin_y: 0,
        origin_z: 0,
        mesh: "box",
        count: 1,
      },
      {
        azimuth_bin: 22,
        elevation_bin: 8,
        origin_vx: 0,
        origin_vy: 0,
        origin_vz: 0,
        origin_x: 0,
        origin_y: 0,
        origin_z: 0,
        mesh: "floor",
        count: 1,
      },
      {
        azimuth_bin: 7,
        elevation_bin: 19,
        origin_vx: 10,
        origin_vy: 0,
        origin_vz: 0,
        origin_x: 10,
        origin_y: 0,
        origin_z: 0,
        mesh: "sphere",
        count: 1,
      },
    ],
  },
  {
    name: "topMeshes",
    build: (d) => buildTopMeshes(PID, PARITY_RANGE, d),
    sortKeys: ["mesh"],
    // Counts any event carrying a mesh (interactions plus mesh_visibility):
    // box has 1 click + 1 visibility, floor 2 hits, sphere 1 click + 1 visibility.
    golden: [
      { mesh: "box", count: 2 },
      { mesh: "floor", count: 2 },
      { mesh: "sphere", count: 2 },
    ],
  },
  {
    name: "topMeshesCapped",
    build: (d) => buildTopMeshes(PID, { ...PARITY_RANGE, limit: 2 }, d),
    sortKeys: ["mesh"],
    // Rows compare as a multiset, so ordering only shows through the cap: all three
    // meshes tie on count, and the tiebreak decides which two survive it (#359).
    golden: [
      { mesh: "box", count: 2 },
      { mesh: "floor", count: 2 },
    ],
  },
  {
    name: "meshDwell",
    build: (d) => buildMeshDwell(PID, PARITY_RANGE, d),
    sortKeys: ["mesh"],
    // Per-object dwell from the two mesh_visibility summaries, ranked by total
    // on-screen time (box 4000 > sphere 2000).
    golden: [
      { mesh: "box", visible_ms: 4000, centered_ms: 1500, max_screen_fraction: 0.4, samples: 1 },
      { mesh: "sphere", visible_ms: 2000, centered_ms: 800, max_screen_fraction: 0.7, samples: 1 },
    ],
  },
  {
    name: "meshBlindSpots",
    build: (d) => buildMeshBlindSpots(PID, PARITY_RANGE, d),
    sortKeys: ["mesh"],
    // Blind-spot report (#143): both mesh_visibility fixtures ("box", "sphere")
    // were seen but have no mesh_interaction / hover_dwell in the parity set, so
    // both are zero-engagement blind spots. Engagement-then-visibility ranking is
    // covered by the DuckDB unit suite; parity checks the grouped visibility/
    // engagement columns render identically on both engines.
    golden: [
      {
        mesh: "box",
        visible_ms: 4000,
        vis_samples: 1,
        interactions: 0,
        hover_ms: 0,
        hover_episodes: 0,
      },
      {
        mesh: "sphere",
        visible_ms: 2000,
        vis_samples: 1,
        interactions: 0,
        hover_ms: 0,
        hover_episodes: 0,
      },
    ],
  },
  {
    name: "meshBlindSpotsEngaged",
    build: (d) => buildMeshBlindSpots(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["mesh"],
    // The door is touched three times and hovered twice (900 + 300), the sign only seen. The lamp,
    // the lever and the floor were never reported visible, so they are left out.
    golden: [
      {
        mesh: "door",
        visible_ms: 5000,
        vis_samples: 1,
        interactions: 3,
        hover_ms: 1200,
        hover_episodes: 2,
      },
      {
        mesh: "sign",
        visible_ms: 3000,
        vis_samples: 1,
        interactions: 0,
        hover_ms: 0,
        hover_episodes: 0,
      },
    ],
  },
  {
    name: "topMeshesBySource",
    build: (d) => buildTopMeshesBySource(PID, PARITY_RANGE, d),
    sortKeys: ["mesh", "source"],
    // Scoped to active interactions (#74): only `pointer_click` fixtures qualify
    // (no `mesh_interaction` in the parity set; gaze `camera_sample` and dwell
    // `mesh_visibility` are excluded). Each mesh has exactly one mouse click, so
    // every mesh is a single `mouse` row with count 1.
    golden: [
      { mesh: "box", source: "mouse", count: 1 },
      { mesh: "floor", source: "mouse", count: 1 },
      { mesh: "sphere", source: "mouse", count: 1 },
    ],
  },
  {
    name: "topMeshesTrend",
    build: (d) => buildTopMeshesTrend(PID, PARITY_RANGE, d),
    sortKeys: ["mesh"],
    // Active-interaction tally (#74), same `pointer_click`-only scope as
    // topMeshesBySource. All fixtures fall in a single hourly bucket, so there is
    // one row per mesh with count 1. The bucket epoch is engine-formatted, so it
    // is ignored here; per-bucket grouping is covered by the DuckDB suite.
    ignoreColumns: ["bucket"],
    golden: [
      { mesh: "box", count: 1 },
      { mesh: "floor", count: 1 },
      { mesh: "sphere", count: 1 },
    ],
  },
  {
    name: "meshInteractionKinds",
    build: (d) => buildMeshInteractionKinds(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["mesh", "kind"],
    // d1 hovers the door once, picks it twice and drags the lamp; x1 selects the lever and
    // teleports onto the floor (#72).
    golden: [
      { mesh: "door", kind: "hover", count: 1 },
      { mesh: "door", kind: "pick", count: 2 },
      { mesh: "lamp", kind: "drag", count: 1 },
      { mesh: "lever", kind: "select", count: 1 },
      { mesh: "floor", kind: "teleport", count: 1 },
    ],
  },
  {
    name: "reachability",
    build: (d) => buildReachability(CHANNELS, { ...PARITY_RANGE, bucketSize: 1 }, d),
    sortKeys: ["mesh", "bucket"],
    // Distance to the camera sample before each interaction (#151): the door and the lever are
    // 2.5 units away, the lamp 1.5 from d1's second position. The teleport has no point.
    golden: [
      { mesh: "door", bucket: 2, count: 3, avg_distance: 2.5 },
      { mesh: "lamp", bucket: 1, count: 1, avg_distance: 1.5 },
      { mesh: "lever", bucket: 2, count: 1, avg_distance: 2.5 },
    ],
  },
  {
    name: "topInputActions",
    build: (d) => buildTopInputActions(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["action", "source"],
    // d1 presses the same shortcut twice and one gamepad button (#75).
    golden: [
      { action: "rotate-left", source: "keyboard", count: 2 },
      { action: "reset", source: "gamepad", count: 1 },
    ],
  },
  {
    // Custom-event vocabulary (ADR 0051 §5, design sketch §E.1). Three
    // `add_to_cart` events (s1 + s2) and one `level_complete` (s1), so the
    // totals are (3, 2 sessions) and (1, 1 session). The aggregation emits the
    // totals once per sampled payload, so `add_to_cart` repeats three times and
    // `level_complete` once — four rows in all, ranked by count.
    //
    // `sample_payload` is the raw event JSON as each engine stores it (Postgres
    // normalises it through `jsonb`), so it is engine-dependent by construction
    // and excluded from the comparison — exactly like the engine-formatted
    // timestamps above. What must agree across engines is the counting and the
    // sampling *shape*, which is what the golden pins. The fold from payloads to
    // prop types is pure TypeScript and is unit-tested separately.
    name: "customEventVocabulary",
    build: (d) => buildCustomEventVocabulary(PID, PARITY_RANGE, d),
    sortKeys: ["name", "count"],
    ignoreColumns: ["sample_payload"],
    golden: [
      { name: "add_to_cart", count: 3, sessions: 2 },
      { name: "add_to_cart", count: 3, sessions: 2 },
      { name: "add_to_cart", count: 3, sessions: 2 },
      { name: "level_complete", count: 1, sessions: 1 },
    ],
  },
  {
    name: "perfSummary",
    build: (d) => buildPerfSummary(PID, PARITY_RANGE, d),
    sortKeys: ["samples"],
    golden: [{ samples: 3, avg_fps: 45, min_fps: 30, p50_fps: 45 }],
  },
  {
    name: "renderScaleTruth",
    build: (d) => buildRenderScaleTruth(PID, PARITY_RANGE, d),
    sortKeys: ["samples"],
    // Three frame_perf samples: fps (60,30,45), renderScale (1,0.8,1). avg_fps=45,
    // p50_fps=45; render scale avg=2.8/3, p50(0.8,1,1)=1; one sample is downscaled
    // (0.8<1) and all three report a scale.
    golden: [
      {
        samples: 3,
        avg_fps: 45,
        p50_fps: 45,
        avg_render_scale: 2.8 / 3,
        p50_render_scale: 1,
        downscaled_samples: 1,
        scale_samples: 3,
      },
    ],
  },
  {
    name: "perfDistribution",
    build: (d) => buildPerfDistribution(PID, PARITY_RANGE, d),
    sortKeys: ["sessions"],
    // Per session: s1 fps [30,60] -> p05 31.5 / p50 45 / p95 58.5; s2 fps [45] ->
    // 45 across the board. Median across the two sessions of each percentile.
    golden: [{ sessions: 2, samples: 3, p05_fps: 38.25, p50_fps: 45, p95_fps: 51.75 }],
  },
  {
    name: "fpsHistogram",
    build: (d) => buildFpsHistogram(PID, PARITY_RANGE, d),
    sortKeys: ["bucket"],
    // Session medians: s1 -> 45, s2 -> 45. Both land in the [40,50) bin (width 10).
    golden: [{ bucket: 40, sessions: 2 }],
  },
  {
    name: "frameTimePercentiles",
    build: (d) => buildFrameTimePercentiles(PID, PARITY_RANGE, d),
    sortKeys: ["sessions"],
    // Per session: s1 median frame_time_ms = median(16,33) = 24.5, worst p95 =
    // max(20,40) = 40; s2 = 22 / 28. Median across sessions of each.
    golden: [{ sessions: 2, samples: 3, p50_ms: 23.25, p95_ms: 34 }],
  },
  {
    name: "jankRate",
    build: (d) => buildJankRate(PID, PARITY_RANGE, d),
    sortKeys: ["sessions"],
    // Per session long-frames-per-window: s1 = (1+5)/2 = 3, s2 = 2/1 = 2.
    // median(3,2) = 2.5; p90 of [2,3] = 2.9; total long frames = 8.
    golden: [{ sessions: 2, total_long_frames: 8, median_rate: 2.5, worst_decile_rate: 2.9 }],
  },
  {
    name: "perfChurn",
    build: (d) => buildPerfChurn(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["sessions"],
    // Three sessions end (#144). d1 had 20 fps and a 120 ms stall less than 30 s before, d2 a
    // 150 ms stall, a1 nothing. x1 never ends, so it isn't counted.
    golden: [{ sessions: 3, churn_sessions: 2, fps_churn_sessions: 1, stall_churn_sessions: 2 }],
  },
  {
    name: "perfChurnEmpty",
    build: (d) => buildPerfChurn(PID, PARITY_RANGE, d),
    sortKeys: ["sessions"],
    // No session_end in this project: the counts are 0 and the sums NULL.
    golden: [
      { sessions: 0, churn_sessions: 0, fps_churn_sessions: null, stall_churn_sessions: null },
    ],
  },
  {
    name: "perfByDevice",
    build: (d) => buildPerfByDevice(PID, PARITY_RANGE, d),
    sortKeys: ["engine"],
    // s1 -> webgpu (2 samples), s2 -> webgl2 (1 sample); both sessions have a
    // single median FPS of 45. isMobile/renderer/browser/os were never reported
    // -> ''.
    golden: [
      {
        engine: "webgl2",
        is_mobile: "",
        renderer: "",
        browser: "",
        os: "",
        sessions: 1,
        samples: 1,
        p50_fps: 45,
      },
      {
        engine: "webgpu",
        is_mobile: "",
        renderer: "",
        browser: "",
        os: "",
        sessions: 1,
        samples: 2,
        p50_fps: 45,
      },
    ],
  },
  {
    name: "perfByDeviceDetails",
    build: (d) => buildPerfByDevice(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["engine"],
    // Every device field reported, among them a boolean that must read as `true` / `false`.
    golden: [
      {
        engine: "webgpu",
        is_mobile: "false",
        renderer: "Apple M3",
        browser: "Chrome",
        os: "macOS",
        sessions: 1,
        samples: 1,
        p50_fps: 20,
      },
      {
        engine: "webgl2",
        is_mobile: "true",
        renderer: "Adreno 750",
        browser: "Firefox",
        os: "Android",
        sessions: 1,
        samples: 1,
        p50_fps: 60,
      },
    ],
  },
  {
    name: "perfByScene",
    build: (d) => buildPerfByScene(PID, PARITY_RANGE, d),
    sortKeys: ["scene_id"],
    // s1 renders lobby (2 samples), s2 renders arena (1 sample); each session's
    // median FPS is 45.
    golden: [
      { scene_id: "arena", sessions: 1, samples: 1, p50_fps: 45 },
      { scene_id: "lobby", sessions: 1, samples: 2, p50_fps: 45 },
    ],
  },
  {
    name: "resourcePercentiles",
    build: (d) => buildResourcePercentiles(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["sessions"],
    // d1 reports twice, d2 once. Per session p50 / p95: heap 200 / 290 and 500 / 500, textures
    // 2000 / 2900 and 5000 / 5000, triangles 300 / 390 and 600 / 600. Then the median of the two.
    golden: [
      {
        sessions: 2,
        samples: 3,
        p50_js_heap_bytes: 350,
        p95_js_heap_bytes: 395,
        p50_texture_bytes: 3500,
        p95_texture_bytes: 3950,
        p50_triangles: 450,
        p95_triangles: 495,
      },
    ],
  },
  {
    name: "resourcePercentilesEmpty",
    build: (d) => buildResourcePercentiles(PID, PARITY_RANGE, d),
    sortKeys: ["sessions"],
    // No resource_sample fixtures: no sessions contribute, so every percentile is
    // NULL and the sample total is NULL. Validates the nested per-session
    // aggregation renders identically on both engines.
    golden: [
      {
        sessions: 0,
        samples: null,
        p50_js_heap_bytes: null,
        p95_js_heap_bytes: null,
        p50_texture_bytes: null,
        p95_texture_bytes: null,
        p50_triangles: null,
        p95_triangles: null,
      },
    ],
  },
  {
    name: "stabilityCounts",
    build: (d) => buildStabilityCounts(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["context_losses"],
    // d1 loses its context once and stalls three times, d2 stalls once.
    golden: [{ context_losses: 1, compile_stalls: 4, incidents: 5 }],
  },
  {
    name: "stabilityCountsEmpty",
    build: (d) => buildStabilityCounts(PID, PARITY_RANGE, d),
    sortKeys: ["incidents"],
    // No context_lost / compile_stall fixtures: all counts coalesce to 0.
    golden: [{ context_losses: 0, compile_stalls: 0, incidents: 0 }],
  },
  {
    name: "graphicsDiagnosticCounts",
    build: (d) => buildGraphicsDiagnosticCounts(PID, PARITY_RANGE, d),
    sortKeys: ["severity", "category", "backend"],
    // One positioned graphics_diagnostic fixture (#154): severity=error,
    // category=shader-compile, backend=webgl2. Validates the JSON extraction,
    // the nullable-int `count` coalesce, and the GROUP/ORDER render identically on
    // both engines (#16).
    golden: [{ severity: "error", category: "shader-compile", backend: "webgl2", incidents: 1 }],
  },
  {
    name: "errorHeatmap",
    build: (d) => buildErrorHeatmap(PID, PARITY_RANGE, d),
    sortKeys: ["vx", "vy", "vz"],
    // Spatial error heatmap (#154): the positioned graphics_diagnostic ([2,0,3])
    // and runtime_error ([2.5,0.4,3.2]) both floor to voxel (2,0,3) at cellSize 1,
    // proving both event types bin together. Validates the position voxel bin and
    // the count roll-up render identically on both engines.
    golden: [{ vx: 2, vy: 0, vz: 3, count: 2 }],
  },
  {
    name: "boundaryHeatmap",
    build: (d) => buildBoundaryHeatmap(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    // Guardian/boundary-touch heatmap (#157, ADR 0048): the s1 approach at
    // [0,0,0] bins to voxel (0,0,0); the two s2 approaches ([4.2,0,1.1] and
    // [4.6,0.3,1.8]) both floor to voxel (4,0,1), proving per-approach positions
    // voxel-bin and roll up. Validates the position voxel bin and count roll-up
    // render identically on both engines.
    golden: [
      { vx: 0, vy: 0, vz: 0, count: 1 },
      { vx: 4, vy: 0, vz: 1, count: 2 },
    ],
  },
  {
    name: "boundaryHeatmapStats",
    build: (d) => buildBoundaryHeatmapStats(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["cells"],
    // Two occupied voxels (0,0,0) and (4,0,1) hold 3 contacts (1 + 2). Computed
    // with no LIMIT, so cells/hits are the true totals behind the top-N list.
    golden: [{ cells: 2, hits: 3 }],
  },
  {
    name: "boundaryContacts",
    build: (d) => buildBoundaryContacts(PID, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    // Per-session comfort signal (#157, ADR 0048): s1 has one approach (near_ms
    // 100); s2 has two (near_ms 500 + 300 = 800). durationMs rides in the shared
    // visible_ms column. Validates the count + duration sum render identically.
    golden: [
      { session_id: "s1", contacts: 1, near_ms: 100 },
      { session_id: "s2", contacts: 2, near_ms: 800 },
    ],
  },
  {
    name: "renderingTechnology",
    build: (d) => buildRenderingTechnology(PID, PARITY_RANGE, d),
    sortKeys: ["api", "backend", "api_version", "shading_language"],
    // s1 -> webgpu/metal/1.0/wgsl, s2 -> webgl2/opengl/3.0/glsl-es. One
    // session_start each (always-on, ADR 0021 part 1). Validates the nested
    // graphics JSON extraction, the unknown coalesce, and that the crossed
    // GROUP/ORDER render identically on both engines (#120).
    golden: [
      {
        api: "webgl2",
        backend: "opengl",
        api_version: "3.0",
        shading_language: "glsl-es",
        sessions: 1,
      },
      {
        api: "webgpu",
        backend: "metal",
        api_version: "1.0",
        shading_language: "wgsl",
        sessions: 1,
      },
    ],
  },
  {
    name: "deadClicks",
    build: (d) => buildDeadClicks(PID, PARITY_RANGE, d),
    sortKeys: ["total_clicks"],
    // All three pointer_click fixtures hit a mesh, so none are dead. Validates
    // the empty-mesh count renders identically on both engines (#46).
    golden: [{ total_clicks: 3, dead_clicks: 0 }],
  },
  {
    name: "deadClicksMissed",
    build: (d) => buildDeadClicks(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["total_clicks"],
    // Three of d1's four clicks hit the door, one hits nothing (#46).
    golden: [{ total_clicks: 4, dead_clicks: 1 }],
  },
  {
    name: "rageClicks",
    build: (d) => buildRageClicks(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["session_id", "mesh", "bucket"],
    // d1's three clicks on the door fall in the 2 s window at T0+6s. The fourth, at T0+7.5s, hits
    // nothing and doesn't count (#47).
    golden: [{ session_id: "d1", mesh: "door", bucket: PARITY_T0 + 6_000, clicks: 3 }],
  },
  {
    name: "hoverDwell",
    build: (d) => buildHoverDwell(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["mesh"],
    // Door 900 + 300, lamp 250 (#48).
    golden: [
      { mesh: "door", dwell_ms: 1200, max_dwell_ms: 900, episodes: 2 },
      { mesh: "lamp", dwell_ms: 250, max_dwell_ms: 250, episodes: 1 },
    ],
  },
  {
    name: "compileStalls",
    build: (d) => buildCompileStalls(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["phase"],
    // d1: shader 120 + 40 and one of 10 without a phase. d2: pipeline 150 (#42).
    golden: [
      { phase: "shader", stalls: 2, total_ms: 160, avg_ms: 80, max_ms: 120 },
      { phase: "pipeline", stalls: 1, total_ms: 150, avg_ms: 150, max_ms: 150 },
      { phase: "", stalls: 1, total_ms: 10, avg_ms: 10, max_ms: 10 },
    ],
  },
  {
    name: "arPlacementTimeToPlace",
    build: (d) => buildArPlacementTimeToPlace(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["bucket"],
    // 2 s bins (#156): 1999.5 (x1) and 500 below 2 s, 4500 and 4100.5 below 6 s. An engine that
    // rounds the first moves it up a bin; one that can't read the fraction bins both as 0.
    golden: [
      { bucket: 0, placements: 2 },
      { bucket: 4000, placements: 2 },
    ],
  },
  {
    name: "arPlacementAttempts",
    build: (d) => buildArPlacementAttempts(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["attempts"],
    // 1 (x1), then 1, 3 and 2 (a1) (#156).
    golden: [
      { attempts: 1, placements: 2 },
      { attempts: 2, placements: 1 },
      { attempts: 3, placements: 1 },
    ],
  },
  {
    name: "arPlacementSurfaces",
    build: (d) => buildArPlacementSurfaces(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["surface"],
    // Floor at scale 1 (x1) and 0.5 (a1). a1's last placement reports no surface, which reads as
    // `unknown` (#156).
    golden: [
      { surface: "floor", placements: 2, avg_scale: 0.75 },
      { surface: "wall", placements: 1, avg_scale: 2 },
      { surface: "unknown", placements: 1, avg_scale: 1.25 },
    ],
  },
  {
    name: "resourceSummary",
    build: (d) => buildResourceSummary(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["samples"],
    // Heap 100, 300, 500, textures and triangles likewise. d1's second sample has no vertices and
    // no geometry, so those average over two samples: (300 + 700) / 2 and (10 + 30) / 2 (#44).
    golden: [
      {
        samples: 3,
        avg_js_heap_bytes: 300,
        max_js_heap_bytes: 500,
        avg_triangles: 400,
        max_triangles: 600,
        avg_vertices: 500,
        max_vertices: 700,
        avg_texture_bytes: 3000,
        max_texture_bytes: 5000,
        avg_geometry_bytes: 20,
        max_geometry_bytes: 30,
      },
    ],
  },
  {
    name: "resourceSummaryEmpty",
    build: (d) => buildResourceSummary(PID, PARITY_RANGE, d),
    sortKeys: ["samples"],
    // No resource_sample fixtures in the parity set: count is 0 and every
    // avg/max is NULL. Validates the aggregate (incl. NULLIF) renders identically
    // on both engines (#44).
    golden: [
      {
        samples: 0,
        avg_js_heap_bytes: null,
        max_js_heap_bytes: null,
        avg_triangles: null,
        max_triangles: null,
        avg_vertices: null,
        max_vertices: null,
        avg_texture_bytes: null,
        max_texture_bytes: null,
        avg_geometry_bytes: null,
        max_geometry_bytes: null,
      },
    ],
  },
  {
    name: "capabilityChanges",
    build: (d) => buildCapabilityChanges(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["kind", "from", "to"],
    // d1 falls back once and reports a quality change without saying from what to what; x1 loses
    // tracking twice (#49).
    golden: [
      { kind: "graphics-backend", from: "webgpu", to: "webgl2", changes: 1 },
      { kind: "quality", from: "", to: "", changes: 1 },
      { kind: "tracking", from: "tracked", to: "degraded", changes: 2 },
    ],
  },
  {
    name: "cameraGestures",
    build: (d) => buildCameraGestures(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["kind"],
    // d1: orbit 500 + 300, zoom 200. x1: fly 100 + 1200, navigate 800 (ADR 0025).
    golden: [
      { kind: "orbit", gestures: 2, total_ms: 800, avg_ms: 400, max_ms: 500 },
      { kind: "zoom", gestures: 1, total_ms: 200, avg_ms: 200, max_ms: 200 },
      { kind: "fly", gestures: 2, total_ms: 1300, avg_ms: 650, max_ms: 1200 },
      { kind: "navigate", gestures: 1, total_ms: 800, avg_ms: 800, max_ms: 800 },
    ],
  },
  {
    name: "perfDaily",
    build: (d) => buildPerfDaily(PID, PARITY_DAY_RANGE, d),
    sortKeys: ["day"],
    golden: [{ day: PARITY_DAY, samples: 3, avg_fps: 45, min_fps: 30, p50_fps: 45 }],
  },
  {
    name: "eventsDaily",
    build: (d) => buildEventsDaily(PID, PARITY_DAY_RANGE, d),
    sortKeys: ["event_type"],
    golden: [
      { day: PARITY_DAY, event_type: "camera_sample", events: 3 },
      { day: PARITY_DAY, event_type: "custom", events: 4 },
      { day: PARITY_DAY, event_type: "frame_perf", events: 3 },
      { day: PARITY_DAY, event_type: "graphics_diagnostic", events: 1 },
      { day: PARITY_DAY, event_type: "mesh_visibility", events: 2 },
      { day: PARITY_DAY, event_type: "pointer_click", events: 3 },
      { day: PARITY_DAY, event_type: "pointer_move", events: 1 },
      { day: PARITY_DAY, event_type: "runtime_error", events: 1 },
      { day: PARITY_DAY, event_type: "session_start", events: 2 },
      { day: PARITY_DAY, event_type: "xr_boundary_proximity", events: 3 },
    ],
  },
  {
    name: "distinctScenes",
    build: (d) => buildDistinctScenes(PID, PARITY_RANGE, d),
    sortKeys: ["scene_id"],
    ignoreColumns: ["last_seen"],
    golden: [
      { scene_id: "arena", events: 11 },
      { scene_id: "lobby", events: 12 },
    ],
  },
  {
    name: "timeseries",
    build: (d) => buildTimeseries(PID, { ...PARITY_RANGE, interval: 60 }, d),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, events: 23, avg_fps: 45 }],
  },
  {
    name: "eventTypeCounts",
    build: (d) => buildEventTypeCounts(PID, PARITY_RANGE, d),
    sortKeys: ["event_type"],
    golden: [
      { event_type: "camera_sample", count: 3 },
      { event_type: "custom", count: 4 },
      { event_type: "frame_perf", count: 3 },
      { event_type: "graphics_diagnostic", count: 1 },
      { event_type: "mesh_visibility", count: 2 },
      { event_type: "pointer_click", count: 3 },
      { event_type: "pointer_move", count: 1 },
      { event_type: "runtime_error", count: 1 },
      { event_type: "session_start", count: 2 },
      { event_type: "xr_boundary_proximity", count: 3 },
    ],
  },
  {
    name: "eventTypeCountsChannels",
    build: (d) => buildEventTypeCounts(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["event_type"],
    // Every channel the first project leaves empty. `node_transform` has a table of its own, so it
    // isn't here; the suites read it back with the session.
    golden: [
      { event_type: "ar_placement", count: 4 },
      { event_type: "asset_load", count: 5 },
      { event_type: "camera_gesture", count: 6 },
      { event_type: "camera_sample", count: 3 },
      { event_type: "capability_change", count: 4 },
      { event_type: "compile_stall", count: 4 },
      { event_type: "context_lost", count: 1 },
      { event_type: "context_restored", count: 1 },
      { event_type: "focus_change", count: 1 },
      { event_type: "frame_perf", count: 2 },
      { event_type: "hover_dwell", count: 3 },
      { event_type: "input_action", count: 3 },
      { event_type: "mesh_interaction", count: 6 },
      { event_type: "mesh_visibility", count: 2 },
      { event_type: "pointer_click", count: 4 },
      { event_type: "pointer_down", count: 1 },
      { event_type: "pointer_up", count: 1 },
      { event_type: "resource_sample", count: 3 },
      { event_type: "scene_change", count: 5 },
      { event_type: "session_end", count: 3 },
      { event_type: "session_start", count: 4 },
      { event_type: "viewport_resize", count: 1 },
      { event_type: "visibility_change", count: 1 },
    ],
  },
  {
    name: "sceneCoverage",
    build: (d) => buildSceneCoverage(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    // Camera positions [0,0,0] (s1 + s2) and [10,0,0] (s1) voxel-binned at size 1.
    golden: [
      { vx: 0, vy: 0, vz: 0, count: 2 },
      { vx: 10, vy: 0, vz: 0, count: 1 },
    ],
  },
  {
    name: "perfHeatmap",
    build: (d) => buildPerfHeatmap(PID, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    // frame_perf positions: s1 two samples fps 60 & 30 at [0,0,0]; s2 one sample
    // fps 45 at [10,0,0]. Voxel-binned at size 1: cell (0,0,0) has 2 samples with
    // avg 45 / min 30; cell (10,0,0) has 1 sample with avg 45 / min 45.
    golden: [
      { vx: 0, vy: 0, vz: 0, samples: 2, avg_fps: 45, min_fps: 30 },
      { vx: 10, vy: 0, vz: 0, samples: 1, avg_fps: 45, min_fps: 45 },
    ],
  },
  {
    name: "cameraDistance",
    build: (d) =>
      buildCameraDistance(PID, { ...PARITY_RANGE, center: [0, 0, 0], bucketSize: 1 }, d),
    sortKeys: ["bucket"],
    // Distances from origin: 0 (s1 + s2) and 10 (s1), bucketed by 1.
    golden: [
      { bucket: 0, count: 2 },
      { bucket: 10, count: 1 },
    ],
  },
  {
    name: "navigationStats",
    build: (d) => buildNavigationStats(PID, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    // s1 travels [0,0,0] -> [10,0,0] = 10 units (one active segment); s2 has a
    // single sample, so it yields no segment and drops out of the inner join.
    golden: [
      {
        session_id: "s1",
        segments: 1,
        total_distance: 10,
        active_segments: 1,
        active_distance: 10,
      },
    ],
  },
  {
    name: "backtrackRatio",
    build: (d) => buildBacktrackRatio(PID, PARITY_RANGE, d),
    sortKeys: ["scene"],
    // Neither session re-walks a coarse (cellSize 2) grid cell, so every scene's
    // ratio is 0. s1/lobby enters cells (0,0) then (5,0) = 2 entries; s2/arena's
    // single sample is one entry. No revisits anywhere.
    golden: [
      { scene: "arena", sessions: 1, entries: 1, revisits: 0, backtrack_ratio: 0 },
      { scene: "lobby", sessions: 1, entries: 2, revisits: 0, backtrack_ratio: 0 },
    ],
  },
  {
    name: "xrRotationRate",
    build: (d) => buildXrRotationRate(PID, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    // s1's two view directions ([2,1,2] -> [1,3,-2]) subtend
    // acos(1 / (3*sqrt(14))) = 1.4815909832 rad — one segment, above the 0.5 rad
    // rapid threshold. s2 has a single sample, so no segment.
    golden: [
      {
        session_id: "s1",
        samples: 1,
        avg_turn_rad: 1.4815909832473548,
        max_turn_rad: 1.4815909832473548,
        total_turn_rad: 1.4815909832473548,
        rapid_segments: 1,
      },
    ],
  },
  {
    name: "xrSourceUsage",
    build: (d) => buildXrSourceUsage(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["source"],
    // x1 only. Controller: select, teleport, two flights and a tracking loss. Hand: one navigate
    // and one tracking loss.
    golden: [
      { source: "xr-controller", interactions: 5, sessions: 1 },
      { source: "hand", interactions: 2, sessions: 1 },
    ],
  },
  {
    name: "xrAbandonment",
    build: (d) => buildXrAbandonment(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    ignoreColumns: ["started_at", "ended_at"],
    // Only x1 uses an XR source: 7 of its 11 events.
    golden: [{ session_id: "x1", events: 11, xr_interactions: 7 }],
  },
  {
    name: "xrLocomotion",
    build: (d) => buildXrLocomotionComfort(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    ignoreColumns: ["started_at", "ended_at"],
    // x1: two flights (100 + 1200) and one navigate (800), one of them a teleport (#148).
    golden: [
      {
        session_id: "x1",
        fly_gestures: 2,
        navigate_gestures: 1,
        teleports: 1,
        locomotion_ms: 2100,
      },
    ],
  },
  {
    name: "trackingQuality",
    build: (d) => buildTrackingQuality(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    ignoreColumns: ["started_at", "ended_at"],
    // x1 loses its hands for 400 ms and a controller for 250 (#155). d1's capability changes are
    // of other kinds.
    golden: [
      {
        session_id: "x1",
        degraded_ms: 650,
        hand_degraded_ms: 400,
        controller_degraded_ms: 250,
        degraded_episodes: 2,
      },
    ],
  },
  {
    name: "interactionsBySource",
    build: (d) => buildInteractionsBySource(PID, PARITY_RANGE, d),
    sortKeys: ["event_type", "source"],
    // The fixtures hold three mouse clicks (two in s1, one in s2) and one mouse
    // move (s2). Validates the per-(event_type, source) GROUP and the
    // DISTINCT-session count render identically on both engines (ADR 0011).
    golden: [
      { event_type: "pointer_click", source: "mouse", count: 3, sessions: 2 },
      { event_type: "pointer_move", source: "mouse", count: 1, sessions: 1 },
    ],
  },
  {
    name: "interactionsBySourceChannels",
    build: (d) => buildInteractionsBySource(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["event_type", "source"],
    // The remaining sources, and `mouse` for d1's camera gestures, which name none (ADR 0011).
    golden: [
      { event_type: "camera_gesture", source: "hand", count: 1, sessions: 1 },
      { event_type: "camera_gesture", source: "mouse", count: 3, sessions: 1 },
      { event_type: "camera_gesture", source: "xr-controller", count: 2, sessions: 1 },
      { event_type: "hover_dwell", source: "mouse", count: 3, sessions: 1 },
      { event_type: "input_action", source: "gamepad", count: 1, sessions: 1 },
      { event_type: "input_action", source: "keyboard", count: 2, sessions: 1 },
      { event_type: "mesh_interaction", source: "mouse", count: 3, sessions: 1 },
      { event_type: "mesh_interaction", source: "touch", count: 1, sessions: 1 },
      { event_type: "mesh_interaction", source: "xr-controller", count: 2, sessions: 1 },
      { event_type: "pointer_click", source: "mouse", count: 4, sessions: 1 },
      { event_type: "pointer_down", source: "mouse", count: 1, sessions: 1 },
      { event_type: "pointer_up", source: "mouse", count: 1, sessions: 1 },
    ],
  },
  {
    // Funnel (#78, ADR 0038): an ordered camera_sample → click-on-"sphere"
    // funnel. Step 0 (camera_sample) is reached by both sessions: s1 at T0+1s,
    // s2 at T0+11s. Step 1 (pointer_click with mesh "sphere") is reached only by
    // s1 (its T0+4s click hits "sphere", at/after the T0+1s camera_sample); s2's
    // only click hits "floor", so it drops. Exercises the sequential CTE chain,
    // the mesh predicate, and the per-step session count. Hand-verified.
    name: "funnel",
    build: (d) =>
      buildFunnel(
        PID,
        {
          ...PARITY_RANGE,
          steps: [{ type: "camera_sample" }, { type: "pointer_click", mesh: "sphere" }],
        },
        d,
      ),
    sortKeys: ["step"],
    golden: [
      { step: 0, sessions: 2 },
      { step: 1, sessions: 1 },
    ],
  },
  {
    name: "sceneRetention",
    build: (d) => buildSceneRetention(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["from_scene", "to_scene"],
    // d1 goes from the hall to the attic, d2 there and back (#147).
    golden: [
      { from_scene: "hall", to_scene: "attic", sessions: 2 },
      { from_scene: "attic", to_scene: "hall", sessions: 1 },
    ],
  },
  {
    name: "loadBounceFunnel",
    build: (d) => buildLoadBounceFunnel(CHANNELS, PARITY_RANGE, d),
    sortKeys: ["band"],
    // One session per band (#152): d1 999.5 ms, d2 2999.5, x1 3500, a1 6000. d2 and a1 never
    // interact (a placement is none of the interaction types). Rounded up, d1 and d2 would each
    // land one band higher.
    golden: [
      { band: 0, sessions: 1, bounced: 0 },
      { band: 1, sessions: 1, bounced: 1 },
      { band: 2, sessions: 1, bounced: 0 },
      { band: 3, sessions: 1, bounced: 1 },
    ],
  },
  {
    // Variant → conversion leaderboard (#150, #365), scored on one of its own
    // custom events. `add_to_cart` is viewed at T0+19s (s1) and T0+20s / +21s
    // (s2); only s1 reaches `level_complete` (T0+22s), 3 s after its view, which
    // is also the only view with a later boundary. Without `testVariants` nothing is
    // tested. Hand-verified.
    name: "variantLeaderboard",
    build: (d) =>
      buildVariantLeaderboard(
        PID,
        { ...PARITY_RANGE, conversion: { type: "custom", name: "level_complete" } },
        d,
      ),
    sortKeys: ["variant"],
    golden: [
      {
        variant: "add_to_cart",
        views: 3,
        sessions: 2,
        conversions: 1,
        avg_dwell_ms: 3000,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
      },
      {
        variant: "level_complete",
        views: 1,
        sessions: 1,
        conversions: 1,
        avg_dwell_ms: 0,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
      },
    ],
  },
  {
    // The rest itself (#365), on sessions that viewed several variants. Each
    // belongs to the variant it saw first: v1 and v2 to red, v3, v5 and v8 to blue, v4
    // to green. v6 ordered before it saw anything and v7 saw two at once, so they
    // belong to none. Of the others, v1, v2, v3 and v8 ordered. `limit` drops red's
    // row and nobody's sessions. Hand-verified.
    name: "variantLeaderboardRest",
    build: (d) =>
      buildVariantLeaderboard(
        PARITY_VARIANT_PROJECT_ID,
        {
          ...PARITY_RANGE,
          conversion: { type: "custom", name: "order" },
          testVariants: ["red", "blue", "green"],
          limit: 3,
        },
        d,
      ),
    sortKeys: ["variant"],
    golden: [
      {
        variant: "blue",
        views: 5,
        sessions: 5,
        conversions: 4,
        avg_dwell_ms: 1000,
        started_sessions: 3,
        started_conversions: 2,
        rest_sessions: 3,
        rest_conversions: 2,
      },
      {
        variant: "green",
        views: 5,
        sessions: 2,
        conversions: 0,
        avg_dwell_ms: 0,
        started_sessions: 1,
        started_conversions: 0,
        rest_sessions: 5,
        rest_conversions: 4,
      },
      {
        variant: "order",
        views: 6,
        sessions: 6,
        conversions: 6,
        avg_dwell_ms: 1000,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
      },
    ],
  },

  // --- The walk of PARITY_WALK_PROJECT_ID ----------------------------------
  //
  // One session, w1, whose camera stands at [1.5, 1.75, -3.25], [-2.5, -0.5, 5.25],
  // [1.25, 2.25, -3.75] and [1.75, 2, -3.5]. A bin is floor(value / cellSize), so a
  // negative value goes down: -3.25 is in cell -4 at size 1.
  {
    name: "listSessionsWalk",
    build: (d) => buildListSessions(WALK, PARITY_RANGE, d),
    sortKeys: ["session_id"],
    ignoreColumns: ["started_at", "ended_at"],
    golden: [{ session_id: "w1", visitor_id: "visitor-w1", events: 14 }],
  },
  {
    name: "sessionTrajectoryWalk",
    build: (d) => buildSessionTrajectory(WALK, { ...PARITY_RANGE, session: "w1" }, d),
    sortKeys: ["x"],
    ignoreColumns: ["ts"],
    golden: [
      { x: 1.5, y: 1.75, z: -3.25 },
      { x: -2.5, y: -0.5, z: 5.25 },
      { x: 1.25, y: 2.25, z: -3.75 },
      { x: 1.75, y: 2, z: -3.5 },
    ],
  },
  {
    name: "aggregateTrajectoriesWalk",
    build: (d) => buildAggregateTrajectories(WALK, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["session_id", "gx", "gz"],
    ignoreColumns: ["ts"],
    golden: [
      { session_id: "w1", gx: 1, gz: -4 },
      { session_id: "w1", gx: -3, gz: 5 },
      { session_id: "w1", gx: 1, gz: -4 },
      { session_id: "w1", gx: 1, gz: -4 },
    ],
  },
  {
    name: "cameraPositionHeatmapWalk",
    build: (d) => buildCameraPositionHeatmap(WALK, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["gx", "gz"],
    // Three samples share a cell, at heights 1.75, 2.25 and 2.
    golden: [
      { gx: 1, gz: -4, avg_y: 2, count: 3 },
      { gx: -3, gz: 5, avg_y: -0.5, count: 1 },
    ],
  },
  {
    name: "sceneCoverageWalk",
    build: (d) => buildSceneCoverage(WALK, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    golden: [
      { vx: 1, vy: 1, vz: -4, count: 1 },
      { vx: -3, vy: -1, vz: 5, count: 1 },
      { vx: 1, vy: 2, vz: -4, count: 2 },
    ],
  },
  {
    name: "backtrackRatioWalk",
    build: (d) => buildBacktrackRatio(WALK, PARITY_RANGE, d),
    sortKeys: ["scene"],
    // Cells of 2 units: (0,-2), (-2,2), (0,-2) again, and the last sample stays there.
    // So 3 entries into 2 cells, of which 1 is a return.
    golden: [{ scene: "court", sessions: 1, entries: 3, revisits: 1, backtrack_ratio: 1 / 3 }],
  },
  {
    name: "perfHeatmapWalk",
    build: (d) => buildPerfHeatmap(WALK, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    // 50 fps at the second position, 40 and 30 at the last two.
    golden: [
      { vx: -3, vy: -1, vz: 5, samples: 1, avg_fps: 50, min_fps: 50 },
      { vx: 1, vy: 2, vz: -4, samples: 2, avg_fps: 35, min_fps: 30 },
    ],
  },
  {
    name: "boundaryHeatmapWalk",
    build: (d) => buildBoundaryHeatmap(WALK, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["vx", "vy", "vz"],
    golden: [{ vx: -3, vy: -2, vz: 3, count: 1 }],
  },
  {
    name: "errorHeatmapWalk",
    build: (d) => buildErrorHeatmap(WALK, PARITY_RANGE, d),
    sortKeys: ["vx", "vy", "vz"],
    golden: [{ vx: 2, vy: -2, vz: -5, count: 1 }],
  },
  {
    name: "clickGazeRayWalk",
    build: (d) => buildClickGazeRay(WALK, { ...PARITY_RANGE, cellSize: 1 }, d),
    sortKeys: ["mesh"],
    // The gate was clicked from the camera's second position, the bell along a
    // controller ray, which starts at [2.5, 1.25, -1.5] and not at the camera.
    golden: [
      {
        cam_vx: 2,
        cam_vy: 1,
        cam_vz: -2,
        origin_x: 2.5,
        origin_y: 1.25,
        origin_z: -1.5,
        hit_vx: 6,
        hit_vy: -1,
        hit_vz: -3,
        hit_x: 6.5,
        hit_y: -0.75,
        hit_z: -2.25,
        mesh: "bell",
        count: 1,
      },
      {
        cam_vx: -3,
        cam_vy: -1,
        cam_vz: 5,
        origin_x: -2.5,
        origin_y: -0.5,
        origin_z: 5.25,
        hit_vx: -5,
        hit_vy: -2,
        hit_vz: 2,
        hit_x: -4.5,
        hit_y: -1.5,
        hit_z: 2.25,
        mesh: "gate",
        count: 1,
      },
    ],
  },
  {
    name: "flowHeatmapByStandpointWalk",
    build: (d) =>
      buildFlowHeatmap(WALK, { ...PARITY_RANGE, bins: 24, cellSize: 1, groupByOrigin: true }, d),
    sortKeys: ["mesh"],
    // Bins of 15 degrees around and 7.5 up, counted from -180 and -90. Looking along
    // [2,2,-1] is -26.6 around and 41.8 up: (153.4 / 15, 131.8 / 7.5) = (10.2, 17.6).
    // Along [-1,-2,-2] it is -116.6 and -41.8: (63.4 / 15, 48.2 / 7.5) = (4.2, 6.4).
    golden: [
      {
        azimuth_bin: 10,
        elevation_bin: 17,
        origin_vx: 2,
        origin_vy: 1,
        origin_vz: -2,
        origin_x: 2.5,
        origin_y: 1.25,
        origin_z: -1.5,
        mesh: "bell",
        count: 1,
      },
      {
        azimuth_bin: 4,
        elevation_bin: 6,
        origin_vx: -3,
        origin_vy: -1,
        origin_vz: 5,
        origin_x: -2.5,
        origin_y: -0.5,
        origin_z: 5.25,
        mesh: "gate",
        count: 1,
      },
    ],
  },
  {
    name: "arPlacementTimeToPlaceTiny",
    build: (d) => buildArPlacementTimeToPlace(WALK, PARITY_RANGE, d),
    sortKeys: ["bucket"],
    // The smallest number there is. Postgres raises an error when it divides that.
    golden: [{ bucket: 0, placements: 1 }],
  },
  {
    name: "loadBounceFunnelHuge",
    build: (d) => buildLoadBounceFunnel(WALK, PARITY_RANGE, d),
    sortKeys: ["band"],
    // 1e19 ms does not fit a signed 64-bit integer. It is over the last edge, and w1 clicked.
    golden: [{ band: 3, sessions: 1, bounced: 0 }],
  },

  // --- Query DSL v1 (ADR 0051 §3) ----------------------------------------
  //
  // The delegated compiler renders a validated `queryV1` document through the
  // metric's own builder, so in principle it cannot disagree with the cases
  // above — and `src/__tests__/queryDsl.test.ts` proves that spec-for-spec, on
  // every dialect. These three cases prove it the other way round, where it
  // actually matters: the compiled SQL is *executed* on each engine and its rows
  // are compared against the same engine-independent golden. A filter-mapping
  // regression that produced valid-but-different SQL would fail here.
  {
    name: "dsl:topMeshes",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({ v: 1, metric: "top_meshes", range: PARITY_RANGE }),
        d,
      ),
    sortKeys: ["mesh"],
    golden: [
      { mesh: "box", count: 2 },
      { mesh: "floor", count: 2 },
      { mesh: "sphere", count: 2 },
    ],
  },
  {
    // A filtered query: `filters.source` must reach `SourceOptions.source`
    // through the registry's `FILTER_TARGETS`, not by coincidence.
    name: "dsl:meshSourcesFiltered",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "mesh_sources",
          range: PARITY_RANGE,
          filters: { source: "mouse" },
        }),
        d,
      ),
    sortKeys: ["mesh", "source"],
    golden: [
      { mesh: "box", source: "mouse", count: 1 },
      { mesh: "floor", source: "mouse", count: 1 },
      { mesh: "sphere", source: "mouse", count: 1 },
    ],
  },
  {
    // A funnel through the DSL: the ADR 0038 step predicates travel as real
    // JSON rather than a re-parsed string, and land on `FunnelOptions.steps`.
    name: "dsl:funnel",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "funnel",
          range: PARITY_RANGE,
          filters: {
            steps: [{ type: "camera_sample" }, { type: "pointer_click", mesh: "sphere" }],
          },
        }),
        d,
      ),
    sortKeys: ["step"],
    golden: [
      { step: 0, sessions: 2 },
      { step: 1, sessions: 1 },
    ],
  },
];

/**
 * **Generic group-by tier** (ADR 0051 §3, design sketch §C.2 tier 2, #304).
 *
 * The delegated cases above prove the DSL reaches each metric's own builder.
 * These prove the *other* compiler: one shared `SELECT <dims>, <measures> FROM
 * events GROUP BY <dims>` rendered from registry data, executed on every engine
 * and compared against the same hand-verified golden.
 *
 * Three metrics at two grains each, chosen to exercise every part of the
 * builder: promoted columns alone (`top_meshes`, `event_counts`,
 * `mesh_sources`), a two-dimension group-by, and the `session_start` attribute
 * CTE that `device.*` and `cameraMode` are read through — which is the piece
 * most likely to diverge between engines, since it is the only one that goes
 * through `Dialect.jsonText` and a `LEFT JOIN`.
 *
 * Appended as a separate block rather than merged above so the v1 goldens stay
 * exactly where #349 left them.
 */
const GENERIC_PARITY_CASES: readonly ParityCase[] = [
  {
    // `top_meshes` is keyed by `mesh`; asking for `(mesh, event_type)` splits
    // each mesh's tally by what actually referenced it — a passive visibility
    // sample versus a real click. The delegated builder cannot express it at all.
    name: "dsl:genericMeshesByEventType",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "top_meshes",
          dimensions: ["mesh", "event_type"],
          range: PARITY_RANGE,
        }),
        d,
      ),
    sortKeys: ["mesh", "event_type"],
    golden: [
      { mesh: "box", event_type: "mesh_visibility", count: 1 },
      { mesh: "box", event_type: "pointer_click", count: 1 },
      { mesh: "floor", event_type: "pointer_click", count: 1 },
      { mesh: "floor", event_type: "pointer_move", count: 1 },
      { mesh: "sphere", event_type: "mesh_visibility", count: 1 },
      { mesh: "sphere", event_type: "pointer_click", count: 1 },
    ],
  },
  {
    // The same metric regrouped onto a dimension it can only be *filtered* by on
    // the delegated tier — and, for `top_meshes`, not even that: its builder has
    // no scene clause at all.
    name: "dsl:genericMeshesByScene",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "top_meshes",
          dimensions: ["scene"],
          range: PARITY_RANGE,
        }),
        d,
      ),
    sortKeys: ["scene_id"],
    golden: [
      { scene_id: "arena", count: 2 },
      { scene_id: "lobby", count: 4 },
    ],
  },
  {
    // Two promoted dimensions at once, over the whole event stream.
    name: "dsl:genericEventCountsByScene",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "event_counts",
          dimensions: ["event_type", "scene"],
          range: PARITY_RANGE,
        }),
        d,
      ),
    sortKeys: ["event_type", "scene_id"],
    golden: [
      { event_type: "camera_sample", scene_id: "arena", count: 1 },
      { event_type: "camera_sample", scene_id: "lobby", count: 2 },
      { event_type: "custom", scene_id: "arena", count: 2 },
      { event_type: "custom", scene_id: "lobby", count: 2 },
      { event_type: "frame_perf", scene_id: "arena", count: 1 },
      { event_type: "frame_perf", scene_id: "lobby", count: 2 },
      { event_type: "graphics_diagnostic", scene_id: "arena", count: 1 },
      { event_type: "mesh_visibility", scene_id: "lobby", count: 2 },
      { event_type: "pointer_click", scene_id: "arena", count: 1 },
      { event_type: "pointer_click", scene_id: "lobby", count: 2 },
      { event_type: "pointer_move", scene_id: "arena", count: 1 },
      { event_type: "runtime_error", scene_id: "arena", count: 1 },
      { event_type: "session_start", scene_id: "arena", count: 1 },
      { event_type: "session_start", scene_id: "lobby", count: 1 },
      { event_type: "xr_boundary_proximity", scene_id: "arena", count: 2 },
      { event_type: "xr_boundary_proximity", scene_id: "lobby", count: 1 },
    ],
  },
  {
    // The session-attribute CTE: `device.engine` lives in the `session_start`
    // payload, so this is the case that proves `jsonText` + `LEFT JOIN` render
    // and group identically on all four engines.
    name: "dsl:genericEventCountsByEngine",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "event_counts",
          dimensions: ["device.engine"],
          range: PARITY_RANGE,
        }),
        d,
      ),
    sortKeys: ["engine"],
    golden: [
      { engine: "webgl2", count: 11 },
      { engine: "webgpu", count: 12 },
    ],
  },
  {
    // Sessions x1 and a1 report no OS. They form a group of their own, under NULL
    // and not under an empty name. d1 has 41 events, d2 10, x1 11 and a1 6.
    name: "dsl:genericEventCountsByOs",
    build: (d) =>
      compileQuery(
        CHANNELS,
        queryV1Schema.parse({
          v: 1,
          metric: "event_counts",
          dimensions: ["device.os"],
          range: PARITY_RANGE,
        }),
        d,
      ),
    sortKeys: ["os"],
    golden: [
      { os: "macOS", count: 41 },
      { os: "Android", count: 10 },
      { os: null, count: 17 },
    ],
  },
  {
    // A metric with an `event_type` scope *and* a `mesh != ''` scope, regrouped:
    // the scope predicates must survive the regrouping or the counts inflate.
    name: "dsl:genericMeshSourcesByScene",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "mesh_sources",
          dimensions: ["scene", "source"],
          range: PARITY_RANGE,
        }),
        d,
      ),
    sortKeys: ["scene_id", "source"],
    golden: [
      { scene_id: "arena", source: "mouse", count: 1 },
      { scene_id: "lobby", source: "mouse", count: 2 },
    ],
  },
  {
    // Two measures (`count` and `count(DISTINCT session_id)`) over a session
    // attribute that is not a device field — the camera model (ADR 0026).
    name: "dsl:genericInteractionsByCameraMode",
    build: (d) =>
      compileQuery(
        PID,
        queryV1Schema.parse({
          v: 1,
          metric: "interaction_sources",
          dimensions: ["cameraMode"],
          range: PARITY_RANGE,
        }),
        d,
      ),
    sortKeys: ["camera_mode"],
    golden: [
      { camera_mode: "arc-rotate", count: 2, sessions: 1 },
      { camera_mode: "free", count: 2, sessions: 1 },
    ],
  },
];

/**
 * **Insight bucket series** (ADR 0051 §4, design sketch §D).
 *
 * `buildMetricBuckets` is the single query both insight primitives consume, and
 * the only per-dialect SQL they involve: every statistic over the series is pure
 * TypeScript. So parity here is parity for `baseline` and `movers` as a whole.
 * One case per *aggregate shape* the measure catalog can render — count,
 * distinct sessions, sum, quantile, and a geometry-guarded count — because the
 * shapes are what differ between engines, not the metrics.
 *
 * Every fixture event lands in the same UTC hour (2024-06-16 10:00), so each
 * series is a single bucket at `PARITY_T0`. That is the point: the fixtures fix
 * the *values*, and these cases fix the fact that four dialects render and
 * execute the same bucketing, the same aggregates and the same predicate
 * vocabulary to the same numbers.
 *
 * Appended last, as its own block, so the delegated and generic goldens stay
 * exactly where #349 and #304 left them.
 */
const INSIGHT_PARITY_CASES: readonly ParityCase[] = [
  {
    // count(*) over every event type: all 23 fixture events in one hour bucket.
    name: "metricBuckets:count",
    build: (d) =>
      buildMetricBuckets(PID, { ...PARITY_RANGE, metric: "list_sessions", bucket: "hour" }, d),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 23, sample_size: 23 }],
  },
  {
    // count(DISTINCT session_id) over `session_start`: s1 and s2.
    name: "metricBuckets:sessions",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "rendering_technology", bucket: "hour" },
        d,
      ),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 2, sample_size: 2 }],
  },
  {
    // quantile(fps, 0.5) over the three `frame_perf` samples (60, 30, 45) → 45.
    name: "metricBuckets:quantile",
    build: (d) =>
      buildMetricBuckets(PID, { ...PARITY_RANGE, metric: "perf_summary", bucket: "hour" }, d),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 45, sample_size: 3 }],
  },
  {
    // sum(visible_ms) over `mesh_visibility` with a non-empty mesh: 4000 + 2000.
    name: "metricBuckets:sum",
    build: (d) =>
      buildMetricBuckets(PID, { ...PARITY_RANGE, metric: "mesh_dwell", bucket: "hour" }, d),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 6000, sample_size: 2 }],
  },
  {
    // The geometry guard: `camera_sample` rows whose `direction` carries all
    // three components — the same predicate `buildCameraDirectionHeatmap` applies
    // before it bins, so the series total equals that heatmap's own row total.
    name: "metricBuckets:geometry",
    build: (d) =>
      buildMetricBuckets(PID, { ...PARITY_RANGE, metric: "camera_heatmap", bucket: "hour" }, d),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 3, sample_size: 3 }],
  },
  {
    // Scene scoping plus an equality predicate: clicks in `lobby` that hit
    // nothing. Both lobby clicks hit a mesh, so the series is empty — a bucket
    // with no matching events is absent, never a zero row.
    name: "metricBuckets:emptySeries",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "dead_clicks", bucket: "hour", scene: "lobby" },
        d,
      ),
    sortKeys: ["bucket"],
    golden: [],
  },
  {
    // Day grain over the day-wide range: the same 19 events, one calendar-day
    // bucket, proving the grain is a parameter rather than a second query.
    name: "metricBuckets:dayGrain",
    build: (d) =>
      buildMetricBuckets(PID, { ...PARITY_DAY_RANGE, metric: "list_sessions", bucket: "day" }, d),
    sortKeys: ["bucket"],
    golden: [{ bucket: Date.UTC(2024, 5, 16), value: 23, sample_size: 23 }],
  },

  // --- anomalies (#306): the grouped split --------------------------------
  //
  // The same measure, the same predicates, plus one promoted column in the
  // `SELECT` / `GROUP BY` / `ORDER BY`. It is what `anomalies` re-reads to say
  // *which* value inside a metric accounts for an anomalous bucket, and it is
  // the only new per-dialect SQL the primitive involves — so parity here is
  // parity for contributor attribution as a whole. One case per shape the split
  // has to survive: a multi-channel count, a summed value column, and a distinct
  // count (where the grouping key also changes what "distinct" ranges over).
  {
    // Split a two-channel error count by the channel: one diagnostic, one
    // runtime error, in the same hour bucket.
    name: "metricBuckets:splitEventType",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "error_heatmap", bucket: "hour", groupBy: "event_type" },
        d,
      ),
    sortKeys: ["bucket", "dimension_value"],
    golden: [
      { bucket: PARITY_T0, dimension_value: "graphics_diagnostic", value: 1, sample_size: 1 },
      { bucket: PARITY_T0, dimension_value: "runtime_error", value: 1, sample_size: 1 },
    ],
  },
  {
    // sum(visible_ms) split by mesh: the 6000 ms the ungrouped case reports is
    // 4000 on `box` and 2000 on `sphere` — the shares an attribution reads.
    name: "metricBuckets:splitMesh",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "mesh_dwell", bucket: "hour", groupBy: "mesh" },
        d,
      ),
    sortKeys: ["bucket", "dimension_value"],
    golden: [
      { bucket: PARITY_T0, dimension_value: "box", value: 4000, sample_size: 1 },
      { bucket: PARITY_T0, dimension_value: "sphere", value: 2000, sample_size: 1 },
    ],
  },
  {
    // count(DISTINCT session_id) split by scene: the grouping key narrows what
    // "distinct" ranges over, so the two sessions become one per scene rather
    // than two in both.
    name: "metricBuckets:splitScene",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "rendering_technology", bucket: "hour", groupBy: "scene" },
        d,
      ),
    sortKeys: ["bucket", "dimension_value"],
    golden: [
      { bucket: PARITY_T0, dimension_value: "arena", value: 1, sample_size: 1 },
      { bucket: PARITY_T0, dimension_value: "lobby", value: 1, sample_size: 1 },
    ],
  },
  // --- significance / scene health (#307) ---
  //
  // The named auxiliary series (`measures.ts`, `BUCKET_MEASURE_VARIANTS`) render
  // through the same builder, so only the shapes they *add* need a case: a rate
  // denominator, a new promoted value column, and a non-median quantile.
  {
    // A rate denominator: every `pointer_click`, against `dead_clicks`, whose
    // main measure counts only the clicks that hit nothing. Three clicks in the
    // fixtures; two of them hit a mesh, which is why the main series over the
    // same window is the one the `emptySeries` case pins.
    name: "metricBuckets:rateDenominator",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "dead_clicks", series: "denominator", bucket: "hour" },
        d,
      ),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 3, sample_size: 3 }],
  },
  {
    // `sum(long_frames)` — a promoted column no main measure reads. The same
    // raw material `buildJankRate` sums per session, pooled here instead.
    name: "metricBuckets:longFrames",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "jank_rate", series: "numerator", bucket: "hour" },
        d,
      ),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 8, sample_size: 3 }],
  },
  {
    // A tail quantile rather than the median: q = 0.05 over the three
    // `frame_perf` samples (60, 30, 45) is 30 + (45 - 30) * 0.1 = 31.5 under
    // the type-7 interpolation all four dialects use. It lands *between* two
    // samples rather than on one, which is exactly why it needs a case of its
    // own: an engine that returned an actual element instead of interpolating
    // would pass `metricBuckets:quantile` and fail here.
    name: "metricBuckets:tailQuantile",
    build: (d) =>
      buildMetricBuckets(
        PID,
        { ...PARITY_RANGE, metric: "perf_summary", series: "p05", bucket: "hour" },
        d,
      ),
    sortKeys: ["bucket"],
    golden: [{ bucket: PARITY_T0, value: 31.5, sample_size: 3 }],
  },
];

/** Every case the cross-engine harness runs: delegated, then generic, then insights. */
export const PARITY_CASES: readonly ParityCase[] = [
  ...DELEGATED_PARITY_CASES,
  ...GENERIC_PARITY_CASES,
  ...INSIGHT_PARITY_CASES,
];

/** The subset compiled through the generic group-by tier (#304). */
export const GENERIC_PARITY_CASE_NAMES: readonly string[] = GENERIC_PARITY_CASES.map(
  (parityCase) => parityCase.name,
);
