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
  clickhouseDialect,
  compileMetric,
  readDbSettings,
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
import {
  createClickhouseClient,
  migrateClickhouse,
  runClickhouseQuery,
  insertEvents as chInsertEvents,
  pruneEvents as chPruneEvents,
  getSessionEvents as chGetSessionEvents,
  streamSessionEvents as chStreamSessionEvents,
  getSessionMeta as chGetSessionMeta,
  getProject as chGetProject,
  resolveApiKey as chResolveApiKey,
  recordAudit as chRecordAudit,
  listAudit as chListAudit,
  pruneAudit as chPruneAudit,
  upsertSceneProxy as chUpsertSceneProxy,
  getSceneRepresentation as chGetSceneRepresentation,
  listSceneRepresentations as chListSceneRepresentations,
  putSceneRegions as chPutSceneRegions,
  listSubscriptions as chListSubscriptions,
  listEnabledSubscriptions as chListEnabledSubscriptions,
  getSubscription as chGetSubscription,
  createSubscription as chCreateSubscription,
  setSubscriptionEnabled as chSetSubscriptionEnabled,
  deleteSubscription as chDeleteSubscription,
  recordSubscriptionOutcome as chRecordSubscriptionOutcome,
  getWebhookSecret as chGetWebhookSecret,
  recordSubscriptionEvent as chRecordSubscriptionEvent,
  listSubscriptionEvents as chListSubscriptionEvents,
  getSceneRegions as chGetSceneRegions,
  listSceneRegions as chListSceneRegions,
  createAnnotation as chCreateAnnotation,
  listAnnotations as chListAnnotations,
  deleteAnnotation as chDeleteAnnotation,
  putGlossaryEntry as chPutGlossaryEntry,
  listGlossary as chListGlossary,
  deleteGlossaryEntry as chDeleteGlossaryEntry,
  createSavedAnalysis as chCreateSavedAnalysis,
  listSavedAnalyses as chListSavedAnalyses,
  deleteSavedAnalysis as chDeleteSavedAnalysis,
  createPanelSpec as chCreatePanelSpec,
  listPanelSpecs as chListPanelSpecs,
  updatePanelSpec as chUpdatePanelSpec,
  deletePanelSpec as chDeletePanelSpec,
  type ClickhouseClient,
} from "@uptimizr/db-clickhouse";
import type { CollectorStore } from "./store.js";

/**
 * Optional single-tenant ClickHouse store (ADR 0020): the scale path for
 * self-hosters who outgrow DuckDB's single read-write process. It carries the
 * **full** analytics surface — no stubbed aggregates — by rendering the same
 * dialect-agnostic builders with {@link clickhouseDialect} and executing them
 * over a ClickHouse server. Events live in the wide `events` table (plus the
 * dedicated `node_samples`); metadata (projects, API keys, scene registry) is
 * re-homed into the same database.
 *
 * The schema is migrated on creation (migrations are idempotent and forward-only),
 * so the store is usable out of the box once a ClickHouse server is reachable.
 * Connection settings come from `readDbSettings().clickhouse` (the `CLICKHOUSE_*`
 * env vars).
 */
