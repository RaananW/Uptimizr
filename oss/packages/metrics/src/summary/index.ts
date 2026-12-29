/**
 * `@uptimizr/metrics/summary` — turns a metric's rows into the `format=table | summary`
 * envelopes (ADR 0051 §2, design sketch §B.1).
 *
 * Pure, registry-driven and browser-safe: no store, no I/O, no `node:` import. The Zod
 * schemas of the envelopes are in the package root, next to the row schemas they wrap.
 * A subpath of its own, so that a consumer of the registry doesn't load it.
 */

export { summarizeRows, tableResult } from "./summarize.js";
export type { ResultRow } from "./summarize.js";
export { clusterCells } from "./cluster.js";
export type { ClusterOptions, ClusterResult, GridCell } from "./cluster.js";
export { isWorldSpatialMetric, labelClusters, labelPoint, worldAxisMap } from "./labels.js";
export type { LabelOptions, LabelledClusters } from "./labels.js";
export { wilsonInterval, leastSquaresSlope, trendOf, Z_95 } from "./stats.js";
export { isAdditiveUnit } from "./format.js";
export { RESULT_FORMATS } from "./types.js";
export type {
  AppliedFilters,
  ClusterRest,
  ClusterSummary,
  DrillHints,
  DrillQuery,
  RankedRow,
  RankedSummary,
  RecordSummary,
  ResolvedRate,
  RestBucket,
  ResultFormat,
  ResultLimits,
  ResultRange,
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
} from "./types.js";

// The registry lookups and number rendering a comparison shares with a summary, so that
// both read a metric and print a number the same way (`compareRows` in `@uptimizr/db`).
export {
  axisColumn,
  columnsOf,
  groupLabel,
  labelColumn,
  measureColumn,
  numberAt,
  sampleSizeOf,
} from "./columns.js";
export type { Column } from "./columns.js";
export { formatNumber, formatShare } from "./format.js";
export { regroupedBy, titleOf } from "./names.js";
