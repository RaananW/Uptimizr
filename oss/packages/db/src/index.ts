/**
 * `@uptimizr/db` — the OSS storage contracts and the single-file DuckDB store
 * (ADR 0020).
 *
 * Ships the dialect-agnostic query layer, engine-neutral event-row mapping and
 * metadata types, and a fully-functional DuckDB store (events + metadata in one
 * file). It carries no ClickHouse/Postgres dependency — an optional,
 * separately-licensed scale store composes these contracts.
 *
 * Server/Node only — no DOM imports. Aggregations are query-time in v1.
 */

export { readDbSettings } from "./env.js";
export type {
  DbSettings,
  DuckdbSettings,
  ClickhouseSettings,
  PostgresSettings,
  MssqlSettings,
} from "./env.js";

// --- Engine-neutral event-row mapping (ADR 0020) ---
export { toEventRow, formatUtcTimestamp, reserveEventOrder } from "./events.js";
export type { EventRow, SessionMeta } from "./events.js";

// --- Scene-actor transform mapping (node_transform → node_samples, ADR 0027) ---
export { toNodeSampleRow, nodeSampleRowToEvent } from "./events.js";
export type { NodeSampleRow } from "./events.js";

// Paged session reads, shared by every store (ADR 0063)
export {
  collectEvents,
  rangeConditions,
  readSessionPages,
  SESSION_PAGE_ROWS,
} from "./sessionPages.js";
export type { SessionPageSource, SessionRange } from "./sessionPages.js";

// --- Engine-neutral metadata helpers and types (ADR 0020) ---
export { hashApiKey, apiKeyPrefix, generateApiKey } from "./metadata.js";
// Agent-scoped key capabilities, per-key rate limits and the audit log
// (#309, ADR 0051 §7).
export {
  API_KEY_CAPABILITIES,
  AUDIT_PARAMS_MAX_LENGTH,
  AUDIT_TOOL_MAX_LENGTH,
  DEFAULT_API_KEY_CAPABILITIES,
  clampAuditTool,
  hasCapability,
  isApiKeyCapability,
  parseApiKeyCapabilities,
  parseCapabilityList,
  serializeApiKeyCapabilities,
  serializeAuditParams,
  toApiKeyColumns,
  toApiKeyRateLimit,
} from "./metadata.js";
// Project metadata: annotations, glossary, saved analyses (#310, ADR 0051 §5)
// and the declarative panel specs pinned on the same path (#315, §7).
export {
  METADATA_LIMITS,
  MetadataLimitError,
  clampMetadataLimit,
  parsePanelSpec,
  parseSavedAnalysisQuery,
} from "./metadata.js";
export type {
  AnnotationRecord,
  AnnotationTargetKind,
  CreateAnnotationInput,
  CreatePanelSpecInput,
  CreateSavedAnalysisInput,
  GlossaryEntryRecord,
  ListAnnotationsOptions,
  MetadataAuthor,
  MetadataAuthorKind,
  MetadataListOptions,
  MetadataTable,
  PanelSpecRecord,
  PutGlossaryEntryInput,
  SavedAnalysisRecord,
  UpdatePanelSpecInput,
} from "./metadata.js";
export type {
  Project,
  AgentAuditEntry,
  AgentAuditInput,
  ApiKeyRecord,
  ApiKeyCapability,
  ApiKeyRateLimit,
  AuditQueryOptions,
  AuditSurface,
  CreateApiKeyOptions,
  ResolvedApiKey,
  SceneRepresentation,
  SceneRepresentationKind,
  SceneRepresentationSummary,
  SceneRegionRecord,
  SceneRegionSummary,
} from "./metadata.js";