export async function createClickhouseStore(): Promise<CollectorStore> {
  const settings = readDbSettings().clickhouse;
  const ch: ClickhouseClient = createClickhouseClient(settings);
  await migrateClickhouse(ch, settings);

  const d = clickhouseDialect;
  return {
    engine: "clickhouse",
    resolveApiKey: (key) => chResolveApiKey(ch, key),
    recordAudit: (entry) => chRecordAudit(ch, entry),
    listAudit: (projectId, opts) => chListAudit(ch, projectId, opts),
    pruneAudit: (cutoffMs) => chPruneAudit(ch, cutoffMs),
    projectExists: async (projectId) => (await chGetProject(ch, projectId)) !== null,
    insertEvents: (events) => chInsertEvents(ch, [...events]),
    pruneEvents: (cutoffMs) => chPruneEvents(ch, cutoffMs),
    // Query DSL v1 (ADR 0051 §3): any registry metric, compiled onto its own
    // aggregation builder and run through the same ClickHouse path — and therefore
    // the same parity coverage and the same numeric coercion — as the canned
    // aggregates below.
    runMetric: async (projectId, metric, options) =>
      foldMetricRows(
        metric,
        await runClickhouseQuery<Record<string, unknown>>(
          ch,
          compileMetric(metric, projectId, options, d),
        ),
      ),
    describeMetric: (projectId, metric, options) => ({
      dialect: d.name,
      spec: compileMetric(metric, projectId, options, d),
    }),
    listSessions: (projectId, opts = {}) =>
      runClickhouseQuery<SessionSummaryRow>(ch, buildListSessions(projectId, opts, d)),
    pointerHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<HeatmapBinRow>(ch, buildPointerHeatmap(projectId, opts, d)),
    meshUvHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<HeatmapBinRow>(ch, buildMeshUvHeatmap(projectId, opts, d)),
    worldHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<WorldHeatmapBinRow>(ch, buildWorldHeatmap(projectId, opts, d)),
    worldHeatmapStats: async (projectId, opts = {}) => {
      const rows = await runClickhouseQuery<SpatialStatsRow>(
        ch,
        buildWorldHeatmapStats(projectId, opts, d),
      );
      return rows[0] ?? { cells: 0, hits: 0 };
    },
    gazeHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<WorldHeatmapBinRow>(ch, buildGazeHeatmap(projectId, opts, d)),
    gazeHeatmapStats: async (projectId, opts = {}) => {
      const rows = await runClickhouseQuery<SpatialStatsRow>(
        ch,
        buildGazeHeatmapStats(projectId, opts, d),
      );
      return rows[0] ?? { cells: 0, hits: 0 };
    },
    cameraHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<DirectionBinRow>(ch, buildCameraDirectionHeatmap(projectId, opts, d)),
    viewCoverageHistogram: (projectId, opts = {}) =>
      runClickhouseQuery<ViewCoverageHistogramRow>(
        ch,
        buildViewCoverageHistogram(projectId, opts, d),
      ),
    cameraPositionHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<PositionBinRow>(ch, buildCameraPositionHeatmap(projectId, opts, d)),
    sessionTrajectory: (projectId, sessionId, opts = {}) =>
      runClickhouseQuery<TrajectoryPointRow>(
        ch,
        buildSessionTrajectory(projectId, { ...opts, session: sessionId }, d),
      ),
    aggregateTrajectories: (projectId, opts = {}) =>
      runClickhouseQuery<AggregateTrajectoryPointRow>(
        ch,
        buildAggregateTrajectories(projectId, opts, d),
      ),
    clickGazeRays: (projectId, opts = {}) =>
      runClickhouseQuery<ClickGazeRayRow>(ch, buildClickGazeRay(projectId, opts, d)),
    flowHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<FlowLinkRow>(ch, buildFlowHeatmap(projectId, opts, d)),
    topMeshes: (projectId, opts = {}) =>
      runClickhouseQuery<MeshCountRow>(ch, buildTopMeshes(projectId, opts, d)),
    topMeshesBySource: (projectId, opts = {}) =>
      runClickhouseQuery<MeshSourceCountRow>(ch, buildTopMeshesBySource(projectId, opts, d)),
    topMeshesTrend: (projectId, opts = {}) =>
      runClickhouseQuery<MeshTrendPointRow>(ch, buildTopMeshesTrend(projectId, opts, d)),
    meshDwell: (projectId, opts = {}) =>
      runClickhouseQuery<MeshDwellRow>(ch, buildMeshDwell(projectId, opts, d)),
    meshBlindSpots: (projectId, opts = {}) =>
      runClickhouseQuery<MeshBlindSpotRow>(ch, buildMeshBlindSpots(projectId, opts, d)),
    meshInteractionKinds: (projectId, opts = {}) =>
      runClickhouseQuery<MeshInteractionKindRow>(ch, buildMeshInteractionKinds(projectId, opts, d)),
    reachability: (projectId, opts = {}) =>
      runClickhouseQuery<ReachabilityBinRow>(ch, buildReachability(projectId, opts, d)),
    deadClicks: (projectId, opts = {}) =>
      runClickhouseQuery<DeadClickRow>(ch, buildDeadClicks(projectId, opts, d)),
    rageClicks: (projectId, opts = {}) =>
      runClickhouseQuery<RageClickRow>(ch, buildRageClicks(projectId, opts, d)),
    hoverDwell: (projectId, opts = {}) =>
      runClickhouseQuery<HoverDwellRow>(ch, buildHoverDwell(projectId, opts, d)),
    compileStalls: (projectId, opts = {}) =>
      runClickhouseQuery<CompileStallRow>(ch, buildCompileStalls(projectId, opts, d)),
    arPlacementTimeToPlace: (projectId, opts = {}) =>
      runClickhouseQuery<ArPlacementTimeToPlaceRow>(
        ch,
        buildArPlacementTimeToPlace(projectId, opts, d),
      ),
    arPlacementAttempts: (projectId, opts = {}) =>
      runClickhouseQuery<ArPlacementAttemptsRow>(ch, buildArPlacementAttempts(projectId, opts, d)),
    arPlacementSurfaces: (projectId, opts = {}) =>
      runClickhouseQuery<ArPlacementSurfaceRow>(ch, buildArPlacementSurfaces(projectId, opts, d)),
    resourceSummary: (projectId, opts = {}) =>
      runClickhouseQuery<ResourceSummaryRow>(ch, buildResourceSummary(projectId, opts, d)),
    capabilityChanges: (projectId, opts = {}) =>
      runClickhouseQuery<CapabilityChangeRow>(ch, buildCapabilityChanges(projectId, opts, d)),
    cameraGestures: (projectId, opts = {}) =>
      runClickhouseQuery<CameraGestureRow>(ch, buildCameraGestures(projectId, opts, d)),
    perfSummary: (projectId, opts = {}) =>
      runClickhouseQuery<PerfSummaryRow>(ch, buildPerfSummary(projectId, opts, d)),
    renderScaleTruth: (projectId, opts = {}) =>
      runClickhouseQuery<RenderScaleTruthRow>(ch, buildRenderScaleTruth(projectId, opts, d)),
    perfDistribution: (projectId, opts = {}) =>
      runClickhouseQuery<PerfDistributionRow>(ch, buildPerfDistribution(projectId, opts, d)),
    fpsHistogram: (projectId, opts = {}) =>
      runClickhouseQuery<FpsHistogramRow>(ch, buildFpsHistogram(projectId, opts, d)),
    frameTimePercentiles: (projectId, opts = {}) =>
      runClickhouseQuery<FrameTimePercentileRow>(ch, buildFrameTimePercentiles(projectId, opts, d)),
    jankRate: (projectId, opts = {}) =>
      runClickhouseQuery<JankRateRow>(ch, buildJankRate(projectId, opts, d)),
    perfChurn: (projectId, opts = {}) =>
      runClickhouseQuery<PerfChurnRow>(ch, buildPerfChurn(projectId, opts, d)),
    perfByDevice: (projectId, opts = {}) =>
      runClickhouseQuery<PerfByDeviceRow>(ch, buildPerfByDevice(projectId, opts, d)),
    perfByScene: (projectId, opts = {}) =>
      runClickhouseQuery<PerfBySceneRow>(ch, buildPerfByScene(projectId, opts, d)),
    resourcePercentiles: (projectId, opts = {}) =>
      runClickhouseQuery<ResourcePercentileRow>(ch, buildResourcePercentiles(projectId, opts, d)),
    stabilityCounts: (projectId, opts = {}) =>
      runClickhouseQuery<StabilityCountRow>(ch, buildStabilityCounts(projectId, opts, d)),
    graphicsDiagnosticCounts: (projectId, opts = {}) =>
      runClickhouseQuery<GraphicsDiagnosticCountRow>(
        ch,
        buildGraphicsDiagnosticCounts(projectId, opts, d),
      ),
    errorHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<WorldHeatmapBinRow>(ch, buildErrorHeatmap(projectId, opts, d)),
    boundaryHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<WorldHeatmapBinRow>(ch, buildBoundaryHeatmap(projectId, opts, d)),
    boundaryHeatmapStats: async (projectId, opts = {}) => {
      const rows = await runClickhouseQuery<SpatialStatsRow>(
        ch,
        buildBoundaryHeatmapStats(projectId, opts, d),
      );
      return rows[0] ?? { cells: 0, hits: 0 };
    },
    renderingTechnology: (projectId, opts = {}) =>
      runClickhouseQuery<RenderingTechnologyRow>(ch, buildRenderingTechnology(projectId, opts, d)),
    sceneCoverage: (projectId, opts = {}) =>
      runClickhouseQuery<CoverageVoxelRow>(ch, buildSceneCoverage(projectId, opts, d)),
    perfHeatmap: (projectId, opts = {}) =>
      runClickhouseQuery<PerfHeatmapVoxelRow>(ch, buildPerfHeatmap(projectId, opts, d)),
    cameraDistance: (projectId, opts = {}) =>
      runClickhouseQuery<CameraDistanceBucketRow>(ch, buildCameraDistance(projectId, opts, d)),
    navigationStats: (projectId, opts = {}) =>
      runClickhouseQuery<NavigationStatsRow>(ch, buildNavigationStats(projectId, opts, d)),
    backtrackRatio: (projectId, opts = {}) =>
      runClickhouseQuery<BacktrackRatioRow>(ch, buildBacktrackRatio(projectId, opts, d)),
    xrRotationRate: (projectId, opts = {}) =>
      runClickhouseQuery<XrRotationRateRow>(ch, buildXrRotationRate(projectId, opts, d)),
    xrSourceUsage: (projectId, opts = {}) =>
      runClickhouseQuery<XrSourceUsageRow>(ch, buildXrSourceUsage(projectId, opts, d)),
    xrAbandonment: (projectId, opts = {}) =>
      runClickhouseQuery<XrAbandonmentRow>(ch, buildXrAbandonment(projectId, opts, d)),
    xrLocomotion: (projectId, opts = {}) =>
      runClickhouseQuery<XrLocomotionRow>(ch, buildXrLocomotionComfort(projectId, opts, d)),
    boundaryContacts: (projectId, opts = {}) =>
      runClickhouseQuery<BoundaryContactsRow>(ch, buildBoundaryContacts(projectId, opts, d)),
    trackingQuality: (projectId, opts = {}) =>
      runClickhouseQuery<TrackingQualityRow>(ch, buildTrackingQuality(projectId, opts, d)),
    interactionsBySource: (projectId, opts = {}) =>
      runClickhouseQuery<InteractionSourceRow>(ch, buildInteractionsBySource(projectId, opts, d)),
    topInputActions: (projectId, opts = {}) =>
      runClickhouseQuery<InputActionCountRow>(ch, buildTopInputActions(projectId, opts, d)),
    // Discovered custom-event vocabulary (ADR 0051 §5): the SQL counts and
    // samples, the pure fold turns the sampled payloads into prop types. The
    // raw payload stops here and never reaches a route.
    customEventVocabulary: async (projectId, opts = {}) =>
      foldCustomEventVocabulary(
        await runClickhouseQuery<CustomEventVocabularySampleRow>(
          ch,
          buildCustomEventVocabulary(projectId, opts, d),
        ),
      ),
    scenes: (projectId, opts = {}) =>
      runClickhouseQuery<SceneRow>(ch, buildDistinctScenes(projectId, opts, d)),
    timeseries: (projectId, opts = {}) =>
      runClickhouseQuery<TimeseriesBucketRow>(ch, buildTimeseries(projectId, opts, d)),
    eventTypeCounts: (projectId, opts = {}) =>
      runClickhouseQuery<EventTypeCountRow>(ch, buildEventTypeCounts(projectId, opts, d)),
    // The one bucket series behind `baseline` and `movers` (ADR 0051 §4). The
    // spec carries no registry metric of its own, so the store edge has no row
    // schema to coerce it against — `toMetricBucketRows` parses the numbers,
    // which is what keeps the engines that string-encode 64-bit counts honest.
    metricBuckets: async (projectId, opts) =>
      toMetricBucketRows(
        await runClickhouseQuery<Record<string, unknown>>(
          ch,
          buildMetricBuckets(projectId, opts, d),
        ),
      ),
    funnel: (projectId, opts) =>
      runClickhouseQuery<FunnelStepResultRow>(ch, buildFunnel(projectId, opts, d)),
    sceneRetention: (projectId, opts) =>
      runClickhouseQuery<SceneRetentionRow>(ch, buildSceneRetention(projectId, opts, d)),
    loadBounceFunnel: (projectId, opts = {}) =>
      runClickhouseQuery<LoadBounceBandRow>(ch, buildLoadBounceFunnel(projectId, opts, d)),
    variantLeaderboard: async (projectId, opts) =>
      foldVariantLeaderboard(
        await runClickhouseQuery<VariantLeaderboardCountsRow>(
          ch,
          buildVariantLeaderboard(projectId, opts, d),
        ),
      ),
    getSessionEvents: (projectId, sessionId) => chGetSessionEvents(ch, projectId, sessionId),
    streamSessionEvents: (projectId, sessionId) => chStreamSessionEvents(ch, projectId, sessionId),
    getSessionMeta: (projectId, sessionId) => chGetSessionMeta(ch, projectId, sessionId),
    putSceneProxy: (projectId, proxy, label) => chUpsertSceneProxy(ch, projectId, proxy, label),
    getSceneRepresentation: (projectId, sceneId) =>
      chGetSceneRepresentation(ch, projectId, sceneId),
    listSceneRepresentations: (projectId) => chListSceneRepresentations(ch, projectId),
    putSceneRegions: (projectId, sceneId, regions) =>
      chPutSceneRegions(ch, projectId, sceneId, regions),
    getSceneRegions: (projectId, sceneId) => chGetSceneRegions(ch, projectId, sceneId),
    listSceneRegions: (projectId) => chListSceneRegions(ch, projectId),
    createAnnotation: (projectId, input) => chCreateAnnotation(ch, projectId, input),
    listAnnotations: (projectId, opts) => chListAnnotations(ch, projectId, opts),
    deleteAnnotation: (projectId, id) => chDeleteAnnotation(ch, projectId, id),
    putGlossaryEntry: (projectId, input) => chPutGlossaryEntry(ch, projectId, input),
    listGlossary: (projectId, opts) => chListGlossary(ch, projectId, opts),
    deleteGlossaryEntry: (projectId, term) => chDeleteGlossaryEntry(ch, projectId, term),
    createSavedAnalysis: (projectId, input) => chCreateSavedAnalysis(ch, projectId, input),
    listSavedAnalyses: (projectId, opts) => chListSavedAnalyses(ch, projectId, opts),
    deleteSavedAnalysis: (projectId, id) => chDeleteSavedAnalysis(ch, projectId, id),
    createPanelSpec: (projectId, input) => chCreatePanelSpec(ch, projectId, input),
    listPanelSpecs: (projectId, opts) => chListPanelSpecs(ch, projectId, opts),
    updatePanelSpec: (projectId, id, input) => chUpdatePanelSpec(ch, projectId, id, input),
    deletePanelSpec: (projectId, id) => chDeletePanelSpec(ch, projectId, id),
    listSubscriptions: (projectId) => chListSubscriptions(ch, projectId),
    listEnabledSubscriptions: (limit) => chListEnabledSubscriptions(ch, limit),
    getSubscription: (projectId, id) => chGetSubscription(ch, projectId, id),
    createSubscription: (projectId, sub) => chCreateSubscription(ch, projectId, sub),
    setSubscriptionEnabled: (projectId, id, enabled) =>
      chSetSubscriptionEnabled(ch, projectId, id, enabled),
    deleteSubscription: (projectId, id) => chDeleteSubscription(ch, projectId, id),
    recordSubscriptionOutcome: (projectId, id, outcome) =>
      chRecordSubscriptionOutcome(ch, projectId, id, outcome),
    getWebhookSecret: (projectId, id) => chGetWebhookSecret(ch, projectId, id),
    recordSubscriptionEvent: (entry) => chRecordSubscriptionEvent(ch, entry),
    listSubscriptionEvents: (projectId, id, opts) =>
      chListSubscriptionEvents(ch, projectId, id, opts),
    async close() {
      await ch.close();
    },
  };
}
