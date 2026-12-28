import {
  buildCameraDirectionHeatmap,
  buildViewCoverageHistogram,
  buildCameraDistance,
  buildCameraPositionHeatmap,
  buildClickGazeRay,
  buildCustomEventVocabulary,
  buildDeadClicks,
  buildRageClicks,
  buildHoverDwell,
  buildCompileStalls,
  buildArPlacementTimeToPlace,
  buildArPlacementAttempts,
  buildArPlacementSurfaces,
  buildResourceSummary,
  buildCapabilityChanges,
  buildCameraGestures,
  buildDistinctScenes,
  buildEventTypeCounts,
  buildMetricBuckets,
  toMetricBucketRows,
  buildFlowHeatmap,
  buildFunnel,
  buildSceneRetention,
  buildLoadBounceFunnel,
  buildVariantLeaderboard,
  buildListSessions,
  buildNavigationStats,
  buildBacktrackRatio,
  buildXrRotationRate,
  buildXrSourceUsage,
  buildXrAbandonment,
  buildXrLocomotionComfort,
  buildTrackingQuality,
  buildInteractionsBySource,
  buildMeshDwell,
  buildMeshBlindSpots,
  buildMeshInteractionKinds,
  buildReachability,
  buildPerfSummary,
  buildPerfDistribution,
  buildFpsHistogram,
  buildFrameTimePercentiles,
  buildJankRate,
  buildPerfChurn,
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
  buildPerfHeatmap,
  buildSessionTrajectory,
  buildAggregateTrajectories,
  buildRenderScaleTruth,
  buildTimeseries,
  buildTopMeshes,
  buildTopMeshesBySource,
  buildTopMeshesTrend,
  buildTopInputActions,
  foldCustomEventVocabulary,
  foldMetricRows,
  foldVariantLeaderboard,
  buildWorldHeatmap,
  buildWorldHeatmapStats,
  buildGazeHeatmap,
  buildGazeHeatmapStats,
  createDuckdbClient,
  compileMetric,
  duckdbDialect,
  duckdbCreateAnnotation,
  duckdbCreateSavedAnalysis,
  duckdbDeleteAnnotation,
  duckdbDeleteGlossaryEntry,
  duckdbDeleteSavedAnalysis,
  duckdbCreatePanelSpec,
  duckdbListPanelSpecs,
  duckdbUpdatePanelSpec,
  duckdbDeletePanelSpec,
  duckdbGetSceneRegions,
  duckdbGetSceneRepresentation,
  duckdbGetSessionEvents,
  duckdbGetSessionMeta,
  duckdbGetProject,
  duckdbInsertEvents,
  duckdbPruneEvents,
  duckdbListAnnotations,
  duckdbListGlossary,
  duckdbListSavedAnalyses,
  duckdbListSceneRegions,
  duckdbListSceneRepresentations,
  duckdbPutGlossaryEntry,
  duckdbPutSceneRegions,
  duckdbListSubscriptions,
  duckdbListEnabledSubscriptions,
  duckdbGetSubscription,
  duckdbCreateSubscription,
  duckdbSetSubscriptionEnabled,
  duckdbDeleteSubscription,
  duckdbRecordSubscriptionOutcome,
  duckdbGetWebhookSecret,
  duckdbRecordSubscriptionEvent,
  duckdbListSubscriptionEvents,
  duckdbResolveApiKey,
  duckdbRecordAudit,
  duckdbListAudit,
  duckdbPruneAudit,
  duckdbStreamSessionEvents,
  duckdbUpsertSceneProxy,
  migrateDuckdb,
  readDbSettings,
  runDuckdbQuery,
  type CameraDistanceBucketRow,
  type ClickGazeRayRow,
  type CoverageVoxelRow,
  type PerfHeatmapVoxelRow,
  type DeadClickRow,
  type RageClickRow,
  type HoverDwellRow,
  type CompileStallRow,
  type ArPlacementTimeToPlaceRow,
  type ArPlacementAttemptsRow,
  type ArPlacementSurfaceRow,
  type ResourceSummaryRow,
  type CapabilityChangeRow,
  type CameraGestureRow,
  type DirectionBinRow,
  type ViewCoverageHistogramRow,
  type DuckdbClient,
  type EventTypeCountRow,
  type FlowLinkRow,
  type FunnelStepResultRow,
  type SceneRetentionRow,
  type LoadBounceBandRow,
  type VariantLeaderboardCountsRow,
  type HeatmapBinRow,
  type MeshCountRow,
  type MeshDwellRow,
  type MeshBlindSpotRow,
  type MeshInteractionKindRow,
  type ReachabilityBinRow,
  type MeshSourceCountRow,
  type MeshTrendPointRow,
  type CustomEventVocabularySampleRow,
  type InputActionCountRow,
  type NavigationStatsRow,
  type BacktrackRatioRow,
  type XrRotationRateRow,
  type XrSourceUsageRow,
  type XrAbandonmentRow,
  type XrLocomotionRow,
  type BoundaryContactsRow,
  type TrackingQualityRow,
  type InteractionSourceRow,
  type PerfSummaryRow,
  type RenderScaleTruthRow,
  type AggregateTrajectoryPointRow,
  type PerfDistributionRow,
  type FpsHistogramRow,
  type FrameTimePercentileRow,
  type JankRateRow,
  type PerfChurnRow,
  type PerfByDeviceRow,
  type PerfBySceneRow,
  type ResourcePercentileRow,
  type StabilityCountRow,
  type GraphicsDiagnosticCountRow,
  type RenderingTechnologyRow,
  type PositionBinRow,
  type SceneRow,
  type SessionSummaryRow,
  type SpatialStatsRow,
  type TimeseriesBucketRow,
  type TrajectoryPointRow,
  type WorldHeatmapBinRow,
} from "@uptimizr/db";
import type { CollectorStore } from "./store.js";