// --- Dialect-agnostic query layer (ADR 0020) ---
// The aggregation builders and dialects are shared across engines (and used by
// the cross-engine parity harness). Each builder renders a `QuerySpec` for the
// dialect it is given.
export type { Dialect, ParamType, AsofJoinSpec } from "./query/dialect.js";
export { sentOrder } from "./query/dialect.js";
export { duckdbDialect, toDuckdbTimestamp } from "./query/duckdbDialect.js";
export { clickhouseDialect, toClickhouseTimestamp } from "./query/clickhouseDialect.js";
export {
  postgresDialect,
  toPostgresTimestamp,
  POSTGRES_NEAREST_ROW_JOIN,
} from "./query/postgresDialect.js";
export {
  mssqlDialect,
  toMssqlTimestamp,
  toTsql,
  mssqlVectorElement,
  MSSQL_NEAREST_ROW_JOIN,
  MSSQL_BIN_COLLATION,
  MSSQL_QUANTILE_FUNCTION,
} from "./query/mssqlDialect.js";
// Relational building blocks shared by the row-store dialects (Postgres and SQL
// Server — #84, #85): ASOF emulation and named→positional param rewriting.
export {
  renderNativeAsofJoin,
  renderNearestRowJoin,
  toPositionalParams,
} from "./query/relational.js";
export type { NearestRowJoinTokens, PositionalQuery } from "./query/relational.js";
export {
  buildListSessions,
  buildPointerHeatmap,
  buildMeshUvHeatmap,
  buildWorldHeatmap,
  buildWorldHeatmapStats,
  buildGazeHeatmap,
  buildGazeHeatmapStats,
  buildCameraDirectionHeatmap,
  buildViewCoverageHistogram,
  buildCameraPositionHeatmap,
  defaultCellSizeForBounds,
  buildSessionTrajectory,
  buildAggregateTrajectories,
  buildClickGazeRay,
  buildFlowHeatmap,
  buildTopMeshes,
  buildTopMeshesBySource,
  buildTopMeshesTrend,
  buildMeshDwell,
  buildMeshBlindSpots,
  buildMeshInteractionKinds,
  buildReachability,
  buildTopInputActions,
  buildCustomEventVocabulary,
  CUSTOM_EVENT_VOCABULARY_LIMIT,
  CUSTOM_EVENT_VOCABULARY_MAX_LIMIT,
  CUSTOM_EVENT_VOCABULARY_SAMPLE_ROWS,
  CUSTOM_EVENT_VOCABULARY_MAX_SAMPLE_ROWS,
  buildDeadClicks,
  buildRageClicks,
  buildHoverDwell,
  buildCompileStalls,
  buildResourceSummary,
  buildCapabilityChanges,
  buildCameraGestures,
  buildPerfSummary,
  buildRenderScaleTruth,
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
  buildPerfDaily,
  buildEventsDaily,
  buildDistinctScenes,
  buildTimeseries,
  buildEventTypeCounts,
  buildSceneCoverage,
  buildPerfHeatmap,
  buildCameraDistance,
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
  buildSceneRetention,
  buildLoadBounceFunnel,
  buildVariantLeaderboard,
} from "./query/aggregations.js";
// --- Custom-event vocabulary fold (ADR 0051 §5, design sketch §E.1) ---
// The pure half of the vocabulary aggregation: prop-key discovery over the
// sampled payloads, kept out of SQL because key enumeration over an open JSON
// object has no portable spelling across the four supported engines.
export {
  foldCustomEventVocabulary,
  CUSTOM_EVENT_VOCABULARY_MAX_PROPS,
} from "./query/customEventVocabulary.js";
export type { FoldCustomEventVocabularyOptions } from "./query/customEventVocabulary.js";
// --- Variant leaderboard fold (#365) ---
// The pure half of the leaderboard: each variant's conversion rate tested
// against the rest, from the counts the query returns.
export { foldVariantLeaderboard, VARIANT_TEST_MIN_EXPECTED } from "./query/variantLeaderboard.js";
// Both folds by metric id, for a store's generic `runMetric`.
export { foldMetricRows } from "./query/metricRows.js";
// --- Numeric coercion at the store edge (ADR 0051 §2) ---
// Applied by every store's query runner so the collector always emits numbers.
// Lives on the root barrel rather than the browser-safe `/query` subpath because
// it reads the metric registry, which ships as its own dependency-free package
// (`@uptimizr/metrics`) so a browser bundle opts into that data explicitly.
export { coerceRows, numericColumns, numericColumnsOfMetric } from "./query/coerce.js";
export type { CoerceRowsOptions } from "./query/coerce.js";

