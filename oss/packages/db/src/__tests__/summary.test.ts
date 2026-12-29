/**
 * `@uptimizr/db/summary` is a published subpath, and the summariser behind it lives in
 * `@uptimizr/metrics/summary` (#337). It has to stay the same code under the same names,
 * not a copy. What it computes is tested over there.
 */

import { expect, it } from "vitest";
import * as summariser from "@uptimizr/metrics/summary";
import * as root from "../index.js";
import * as subpath from "../query/summary/index.js";

/** Every value the subpath has exported since before the move. */
const SUMMARISER = [
  "RESULT_FORMATS",
  "Z_95",
  "clusterCells",
  "isAdditiveUnit",
  "isWorldSpatialMetric",
  "labelClusters",
  "labelPoint",
  "leastSquaresSlope",
  "sampleSizeOf",
  "summarizeRows",
  "tableResult",
  "trendOf",
  "wilsonInterval",
  "worldAxisMap",
] as const;
const SCHEMAS = [
  "comparisonResultSchema",
  "moversSummarySchema",
  "queryEnvelopeSchema",
  "queryPlanSchema",
  "resultEnvelopeSchema",
  "resultFormatSchema",
  "resultSummarySchema",
  "tableResultSchema",
] as const;

it("keeps every name, and adds none by accident", () => {
  expect(Object.keys(subpath).sort()).toEqual([...SUMMARISER, ...SCHEMAS].sort());
});

it("re-exports the summariser itself, on the subpath and at the root", () => {
  for (const name of SUMMARISER) {
    expect(subpath[name], name).toBe(summariser[name]);
    expect(root[name], name).toBe(summariser[name]);
  }
});
