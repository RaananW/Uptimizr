/**
 * `@uptimizr/db/summary` — the `format=table | summary` envelopes (ADR 0051 §2).
 *
 * The summariser lives in `@uptimizr/metrics/summary`, next to the registry it reads;
 * these are the same functions under the names this package has always exported. The
 * list is explicit, so what is added there doesn't become part of this package's API.
 *
 * @deprecated The subpath will go in the next major version. Import the summariser from
 * `@uptimizr/metrics/summary` and the schemas from the root of this package.
 */

export {
  RESULT_FORMATS,
  Z_95,
  clusterCells,
  isAdditiveUnit,
  isWorldSpatialMetric,
  labelClusters,
  labelPoint,
  leastSquaresSlope,
  sampleSizeOf,
  summarizeRows,
  tableResult,
  trendOf,
  wilsonInterval,
  worldAxisMap,
} from "@uptimizr/metrics/summary";
export type {
  AppliedFilters,
  ClusterOptions,
  ClusterRest,
  ClusterResult,
  ClusterSummary,
  DrillHints,
  DrillQuery,
  GridCell,
  LabelledClusters,
  LabelOptions,
  RankedRow,
  RankedSummary,
  RecordSummary,
  ResolvedRate,
  RestBucket,
  ResultFormat,
  ResultLimits,
  ResultRange,
  ResultRow,
  ResultSummary,
  SampleSize,
  SeriesDigest,
  SeriesSummary,
  ShareInterval,
  SpatialCluster,
  SpatialLabel,
  SpatialScene,
  SummaryBase,
  SummaryConfidence,
  SummaryContext,
  SummaryMeasure,
  TableMeta,
  TableResult,
  TrendDirection,
} from "@uptimizr/metrics/summary";
export {
  comparisonResultSchema,
  moversSummarySchema,
  queryEnvelopeSchema,
  queryPlanSchema,
  resultEnvelopeSchema,
  resultFormatSchema,
  resultSummarySchema,
  tableResultSchema,
} from "./schema.js";