// --- Query DSL (ADR 0051 §3, design sketch §C.2) ---
// A validated `queryV1` document → the metric's own aggregation builder
// (delegated) or the shared group-by builder (generic) → an ordinary
// `QuerySpec`; plus the pure layers that compare two runs, judge whether the
// difference is real, render the plan, and re-order a delegated result. Also
// published on the browser-safe `@uptimizr/db/query` subpath, alongside the
// builders it delegates to.
export {
  DEFAULT_ALPHA,
  ORDER_AFTER_CAP_CAVEAT,
  applyOrder,
  compileGenericGroupBy,
  builderFor,
  cameraTypeForMode,
  channelRows,
  compareRows,
  comparisonKeys,
  compileMetric,
  compileQuery,
  explainQuery,
  explainSpec,
  genericResultColumns,
  // `normalCdf` is deliberately NOT re-exported from here: `query/dsl` and
  // `insights` each implement one (#304 and #307), and an explicit re-export
  // would shadow the `export * from "./insights/index.js"` below. The root
  // exports the insights implementation, whose accuracy is pinned against
  // published reference values; the DSL's stays internal to `query/dsl`, where
  // `querySignificance.test.ts` imports it directly. Folding the two into one
  // module is tracked as a follow-up.
  planWarnings,
  reordersCappedResult,
  sampleOf,
  silentChannels,
  studentTTwoSided,
  summarizeComparison,
  toBuilderOptions,
  twoProportionZ,
  welchT,
  wilsonScoreInterval,
} from "./query/dsl/index.js";
export type {
  AggregationBuilder,
  ComparisonBasis,
  ComparisonContext,
  ComparisonMeta,
  ComparisonResult,
  ComparisonRow,
  ComparisonSide,
  ExplainParam,
  ExplainParamType,
  GenericDeviceFilter,
  GenericEventPredicate,
  GenericQueryOptions,
  MeanSignificance,
  MetricQueryOptions,
  MoversSummary,
  PlanContext,
  Proportion,
  ProportionSignificance,
  QueryPlan,
  QueryResolution,
  ResultOrder,
  Sample,
  ScoreInterval,
  Significance,
} from "./query/dsl/index.js";

// --- Agent-shaped result envelopes (ADR 0051 §2, design sketch §B.1) ---
// `format=table | summary`: pure, registry-driven summarisation of a metric's
// rows, from `@uptimizr/metrics/summary`. Re-exported here for the collector's
// convenience.
export * from "./query/summary/index.js";

// --- Insight primitives (ADR 0051 §4, design sketch §D) ---
// `baseline` and `movers`: one generic, dialect-agnostic bucket query
// (`buildMetricBuckets`) plus pure-TypeScript statistics over the series it
// returns. Re-exported on the root barrel rather than a subpath because the
// bucket builder is authored against the same `Dialect` contract as every other
// aggregation, and the statistics are what the collector imports beside them.
export * from "./insights/index.js";

