/**
 * The registry declares the default `limit` of a metric; the builders apply it.
 *
 * `truncated` is judged from the declaration, so a builder with a number of its own
 * would make it lie again. These tests render every builder and compare.
 */

import { GENERIC_DEFAULT_LIMIT, allMetrics, rowCap, type MetricId } from "@uptimizr/metrics";
import { describe, expect, it } from "vitest";
import { duckdbDialect } from "../query/duckdbDialect.js";
import { compileMetric } from "../query/dsl/index.js";

/** What each result holds when the caller names no `limit`. A change here changes answers. */
const DEFAULTS: Readonly<Partial<Record<MetricId, number>>> = {
  list_sessions: 100,
  list_scenes: 200,
  events_daily: 200,
  world_heatmap: 1000,
  gaze_heatmap: 1000,
  position_heatmap: 2000,
  session_trajectory: 5000,
  aggregate_paths: 20000,
  scene_coverage: 5000,
  camera_distance: 1000,
  click_rays: 500,
  flow_links: 150,
  top_meshes: 25,
  mesh_sources: 200,
  mesh_trend: 2000,
  mesh_dwell: 25,
  mesh_blind_spots: 25,
  mesh_interaction_kinds: 100,
  mesh_reachability: 500,
  rage_clicks: 100,
  hover_dwell: 25,
  interaction_sources: 100,
  top_input_actions: 100,
  custom_event_vocabulary: 100,
  camera_gestures: 25,
  navigation_stats: 500,
  backtrack_ratio: 100,
  perf_heatmap: 2000,
  perf_daily: 30,
  compile_stalls: 25,
  error_heatmap: 1000,
  capability_changes: 50,
  xr_rotation: 500,
  xr_sources: 50,
  xr_abandonment: 500,
  xr_locomotion: 500,
  xr_tracking_quality: 500,
  boundary_heatmap: 1000,
  xr_boundary_contacts: 500,
  scene_retention: 100,
  variant_leaderboard: 50,
};

const BUILT = allMetrics().filter((metric) => metric.builder != null);

/** The `limit` a builder binds, or `undefined` when its SQL has none. */
function boundLimit(id: MetricId, options: Record<string, unknown> = {}): unknown {
  const steps = [{ type: "session_start" }, { type: "pointer_click" }];
  const spec = compileMetric(
    id,
    "p",
    { since: 0, until: 1, session: "s", mesh: "m", steps, ...options },
    duckdbDialect,
  );
  // Every `LIMIT` is a bound parameter, so there is no fixed cut to overlook.
  expect(spec.query, id).not.toMatch(/LIMIT\s+\d/i);
  return spec.query_params.limit;
}

describe("default limits", () => {
  it("are the ones the results have always had", () => {
    const declared = BUILT.filter((metric) => metric.limits.defaultLimit != null);
    expect(
      Object.fromEntries(declared.map((metric) => [metric.id, metric.limits.defaultLimit])),
    ).toEqual(DEFAULTS);
  });

  it.each(BUILT.map((metric) => [metric.id, metric] as const))(
    "%s applies exactly what the registry declares",
    (id, metric) => {
      expect(boundLimit(id)).toBe(rowCap(metric));
      expect(boundLimit(id, { limit: 7 })).toBe(rowCap(metric, { limit: 7 }));
    },
  );

  it("covers the generic group-by too", () => {
    const metric = BUILT.find(({ id }) => id === "event_counts")!;
    const generic = { tier: "generic", dimensions: ["scene"] } as const;
    expect(boundLimit("event_counts", generic)).toBe(GENERIC_DEFAULT_LIMIT);
    expect(rowCap(metric, { tier: "generic" })).toBe(GENERIC_DEFAULT_LIMIT);
    expect(rowCap(metric)).toBeUndefined();
  });
});