/**
 * OSS default store (ADR 0020): a single persisted DuckDB file holding both
 * events and metadata, with the **full** analytics surface — no stubbed
 * aggregates. In-process and zero-service, so a self-hosted collector needs no
 * external database. Every aggregation is the dialect-agnostic builder rendered
 * with {@link duckdbDialect}; metadata (projects, API keys, scene registry) is
 * re-homed into the same file.
 *
 * The schema is migrated on creation (migrations are idempotent), so the store
 * is usable out of the box. Pass `":memory:"` for an ephemeral store (tests).
 */
export async function createDuckdbStore(path?: string): Promise<CollectorStore> {
  const filePath = path ?? readDbSettings().duckdb.path;
  const db: DuckdbClient = await createDuckdbClient(filePath);
  await migrateDuckdb(db);

  return {
    engine: "duckdb",
    resolveApiKey: (key) => duckdbResolveApiKey(db, key),
    recordAudit: (entry) => duckdbRecordAudit(db, entry),
    listAudit: (projectId, opts) => duckdbListAudit(db, projectId, opts),
    pruneAudit: (cutoffMs) => duckdbPruneAudit(db, cutoffMs),
    projectExists: async (projectId) => (await duckdbGetProject(db, projectId)) !== null,
    insertEvents: (events) => duckdbInsertEvents(db, [...events]),
    pruneEvents: (cutoffMs) => duckdbPruneEvents(db, cutoffMs),
    // Query DSL v1 (ADR 0051 §3): any registry metric, compiled onto its own
    // aggregation builder and run through the same DuckDB path — and therefore
    // the same parity coverage and the same numeric coercion — as the canned
    // aggregates below.
    runMetric: async (projectId, metric, options) =>
      foldMetricRows(
        metric,
        await runDuckdbQuery<Record<string, unknown>>(
          db,
          compileMetric(metric, projectId, options, duckdbDialect),
        ),
      ),
    // `explain: true` (#304): the same compilation, not executed.
    describeMetric: (projectId, metric, options) => ({
      dialect: duckdbDialect.name,
      spec: compileMetric(metric, projectId, options, duckdbDialect),
    }),
    listSessions: (projectId, opts = {}) =>
      runDuckdbQuery<SessionSummaryRow>(db, buildListSessions(projectId, opts, duckdbDialect)),
    pointerHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<HeatmapBinRow>(db, buildPointerHeatmap(projectId, opts, duckdbDialect)),
    meshUvHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<HeatmapBinRow>(db, buildMeshUvHeatmap(projectId, opts, duckdbDialect)),
    worldHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<WorldHeatmapBinRow>(db, buildWorldHeatmap(projectId, opts, duckdbDialect)),
    worldHeatmapStats: async (projectId, opts = {}) => {
      const rows = await runDuckdbQuery<SpatialStatsRow>(
        db,
        buildWorldHeatmapStats(projectId, opts, duckdbDialect),
      );
      return rows[0] ?? { cells: 0, hits: 0 };
    },
    gazeHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<WorldHeatmapBinRow>(db, buildGazeHeatmap(projectId, opts, duckdbDialect)),
    gazeHeatmapStats: async (projectId, opts = {}) => {
      const rows = await runDuckdbQuery<SpatialStatsRow>(
        db,
        buildGazeHeatmapStats(projectId, opts, duckdbDialect),
      );
      return rows[0] ?? { cells: 0, hits: 0 };
    },
    cameraHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<DirectionBinRow>(
        db,
        buildCameraDirectionHeatmap(projectId, opts, duckdbDialect),
      ),
    viewCoverageHistogram: (projectId, opts = {}) =>
      runDuckdbQuery<ViewCoverageHistogramRow>(
        db,
        buildViewCoverageHistogram(projectId, opts, duckdbDialect),
      ),
    cameraPositionHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<PositionBinRow>(
        db,
        buildCameraPositionHeatmap(projectId, opts, duckdbDialect),
      ),
    sessionTrajectory: (projectId, sessionId, opts = {}) =>
      runDuckdbQuery<TrajectoryPointRow>(
        db,
        buildSessionTrajectory(projectId, { ...opts, session: sessionId }, duckdbDialect),
      ),
    aggregateTrajectories: (projectId, opts = {}) =>
      runDuckdbQuery<AggregateTrajectoryPointRow>(
        db,
        buildAggregateTrajectories(projectId, opts, duckdbDialect),
      ),
    clickGazeRays: (projectId, opts = {}) =>
      runDuckdbQuery<ClickGazeRayRow>(db, buildClickGazeRay(projectId, opts, duckdbDialect)),
    flowHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<FlowLinkRow>(db, buildFlowHeatmap(projectId, opts, duckdbDialect)),
    topMeshes: (projectId, opts = {}) =>
      runDuckdbQuery<MeshCountRow>(db, buildTopMeshes(projectId, opts, duckdbDialect)),
    topMeshesBySource: (projectId, opts = {}) =>
      runDuckdbQuery<MeshSourceCountRow>(
        db,
        buildTopMeshesBySource(projectId, opts, duckdbDialect),
      ),
    topMeshesTrend: (projectId, opts = {}) =>
      runDuckdbQuery<MeshTrendPointRow>(db, buildTopMeshesTrend(projectId, opts, duckdbDialect)),
    meshDwell: (projectId, opts = {}) =>
      runDuckdbQuery<MeshDwellRow>(db, buildMeshDwell(projectId, opts, duckdbDialect)),
    meshBlindSpots: (projectId, opts = {}) =>
      runDuckdbQuery<MeshBlindSpotRow>(db, buildMeshBlindSpots(projectId, opts, duckdbDialect)),
    meshInteractionKinds: (projectId, opts = {}) =>
      runDuckdbQuery<MeshInteractionKindRow>(
        db,
        buildMeshInteractionKinds(projectId, opts, duckdbDialect),
      ),
    reachability: (projectId, opts = {}) =>
      runDuckdbQuery<ReachabilityBinRow>(db, buildReachability(projectId, opts, duckdbDialect)),
    deadClicks: (projectId, opts = {}) =>
      runDuckdbQuery<DeadClickRow>(db, buildDeadClicks(projectId, opts, duckdbDialect)),
    rageClicks: (projectId, opts = {}) =>
      runDuckdbQuery<RageClickRow>(db, buildRageClicks(projectId, opts, duckdbDialect)),
    hoverDwell: (projectId, opts = {}) =>
      runDuckdbQuery<HoverDwellRow>(db, buildHoverDwell(projectId, opts, duckdbDialect)),
    compileStalls: (projectId, opts = {}) =>
      runDuckdbQuery<CompileStallRow>(db, buildCompileStalls(projectId, opts, duckdbDialect)),
    arPlacementTimeToPlace: (projectId, opts = {}) =>
      runDuckdbQuery<ArPlacementTimeToPlaceRow>(
        db,
        buildArPlacementTimeToPlace(projectId, opts, duckdbDialect),
      ),
    arPlacementAttempts: (projectId, opts = {}) =>
      runDuckdbQuery<ArPlacementAttemptsRow>(
        db,
        buildArPlacementAttempts(projectId, opts, duckdbDialect),
      ),
    arPlacementSurfaces: (projectId, opts = {}) =>
      runDuckdbQuery<ArPlacementSurfaceRow>(
        db,
        buildArPlacementSurfaces(projectId, opts, duckdbDialect),
      ),
    resourceSummary: (projectId, opts = {}) =>
      runDuckdbQuery<ResourceSummaryRow>(db, buildResourceSummary(projectId, opts, duckdbDialect)),
    capabilityChanges: (projectId, opts = {}) =>
      runDuckdbQuery<CapabilityChangeRow>(
        db,
        buildCapabilityChanges(projectId, opts, duckdbDialect),
      ),
    cameraGestures: (projectId, opts = {}) =>
      runDuckdbQuery<CameraGestureRow>(db, buildCameraGestures(projectId, opts, duckdbDialect)),
    perfSummary: (projectId, opts = {}) =>
      runDuckdbQuery<PerfSummaryRow>(db, buildPerfSummary(projectId, opts, duckdbDialect)),
    renderScaleTruth: (projectId, opts = {}) =>
      runDuckdbQuery<RenderScaleTruthRow>(
        db,
        buildRenderScaleTruth(projectId, opts, duckdbDialect),
      ),
    perfDistribution: (projectId, opts = {}) =>
      runDuckdbQuery<PerfDistributionRow>(
        db,
        buildPerfDistribution(projectId, opts, duckdbDialect),
      ),
    fpsHistogram: (projectId, opts = {}) =>
      runDuckdbQuery<FpsHistogramRow>(db, buildFpsHistogram(projectId, opts, duckdbDialect)),
    frameTimePercentiles: (projectId, opts = {}) =>
      runDuckdbQuery<FrameTimePercentileRow>(
        db,
        buildFrameTimePercentiles(projectId, opts, duckdbDialect),
      ),
    jankRate: (projectId, opts = {}) =>
      runDuckdbQuery<JankRateRow>(db, buildJankRate(projectId, opts, duckdbDialect)),
    perfChurn: (projectId, opts = {}) =>
      runDuckdbQuery<PerfChurnRow>(db, buildPerfChurn(projectId, opts, duckdbDialect)),
    perfByDevice: (projectId, opts = {}) =>
      runDuckdbQuery<PerfByDeviceRow>(db, buildPerfByDevice(projectId, opts, duckdbDialect)),
    perfByScene: (projectId, opts = {}) =>
      runDuckdbQuery<PerfBySceneRow>(db, buildPerfByScene(projectId, opts, duckdbDialect)),
    resourcePercentiles: (projectId, opts = {}) =>
      runDuckdbQuery<ResourcePercentileRow>(
        db,
        buildResourcePercentiles(projectId, opts, duckdbDialect),
      ),
    stabilityCounts: (projectId, opts = {}) =>
      runDuckdbQuery<StabilityCountRow>(db, buildStabilityCounts(projectId, opts, duckdbDialect)),
    graphicsDiagnosticCounts: (projectId, opts = {}) =>
      runDuckdbQuery<GraphicsDiagnosticCountRow>(
        db,
        buildGraphicsDiagnosticCounts(projectId, opts, duckdbDialect),
      ),
    errorHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<WorldHeatmapBinRow>(db, buildErrorHeatmap(projectId, opts, duckdbDialect)),
    boundaryHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<WorldHeatmapBinRow>(db, buildBoundaryHeatmap(projectId, opts, duckdbDialect)),
    boundaryHeatmapStats: async (projectId, opts = {}) => {
      const rows = await runDuckdbQuery<SpatialStatsRow>(
        db,
        buildBoundaryHeatmapStats(projectId, opts, duckdbDialect),
      );
      return rows[0] ?? { cells: 0, hits: 0 };
    },
    renderingTechnology: (projectId, opts = {}) =>
      runDuckdbQuery<RenderingTechnologyRow>(
        db,
        buildRenderingTechnology(projectId, opts, duckdbDialect),
      ),
    sceneCoverage: (projectId, opts = {}) =>
      runDuckdbQuery<CoverageVoxelRow>(db, buildSceneCoverage(projectId, opts, duckdbDialect)),
    perfHeatmap: (projectId, opts = {}) =>
      runDuckdbQuery<PerfHeatmapVoxelRow>(db, buildPerfHeatmap(projectId, opts, duckdbDialect)),
    cameraDistance: (projectId, opts = {}) =>
      runDuckdbQuery<CameraDistanceBucketRow>(
        db,
        buildCameraDistance(projectId, opts, duckdbDialect),
      ),
    navigationStats: (projectId, opts = {}) =>
      runDuckdbQuery<NavigationStatsRow>(db, buildNavigationStats(projectId, opts, duckdbDialect)),
    backtrackRatio: (projectId, opts = {}) =>
      runDuckdbQuery<BacktrackRatioRow>(db, buildBacktrackRatio(projectId, opts, duckdbDialect)),
    xrRotationRate: (projectId, opts = {}) =>
      runDuckdbQuery<XrRotationRateRow>(db, buildXrRotationRate(projectId, opts, duckdbDialect)),
    xrSourceUsage: (projectId, opts = {}) =>
      runDuckdbQuery<XrSourceUsageRow>(db, buildXrSourceUsage(projectId, opts, duckdbDialect)),
    xrAbandonment: (projectId, opts = {}) =>
      runDuckdbQuery<XrAbandonmentRow>(db, buildXrAbandonment(projectId, opts, duckdbDialect)),
    xrLocomotion: (projectId, opts = {}) =>
      runDuckdbQuery<XrLocomotionRow>(db, buildXrLocomotionComfort(projectId, opts, duckdbDialect)),
    boundaryContacts: (projectId, opts = {}) =>
      runDuckdbQuery<BoundaryContactsRow>(
        db,
        buildBoundaryContacts(projectId, opts, duckdbDialect),
      ),
    trackingQuality: (projectId, opts = {}) =>
      runDuckdbQuery<TrackingQualityRow>(db, buildTrackingQuality(projectId, opts, duckdbDialect)),
    interactionsBySource: (projectId, opts = {}) =>
      runDuckdbQuery<InteractionSourceRow>(
        db,
        buildInteractionsBySource(projectId, opts, duckdbDialect),
      ),
    topInputActions: (projectId, opts = {}) =>
      runDuckdbQuery<InputActionCountRow>(db, buildTopInputActions(projectId, opts, duckdbDialect)),
    // Discovered custom-event vocabulary (ADR 0051 §5): the SQL counts and
    // samples, the pure fold turns the sampled payloads into prop types. The
    // raw payload stops here and never reaches a route.
    customEventVocabulary: async (projectId, opts = {}) =>
      foldCustomEventVocabulary(
        await runDuckdbQuery<CustomEventVocabularySampleRow>(
          db,
          buildCustomEventVocabulary(projectId, opts, duckdbDialect),
        ),
      ),
    scenes: (projectId, opts = {}) =>
      runDuckdbQuery<SceneRow>(db, buildDistinctScenes(projectId, opts, duckdbDialect)),
    timeseries: (projectId, opts = {}) =>
      runDuckdbQuery<TimeseriesBucketRow>(db, buildTimeseries(projectId, opts, duckdbDialect)),
    eventTypeCounts: (projectId, opts = {}) =>
      runDuckdbQuery<EventTypeCountRow>(db, buildEventTypeCounts(projectId, opts, duckdbDialect)),
    // The one bucket series behind `baseline` and `movers` (ADR 0051 §4). The
    // spec carries no registry metric of its own, so the store edge has no row
    // schema to coerce it against — `toMetricBucketRows` parses the numbers,
    // which is what keeps the engines that string-encode 64-bit counts honest.
    metricBuckets: async (projectId, opts) =>
      toMetricBucketRows(
        await runDuckdbQuery<Record<string, unknown>>(
          db,
          buildMetricBuckets(projectId, opts, duckdbDialect),
        ),
      ),
    funnel: (projectId, opts) =>
      runDuckdbQuery<FunnelStepResultRow>(db, buildFunnel(projectId, opts, duckdbDialect)),
    sceneRetention: (projectId, opts) =>
      runDuckdbQuery<SceneRetentionRow>(db, buildSceneRetention(projectId, opts, duckdbDialect)),
    loadBounceFunnel: (projectId, opts = {}) =>
      runDuckdbQuery<LoadBounceBandRow>(db, buildLoadBounceFunnel(projectId, opts, duckdbDialect)),
    variantLeaderboard: async (projectId, opts) =>
      foldVariantLeaderboard(
        await runDuckdbQuery<VariantLeaderboardCountsRow>(
          db,
          buildVariantLeaderboard(projectId, opts, duckdbDialect),
        ),
      ),
    getSessionEvents: (projectId, sessionId) => duckdbGetSessionEvents(db, projectId, sessionId),
    streamSessionEvents: (projectId, sessionId) =>
      duckdbStreamSessionEvents(db, projectId, sessionId),
    getSessionMeta: (projectId, sessionId) => duckdbGetSessionMeta(db, projectId, sessionId),
    putSceneProxy: (projectId, proxy, label) => duckdbUpsertSceneProxy(db, projectId, proxy, label),
    getSceneRepresentation: (projectId, sceneId) =>
      duckdbGetSceneRepresentation(db, projectId, sceneId),
    listSceneRepresentations: (projectId) => duckdbListSceneRepresentations(db, projectId),
    putSceneRegions: (projectId, sceneId, regions) =>
      duckdbPutSceneRegions(db, projectId, sceneId, regions),
    getSceneRegions: (projectId, sceneId) => duckdbGetSceneRegions(db, projectId, sceneId),
    listSceneRegions: (projectId) => duckdbListSceneRegions(db, projectId),
    createAnnotation: (projectId, input) => duckdbCreateAnnotation(db, projectId, input),
    listAnnotations: (projectId, opts) => duckdbListAnnotations(db, projectId, opts),
    deleteAnnotation: (projectId, id) => duckdbDeleteAnnotation(db, projectId, id),
    putGlossaryEntry: (projectId, input) => duckdbPutGlossaryEntry(db, projectId, input),
    listGlossary: (projectId, opts) => duckdbListGlossary(db, projectId, opts),
    deleteGlossaryEntry: (projectId, term) => duckdbDeleteGlossaryEntry(db, projectId, term),
    createSavedAnalysis: (projectId, input) => duckdbCreateSavedAnalysis(db, projectId, input),
    listSavedAnalyses: (projectId, opts) => duckdbListSavedAnalyses(db, projectId, opts),
    deleteSavedAnalysis: (projectId, id) => duckdbDeleteSavedAnalysis(db, projectId, id),
    createPanelSpec: (projectId, input) => duckdbCreatePanelSpec(db, projectId, input),
    listPanelSpecs: (projectId, opts) => duckdbListPanelSpecs(db, projectId, opts),
    updatePanelSpec: (projectId, id, input) => duckdbUpdatePanelSpec(db, projectId, id, input),
    deletePanelSpec: (projectId, id) => duckdbDeletePanelSpec(db, projectId, id),
    listSubscriptions: (projectId) => duckdbListSubscriptions(db, projectId),
    listEnabledSubscriptions: (limit) => duckdbListEnabledSubscriptions(db, limit),
    getSubscription: (projectId, id) => duckdbGetSubscription(db, projectId, id),
    createSubscription: (projectId, sub) => duckdbCreateSubscription(db, projectId, sub),
    setSubscriptionEnabled: (projectId, id, enabled) =>
      duckdbSetSubscriptionEnabled(db, projectId, id, enabled),
    deleteSubscription: (projectId, id) => duckdbDeleteSubscription(db, projectId, id),
    recordSubscriptionOutcome: (projectId, id, outcome) =>
      duckdbRecordSubscriptionOutcome(db, projectId, id, outcome),
    getWebhookSecret: (projectId, id) => duckdbGetWebhookSecret(db, projectId, id),
    recordSubscriptionEvent: (entry) => duckdbRecordSubscriptionEvent(db, entry),
    listSubscriptionEvents: (projectId, id, opts) =>
      duckdbListSubscriptionEvents(db, projectId, id, opts),
    async close() {
      await db.close();
    },
  };
}