export type {
  QuerySpec,
  RangeOptions,
  SceneOptions,
  SourceOptions,
  SessionOptions,
  MeshOptions,
  RegionOptions,
  ErrorHeatmapOptions,
  WorldAabb,
  CameraModeOptions,
  TimeseriesOptions,
  SessionSummaryRow,
  HeatmapBinRow,
  WorldHeatmapBinRow,
  SpatialStatsRow,
  PositionBinRow,
  TrajectoryPointRow,
  AggregateTrajectoryPointRow,
  DirectionBinRow,
  ViewCoverageHistogramRow,
  ClickGazeRayRow,
  FlowLinkRow,
  MeshCountRow,
  MeshDwellRow,
  MeshBlindSpotRow,
  MeshInteractionKindRow,
  ReachabilityBinRow,
  MeshSourceCountRow,
  MeshTrendPointRow,
  InputActionCountRow,
  CustomEventVocabularyOptions,
  CustomEventVocabularyRow,
  CustomEventVocabularySampleRow,
  CustomPropType,
  DeadClickRow,
  RageClickRow,
  HoverDwellRow,
  CompileStallRow,
  ArPlacementTimeToPlaceRow,
  ArPlacementAttemptsRow,
  ArPlacementSurfaceRow,
  ResourceSummaryRow,
  CapabilityChangeRow,
  CameraGestureRow,
  PerfSummaryRow,
  RenderScaleTruthRow,
  PerfDistributionRow,
  FpsHistogramRow,
  FrameTimePercentileRow,
  JankRateRow,
  PerfChurnOptions,
  PerfChurnRow,
  PerfByDeviceRow,
  PerfBySceneRow,
  ResourcePercentileRow,
  StabilityCountRow,
  GraphicsDiagnosticCountRow,
  RenderingTechnologyRow,
  PerfDailyRow,
  EventsDailyRow,
  SceneRow,
  TimeseriesBucketRow,
  EventTypeCountRow,
  CoverageVoxelRow,
  PerfHeatmapVoxelRow,
  CameraDistanceBucketRow,
  NavigationStatsRow,
  BacktrackRatioRow,
  XrRotationRateRow,
  XrSourceUsageRow,
  XrAbandonmentRow,
  XrLocomotionRow,
  BoundaryContactsRow,
  TrackingQualityRow,
  InteractionSourceRow,
  FunnelStepInput,
  FunnelOptions,
  FunnelStepResultRow,
  SceneRetentionOptions,
  SceneRetentionRow,
  LoadBounceFunnelOptions,
  LoadBounceBandRow,
  VariantLeaderboardOptions,
  VariantLeaderboardCountsRow,
  VariantLeaderboardRow,
} from "./query/types.js";

// --- Conditional subscriptions (#311, ADR 0051 §6 / sketch §F.1-F.3) ---
// Engine-neutral record shape, row mapping and the store contract the four
// engine packages implement. The webhook secret is write-only: only
// `getWebhookSecret` returns it, and every record carries `MASKED_SECRET`.
export {
  DEFAULT_COOLDOWN,
  MASKED_SECRET,
  MAX_ENABLED_SUBSCRIPTIONS,
  MAX_SUBSCRIPTIONS_PER_PROJECT,
  MAX_SUBSCRIPTION_EVENTS,
  SUBSCRIPTION_ERROR_MAX_LENGTH,
  SubscriptionLimitError,
  clampEventLimit,
  clampSubscriptionError,
  rowToSubscription,
  rowToSubscriptionEvent,
  toSubscriptionColumns,
} from "./subscriptions.js";
export type {
  SubscriptionDeliveryOutcome,
  SubscriptionEventInput,
  SubscriptionEventQueryOptions,
  SubscriptionEventRecord,
  SubscriptionEventRowLike,
  SubscriptionRecord,
  SubscriptionRowLike,
  SubscriptionStore,
} from "./subscriptions.js";

// --- DuckDB (OSS single-file store, ADR 0020) ---
export { createDuckdbClient, convertValue } from "./duckdb/client.js";
export type { DuckdbClient, DuckdbRow } from "./duckdb/client.js";
export { DUCKDB_MIGRATIONS, migrateDuckdb } from "./duckdb/migrations.js";
export { runDuckdbQuery } from "./duckdb/queries.js";
export {
  insertEvents as duckdbInsertEvents,
  pruneEvents as duckdbPruneEvents,
  getSessionEvents as duckdbGetSessionEvents,
  streamSessionEvents as duckdbStreamSessionEvents,
  getSessionMeta as duckdbGetSessionMeta,
} from "./duckdb/events.js";
export {
  createProject as duckdbCreateProject,
  getProject as duckdbGetProject,
  createApiKey as duckdbCreateApiKey,
  resolveApiKey as duckdbResolveApiKey,
  listApiKeys as duckdbListApiKeys,
  revokeApiKey as duckdbRevokeApiKey,
} from "./duckdb/projects.js";
export {
  recordAudit as duckdbRecordAudit,
  listAudit as duckdbListAudit,
  pruneAudit as duckdbPruneAudit,
} from "./duckdb/audit.js";
export {
  upsertSceneProxy as duckdbUpsertSceneProxy,
  getSceneRepresentation as duckdbGetSceneRepresentation,
  listSceneRepresentations as duckdbListSceneRepresentations,
} from "./duckdb/sceneRegistry.js";
export {
  putSceneRegions as duckdbPutSceneRegions,
  getSceneRegions as duckdbGetSceneRegions,
  listSceneRegions as duckdbListSceneRegions,
} from "./duckdb/sceneRegions.js";
export {
  createAnnotation as duckdbCreateAnnotation,
  listAnnotations as duckdbListAnnotations,
  deleteAnnotation as duckdbDeleteAnnotation,
  putGlossaryEntry as duckdbPutGlossaryEntry,
  listGlossary as duckdbListGlossary,
  deleteGlossaryEntry as duckdbDeleteGlossaryEntry,
  createSavedAnalysis as duckdbCreateSavedAnalysis,
  listSavedAnalyses as duckdbListSavedAnalyses,
  deleteSavedAnalysis as duckdbDeleteSavedAnalysis,
} from "./duckdb/projectMetadata.js";
export {
  createPanelSpec as duckdbCreatePanelSpec,
  listPanelSpecs as duckdbListPanelSpecs,
  updatePanelSpec as duckdbUpdatePanelSpec,
  deletePanelSpec as duckdbDeletePanelSpec,
} from "./duckdb/panelSpecs.js";
export {
  listSubscriptions as duckdbListSubscriptions,
  listEnabledSubscriptions as duckdbListEnabledSubscriptions,
  getSubscription as duckdbGetSubscription,
  createSubscription as duckdbCreateSubscription,
  setSubscriptionEnabled as duckdbSetSubscriptionEnabled,
  deleteSubscription as duckdbDeleteSubscription,
  recordSubscriptionOutcome as duckdbRecordSubscriptionOutcome,
  getWebhookSecret as duckdbGetWebhookSecret,
  recordSubscriptionEvent as duckdbRecordSubscriptionEvent,
  listSubscriptionEvents as duckdbListSubscriptionEvents,
} from "./duckdb/subscriptions.js";

// --- Cross-engine parity harness (ADR 0020) ---
// Shared fixtures, golden expectations, and a tolerance-aware comparator. OSS
// runs DuckDB-vs-golden; the scale tier reuses these to run DuckDB-vs-ClickHouse.
export {
  PARITY_PROJECT_ID,
  PARITY_CHANNELS_PROJECT_ID,
  PARITY_VARIANT_PROJECT_ID,
  PARITY_WALK_PROJECT_ID,
  PARITY_T0,
  PARITY_RANGE,
  PARITY_DAY_RANGE,
  PARITY_DAY,
  PARITY_EVENTS,
} from "./parity/fixtures.js";
export {
  ENGINE_FORMATTED_COLUMNS,
  PARITY_ABS_TOLERANCE,
  PARITY_REL_TOLERANCE,
  diffParity,
  numericColumnsForSpec,
} from "./parity/compare.js";
export type { ParityRow, ParityCompareOptions } from "./parity/compare.js";
export { GENERIC_PARITY_CASE_NAMES, PARITY_CASES } from "./parity/cases.js";
export type { ParityCase } from "./parity/cases.js";
export { diffRowSchema } from "./parity/rowSchema.js";
export { diffSessionOrder } from "./parity/sessionOrder.js";
export type { SessionOrderStore } from "./parity/sessionOrder.js";

// --- Session narrative (ADR 0051 §7, design sketch §G.2) ---
// The pure compaction of one session's raw event stream into an ordered,
// bounded account of what it did, plus its plain-text rendering. Served by the
// collector on `GET /api/v1/sessions/:id/narrative`, which is gated by
// `ENABLE_RAW_SESSION_RETENTION` **and** the `query:raw` capability (ADR 0003).
export { buildSessionNarrative, renderSessionNarrativeText } from "./narrative/index.js";
export type { SessionNarrative, SessionNarrativeOptions } from "./narrative/index.js";
