"use client";

// The portable OSS panel catalog (ADR 0036 / ADR 0039 / ADR 0047).
//
// This module is the SINGLE SOURCE OF TRUTH for the built-in analytics panels.
// The standalone dashboard and any embedding host both build their panel set
// from `ossPanelCatalog` — a host adds nothing but chrome + layout.
//
// Babylon stays optional: the 3D panels' view modules are code-split via
// `React.lazy`, so this module's static import graph never pulls in
// `@babylonjs/*`. Their title/subtitle/help copy lives in the Babylon-free
// `./views3d/labels` module so the catalog can describe a 3D panel without
// loading its (heavy) view.

import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";

import { definePanel } from "../panels/contract";
import { panelScope } from "../panels/scope";
import type {
  PanelContext,
  PanelDataContext,
  PanelDefinition,
  PanelSettings,
} from "../panels/contract";
import { DEFAULT_FILTERS, pickInterval, resolveRange } from "../filters";
import { parseTimestamp } from "../format";
import { PerfSummaryStats, SessionsTableView } from "../panels/views";
import type { LiveEvent } from "../live";
import type {
  AggregateTrajectoryPoint,
  BacktrackRatioStat,
  CameraDistanceBucket,
  CameraGestureStat,
  ClickRay,
  CoverageVoxel,
  DirectionBin,
  EventTypeCount,
  FlowLink,
  FpsHistogramBin,
  FrameTimePercentiles,
  GraphicsDiagnosticCount,
  HeatmapBin,
  InputActionCount,
  InteractionSource,
  JankRate,
  LoadBounceBand,
  MeshCount,
  MeshBlindSpot,
  MeshInteractionKind,
  MeshSourceCount,
  MeshTrendPoint,
  NavigationStat,
  PerfByDevice,
  PerfByScene,
  PerfChurn,
  PerfDistribution,
  PerfHeatmapVoxel,
  PerfSummary,
  PositionBin,
  QueryParams,
  ReachabilityBin,
  RenderScaleTruth as RenderScaleTruthData,
  RenderingTechnologyCount,
  ResourcePercentiles,
  SceneHealthScore,
  SceneProxyMesh,
  SceneRegionInfo,
  SceneRetentionLink,
  SessionSummary,
  StabilityCounts,
  AnnotationRow,
  TimeseriesBucket,
  TrajectoryPoint,
  VariantLeaderboardRow,
  ViewCoverageBin,
  WorldHeatmapBin,
  XrLocomotionStat,
  BoundaryContactStat,
  TrackingQualityStat,
} from "../api";
import { loadMeshTrend, type MeshTrendWindow } from "./lib/meshTrend";
import { mergeSceneProxies } from "./lib/sceneProxies";
import { voxelHoverLabels } from "./lib/spatialLabels";

// --- 2D / HTML / canvas views (Babylon-free — imported eagerly). ------------
import {
  VolumeTimeseriesView,
  EVENT_VOLUME_TITLE,
  EVENT_VOLUME_SUBTITLE,
} from "./views/VolumeTimeseries";
import { SceneHealthView, SCENE_HEALTH_TITLE, SCENE_HEALTH_SUBTITLE } from "./views/SceneHealth";
// --- significance / scene health (#307) ---
import {
  SceneHealthScoreView,
  SCENE_HEALTH_SCORE_HELP,
  SCENE_HEALTH_SCORE_SUBTITLE,
  SCENE_HEALTH_SCORE_TITLE,
} from "./views/SceneHealthScore";
import {
  GraphicsDiagnosticsView,
  ENGINE_DIAGNOSTICS_TITLE,
  ENGINE_DIAGNOSTICS_SUBTITLE,
} from "./views/GraphicsDiagnostics";
import {
  RenderingTechnologyView,
  RENDERING_TECH_TITLE,
  RENDERING_TECH_SUBTITLE,
} from "./views/RenderingTechnology";
import {
  SubscriptionsView,
  SUBSCRIPTION_FIRING_LOGS,
  SUBSCRIPTIONS_TITLE,
  SUBSCRIPTIONS_SUBTITLE,
  type SubscriptionsPanelData,
} from "./views/Subscriptions";
import {
  SceneTraversalView,
  SCENE_TRAVERSAL_TITLE,
  SCENE_TRAVERSAL_SUBTITLE,
} from "./views/SceneTraversal";
import {
  InputSourcesView,
  INPUT_SOURCES_TITLE,
  INPUT_SOURCES_SUBTITLE,
} from "./views/InputSources";
import {
  FrameTimeView,
  JankView,
  PerfByDeviceView,
  PerfBySceneView,
  StabilityView,
  ResourceFootprintView,
  FRAME_TIME_TITLE,
  FRAME_TIME_SUBTITLE,
  JANK_TITLE,
  JANK_SUBTITLE,
  PERF_BY_DEVICE_TITLE,
  PERF_BY_DEVICE_SUBTITLE,
  PERF_BY_SCENE_TITLE,
  PERF_BY_SCENE_SUBTITLE,
  STABILITY_TITLE,
  STABILITY_SUBTITLE,
  RESOURCE_FOOTPRINT_TITLE,
  RESOURCE_FOOTPRINT_SUBTITLE,
} from "./views/PerformanceDetail";
import {
  ViewDirectionHeatmapView,
  VIEW_DIRECTION_TITLE,
  VIEW_DIRECTION_SUBTITLE,
  VIEW_DIRECTION_HELP,
} from "./views/ViewDirectionHeatmap";
import {
  WalkedPathView,
  WALKED_PATH_TITLE,
  WALKED_PATH_SUBTITLE,
  WALKED_PATH_HELP,
} from "./views/WalkedPath";
import {
  FloorPlanHeatmapView,
  FLOOR_PLAN_TITLE,
  FLOOR_PLAN_SUBTITLE,
  FLOOR_PLAN_HELP,
} from "./views/FloorPlanHeatmap";
import {
  DesireLinesView,
  DESIRE_LINES_TITLE,
  DESIRE_LINES_SUBTITLE,
  DESIRE_LINES_HELP,
} from "./views/DesireLines";
import {
  MeshInteractionKindsView,
  MESH_KINDS_TITLE,
  MESH_KINDS_SUBTITLE,
  MESH_KINDS_HELP,
} from "./views/MeshInteractionKinds";
import {
  ReachabilityView,
  REACHABILITY_TITLE,
  REACHABILITY_SUBTITLE,
  REACHABILITY_HELP,
  DEFAULT_REACH_THRESHOLD,
} from "./views/Reachability";
import {
  MeshLeaderboardView,
  MESH_LEADERBOARD_TITLE,
  MESH_LEADERBOARD_SUBTITLE,
  MESH_LEADERBOARD_SESSION_SUBTITLE,
  MESH_LEADERBOARD_HELP,
} from "./views/MeshLeaderboard";
import {
  BlindSpotReportView,
  BLIND_SPOTS_TITLE,
  BLIND_SPOTS_SUBTITLE,
  BLIND_SPOTS_HELP,
} from "./views/BlindSpotReport";
import {
  VariantLeaderboardView,
  VARIANT_LEADERBOARD_TITLE,
  VARIANT_LEADERBOARD_SUBTITLE,
  VARIANT_LEADERBOARD_HELP,
} from "./views/VariantLeaderboard";
import {
  InputModalitySplitView,
  INPUT_MODALITY_TITLE,
  INPUT_MODALITY_SUBTITLE,
  INPUT_MODALITY_HELP,
} from "./views/InputModalitySplit";
import {
  DeadZoneReportView,
  DEAD_ZONE_TITLE,
  DEAD_ZONE_SUBTITLE,
  DEAD_ZONE_HELP,
} from "./views/DeadZoneReport";
import {
  PerfDistributionView,
  PERF_DISTRIBUTION_TITLE,
  PERF_DISTRIBUTION_SUBTITLE,
  PERF_DISTRIBUTION_HELP,
} from "./views/PerfDistribution";
import {
  PerfChurnView,
  PERF_CHURN_TITLE,
  PERF_CHURN_SUBTITLE,
  PERF_CHURN_HELP,
} from "./views/PerfChurn";
import {
  PlacementFunnelView,
  PLACEMENT_FUNNEL_TITLE,
  PLACEMENT_FUNNEL_SUBTITLE,
  PLACEMENT_FUNNEL_HELP,
  type PlacementFunnelData,
} from "./views/PlacementFunnel";
import {
  RenderScaleTruthView,
  RENDER_SCALE_TITLE,
  RENDER_SCALE_SUBTITLE,
  RENDER_SCALE_HELP,
} from "./views/RenderScaleTruth";
import {
  NavigationMixView,
  NAVIGATION_MIX_TITLE,
  NAVIGATION_MIX_SUBTITLE,
} from "./views/NavigationMix";
import {
  XrLocomotionComfortView,
  XR_LOCOMOTION_TITLE,
  XR_LOCOMOTION_SUBTITLE,
} from "./views/XrLocomotionComfort";
import {
  BoundaryContactsView,
  BOUNDARY_CONTACTS_TITLE,
  BOUNDARY_CONTACTS_SUBTITLE,
} from "./views/BoundaryContacts";
import {
  TrackingQualityView,
  TRACKING_QUALITY_TITLE,
  TRACKING_QUALITY_SUBTITLE,
} from "./views/TrackingQuality";
import {
  BacktrackRatioView,
  BACKTRACK_TITLE,
  BACKTRACK_SUBTITLE,
  BACKTRACK_HELP,
} from "./views/BacktrackRatio";
import {
  PointerHeatmapView,
  POINTER_HEATMAP_TITLE,
  POINTER_HEATMAP_SUBTITLE,
} from "./views/PointerHeatmap";
import {
  MeshUvHeatmapView,
  MESH_UV_HEATMAP_TITLE,
  MESH_UV_HEATMAP_SUBTITLE,
  MESH_UV_HEATMAP_HELP,
} from "./views/MeshUvHeatmap";
import { TopMeshesView, TOP_MESHES_TITLE, TOP_MESHES_SUBTITLE } from "./views/TopMeshes";
import {
  SceneRetentionFunnelView,
  SCENE_RETENTION_TITLE,
  SCENE_RETENTION_SUBTITLE,
  SCENE_RETENTION_HELP,
} from "./views/SceneRetentionFunnel";
import {
  ViewCoverageView,
  VIEW_COVERAGE_TITLE,
  VIEW_COVERAGE_SUBTITLE,
  VIEW_COVERAGE_HELP,
} from "./views/ViewCoverage";
import {
  LoadBounceFunnelView,
  LOAD_BOUNCE_TITLE,
  LOAD_BOUNCE_SUBTITLE,
  LOAD_BOUNCE_HELP,
  LOAD_BANDS,
} from "./views/LoadBounceFunnel";
import {
  LivePresenceView,
  LIVE_PRESENCE_TITLE,
  LIVE_PRESENCE_SUBTITLE,
  LIVE_PRESENCE_HELP,
} from "./views/LivePresence";

// --- 3D (Babylon-backed) view labels (Babylon-free copy) + lazy views. ------
import {
  CAMERA_DOME_TITLE,
  CAMERA_DOME_SUBTITLE,
  WORLD_HEATMAP_TITLE,
  WORLD_HEATMAP_SUBTITLE,
  PERF_HEATMAP_TITLE,
  PERF_HEATMAP_SUBTITLE,
  ERROR_HEATMAP_TITLE,
  ERROR_HEATMAP_SUBTITLE,
  BOUNDARY_HEATMAP_TITLE,
  BOUNDARY_HEATMAP_SUBTITLE,
  GAZE_CLICK_TITLE,
  GAZE_CLICK_SUBTITLE,
  FLOW_SANKEY_TITLE,
  FLOW_SANKEY_SUBTITLE,
  FLOW_SANKEY_HELP,
  SESSION_REPLAY_TITLE,
  sessionReplaySubtitle,
  GAZE_HEATMAP_TITLE,
  GAZE_HEATMAP_SUBTITLE,
  CLICK_RAYS_TITLE,
  CLICK_RAYS_SUBTITLE,
} from "./views3d/labels";

/**
 * The Babylon-backed views are code-split: each `import()` becomes its own chunk
 * that is only fetched when the panel actually renders. Keeping these as `lazy`
 * (rather than static imports) is what keeps `@babylonjs/*` out of the catalog's
 * static import graph — a consumer gets the full catalog with zero Babylon cost
 * until a 3D panel is shown.
 */
const CameraDome3DLazy = lazy(() =>
  import("./views3d/CameraDome3D").then((m) => ({ default: m.CameraDome3DView })),
);
const WorldHeatmap3DLazy = lazy(() =>
  import("./views3d/WorldHeatmap3D").then((m) => ({ default: m.WorldHeatmap3DView })),
);
const FlowSankey3DLazy = lazy(() =>
  import("./views3d/FlowSankey3D").then((m) => ({ default: m.FlowSankey3DView })),
);
const GazeClickDivergence3DLazy = lazy(() =>
  import("./views3d/GazeClickDivergence3D").then((m) => ({
    default: m.GazeClickDivergence3DView,
  })),
);
const ClickRays3DLazy = lazy(() =>
  import("./views3d/ClickRays3D").then((m) => ({ default: m.ClickRays3DView })),
);
const SessionReplayLazy = lazy(() =>
  import("./views3d/SessionReplay").then((m) => ({ default: m.SessionReplayView })),
);

/** Suspense wrapper for a lazily loaded 3D panel body. */
function Lazy3D({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="grid aspect-video place-items-center text-sm text-fg-muted">
          Loading 3D view…
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

/** Grid resolutions, kept in sync with the legacy page.tsx constants. */
const POINTER_BINS = 50;
const CAMERA_BINS = 36;
/** Ground-plane bin size (world units) for the floor-plan heatmap. */
const FLOOR_CELL_SIZE = 1;
/** Voxel size (world units) for the 3D world (click) heatmap. */
const WORLD_CELL_SIZE = 0.5;
/** Distance-band width (world units) for the reachability histogram (#151). */
const REACH_BUCKET_SIZE = 0.5;
/** Max aggregate flow links drawn before the panel caps for legibility. */
const FLOW_MAX_LINKS = 80;

/**
 * Floor-plan per-panel settings (ADR 0039). `cellSize` is the canonical first
 * example of a viewer-tunable setting (#79): the ground-plane bin size, exposed
 * as a clamped slider so a viewer can trade spatial resolution against smoothing
 * without editing the panel definition.
 */
const FLOOR_PLAN_SETTINGS = {
  cellSize: {
    type: "number",
    label: "Cell size",
    help: "Ground-plane bin size in world units. Larger cells smooth the dwell heat; smaller cells sharpen spatial resolution.",
    default: FLOOR_CELL_SIZE,
    min: 0.25,
    max: 5,
    step: 0.25,
    unit: "m",
  },
} as const satisfies PanelSettings;

/**
 * Per-panel data-resolution settings (ADR 0039, #79). Each exposes the binning /
 * cap constant the panel previously hardcoded as a viewer-tunable slider; changing
 * one re-runs the panel's `load` (it feeds the query), exactly like `cellSize`.
 */
const POINTER_HEATMAP_SETTINGS = {
  bins: {
    type: "number",
    label: "Grid resolution",
    help: "Bins per axis for the 2D pointer grid. More bins sharpen detail; fewer smooth the heat.",
    default: POINTER_BINS,
    min: 10,
    max: 120,
    step: 10,
  },
} as const satisfies PanelSettings;

const MESH_UV_HEATMAP_SETTINGS = {
  bins: {
    type: "number",
    label: "Grid resolution",
    help: "Bins per axis for the mesh UV grid. More bins sharpen surface detail; fewer smooth the heat.",
    default: POINTER_BINS,
    min: 10,
    max: 120,
    step: 10,
  },
} as const satisfies PanelSettings;

const CAMERA_DOME_SETTINGS = {
  bins: {
    type: "number",
    label: "Direction resolution",
    help: "Angular bins for the view-direction dome. More bins resolve finer look-directions; fewer aggregate them.",
    default: CAMERA_BINS,
    min: 12,
    max: 72,
    step: 6,
  },
} as const satisfies PanelSettings;

const WORLD_HEATMAP_SETTINGS = {
  cellSize: {
    type: "number",
    label: "Voxel size",
    help: "World-space voxel size for binning pointer hits. Larger voxels smooth the heat; smaller ones sharpen spatial detail.",
    default: WORLD_CELL_SIZE,
    min: 0.1,
    max: 2,
    step: 0.1,
    unit: "m",
  },
} as const satisfies PanelSettings;

const PERF_HEATMAP_SETTINGS = {
  cellSize: {
    type: "number",
    label: "Voxel size",
    help: "World-space voxel size for binning frame_perf samples by camera position. Larger voxels smooth the map; smaller ones sharpen where FPS drops.",
    default: WORLD_CELL_SIZE,
    min: 0.1,
    max: 2,
    step: 0.1,
    unit: "m",
  },
} as const satisfies PanelSettings;

const ERROR_HEATMAP_SETTINGS = {
  cellSize: {
    type: "number",
    label: "Voxel size",
    help: "World-space voxel size for binning error/diagnostic positions. Larger voxels smooth the heat; smaller ones sharpen where things break.",
    default: WORLD_CELL_SIZE,
    min: 0.1,
    max: 2,
    step: 0.1,
    unit: "m",
  },
} as const satisfies PanelSettings;

const BOUNDARY_HEATMAP_SETTINGS = {
  cellSize: {
    type: "number",
    label: "Voxel size",
    help: "World-space voxel size for binning guardian-boundary approaches. Larger voxels smooth the heat; smaller ones sharpen where headsets crowd the boundary.",
    default: WORLD_CELL_SIZE,
    min: 0.1,
    max: 2,
    step: 0.1,
    unit: "m",
  },
} as const satisfies PanelSettings;

const DIVERGENCE_SETTINGS = {
  cellSize: {
    type: "number",
    label: "Voxel size",
    help: "Shared world-space voxel size for both the gaze and click grids, so the divergence field stays aligned.",
    default: WORLD_CELL_SIZE,
    min: 0.1,
    max: 2,
    step: 0.1,
    unit: "m",
  },
} as const satisfies PanelSettings;

const FLOW_SANKEY_SETTINGS = {
  maxLinks: {
    type: "number",
    label: "Max links",
    help: "Maximum aggregate flow links drawn before the panel caps for legibility.",
    default: FLOW_MAX_LINKS,
    min: 10,
    max: 200,
    step: 10,
  },
} as const satisfies PanelSettings;

const TOP_MESHES_SETTINGS = {
  limit: {
    type: "number",
    label: "Top N",
    help: "How many meshes to rank in the list.",
    default: 25,
    min: 5,
    max: 100,
    step: 5,
  },
} as const satisfies PanelSettings;

/**
 * Perf-churn correlation settings (#144, ADR 0039): the window and dip thresholds
 * that define "ended shortly after a perf dip", exposed as viewer-tunable sliders
 * so a viewer can tighten the window or the FPS/stall bar without editing the
 * panel. Each feeds the `perfChurn` read, re-running the panel's `load`.
 */
const PERF_CHURN_SETTINGS = {
  windowSec: {
    type: "number",
    label: "Window",
    help: "How long before a session's end a perf dip still counts as correlated.",
    default: 30,
    min: 5,
    max: 300,
    step: 5,
    unit: "s",
  },
  fpsThreshold: {
    type: "number",
    label: "FPS dip below",
    help: "A frame_perf sample below this FPS counts as a dip.",
    default: 30,
    min: 10,
    max: 90,
    step: 5,
  },
  stallMs: {
    type: "number",
    label: "Compile stall ≥",
    help: "A compile_stall of at least this many milliseconds counts.",
    default: 100,
    min: 0,
    max: 2000,
    step: 50,
    unit: "ms",
  },
} as const satisfies PanelSettings;

/** On the session surface, scope a panel's query to the inspected session. */
function scoped(ctx: PanelContext): QueryParams {
  return ctx.surface === "session" && ctx.sessionId
    ? { ...ctx.params, session: ctx.sessionId }
    : ctx.params;
}

/**
 * Resolve the scene-proxy backdrop (ADR 0014) for the 3D world heatmap. When a
 * single scene/area is selected, anchor to just that area's geometry. Otherwise
 * (the default "All scenes") render the WHOLE building — every active area's proxy
 * merged into one backdrop (ADR 0040 §5) — so elevated levels and far areas are
 * always present and deterministic, instead of swapping to one section at a time as
 * the live avatar crosses boundaries. Returns [] when nothing anchors it.
 */
async function resolveProxyMeshes(ctx: PanelDataContext): Promise<SceneProxyMesh[]> {
  const sceneId = ctx.params.scene;
  if (sceneId) {
    const rep = await ctx.api
      .sceneRepresentation(sceneId, { signal: ctx.signal })
      .catch(() => null);
    return rep?.proxy?.meshes ?? [];
  }
  return mergeSceneProxies(ctx.api, ctx.params, { signal: ctx.signal });
}

/**
 * Resolve the selected scene's declared regions (ADR 0051 §2, sketch §B.2) — the
 * named boxes that let a 3D panel's hover tooltip say *where* a voxel is, not
 * just which mesh it is near.
 *
 * Only a single selected scene has regions to read: they are keyed by scene, and
 * merging several scenes' vocabularies into one lookup would let a hotspot in the
 * atrium be labelled with the lobby's counter. "All scenes" therefore gets `[]`
 * and the tooltip falls back to the mesh name alone.
 */
async function resolveSceneRegions(ctx: PanelDataContext): Promise<SceneRegionInfo[]> {
  const sceneId = ctx.params.scene;
  if (!sceneId) return [];
  return ctx.api.sceneRegions(sceneId, { signal: ctx.signal }).catch(() => []);
}

// --- Shell-first panels: the overview's opening row of health & volume. --------
// These were the last hand-mounted dashboard components (ADR 0036 noted the host
// and legacy panels would coexist during the migration); they now live in the
// catalog so any host gets the complete dashboard from the package alone.

/** Event-volume data: the bucketed series plus its resolved bucket width. */
interface EventVolumeData {
  buckets: TimeseriesBucket[];
  intervalMs: number;
  /** Project annotations overlapping the plotted window (#310). */
  annotations: AnnotationRow[];
}

/**
 * Event volume over time — 2D canvas strip, full width, overview only. Bars of
 * events per bucket; dragging brushes a custom time window through
 * `ctx.actions.setTimeRange`, and the "Clear zoom" affordance restores the
 * previous preset via `ctx.actions.clearTimeRange` (falling back to the default
 * window for hosts that don't track it).
 */
export const eventVolumePanel = definePanel<EventVolumeData>({
  id: "event-volume",
  title: EVENT_VOLUME_TITLE,
  subtitle: EVENT_VOLUME_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  load: async (ctx) => {
    const range = resolveRange(ctx.filters);
    const until = range.until ?? Date.now();
    let since = range.since;
    if (since == null) {
      // An "all time" window has no lower bound: bound the series by the
      // earliest session in range so the bucket width stays sensible.
      const sessions = await ctx.api.sessions(
        { ...ctx.params, source: undefined, limit: 100 },
        { signal: ctx.signal },
      );
      const earliest = sessions.reduce((min, s) => {
        const t = parseTimestamp(s.started_at);
        return Number.isFinite(t) ? Math.min(min, t) : min;
      }, Date.now());
      since = Number.isFinite(earliest) ? earliest : until - 86_400_000;
    }
    const intervalSec = pickInterval(Math.max(60_000, until - since));
    // The bars and the annotation markers are fetched **in parallel**: the
    // markers are a label on the chart, so waiting for them would delay the
    // chart itself for no reason (#310, ADR 0051 §5). A collector that does not
    // serve them — or a key that cannot read them — simply leaves the axis
    // unmarked. `annotations()` arrived with #310, so a host app supplying an
    // older client of its own means "no markers", not a failed panel.
    const [buckets, annotations] = await Promise.all([
      ctx.api.timeseries(
        {
          since: range.since,
          until: range.until,
          scene: ctx.params.scene,
          interval: intervalSec,
        },
        { signal: ctx.signal },
      ),
      typeof ctx.api.annotations === "function"
        ? ctx.api
            .annotations({ since, until, limit: 100 }, { signal: ctx.signal })
            .catch(() => [] as AnnotationRow[])
        : Promise.resolve([] as AnnotationRow[]),
    ]);
    return { buckets, intervalMs: intervalSec * 1000, annotations };
  },
  render: ({ data, ctx }) => (
    <VolumeTimeseriesView
      buckets={data?.buckets ?? []}
      annotations={data?.annotations ?? []}
      intervalMs={data?.intervalMs ?? 3_600_000}
      onBrush={ctx.actions.setTimeRange}
      onClear={
        ctx.actions.clearTimeRange ??
        (() => ctx.actions.setFilters({ window: DEFAULT_FILTERS.window }))
      }
      brushed={ctx.filters.window === "custom"}
    />
  ),
});

/** Scene-health data: per-event-type counts plus the perf summary. */
interface SceneHealthData {
  counts: EventTypeCount[];
  perf: PerfSummary | null;
}

/**
 * Scene health — React/HTML stat tiles, full width, overview only. Error rate,
 * GPU context loss, attention gaps, and resize churn from the per-event-type
 * counts, with the average FPS from the perf summary.
 */
export const sceneHealthPanel = definePanel<SceneHealthData>({
  id: "scene-health",
  title: SCENE_HEALTH_TITLE,
  subtitle: SCENE_HEALTH_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  load: async (ctx) => {
    const [counts, perf] = await Promise.all([
      ctx.api.eventCounts(
        {
          since: ctx.params.since,
          until: ctx.params.until,
          scene: ctx.params.scene,
        },
        { signal: ctx.signal },
      ),
      ctx.api.perf({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
    ]);
    return { counts, perf };
  },
  render: ({ data }) => <SceneHealthView counts={data?.counts ?? []} perf={data?.perf ?? null} />,
});

// --- significance / scene health (#307) ---

/**
 * Scene health score (ADR 0051 §4) — React/HTML, full width, overview only.
 * The `insight_scene_health` primitive: one 0-100 score per scene over six
 * weighted factors, each bar tooltipped with the metric id, raw value and
 * project baseline behind it.
 *
 * Distinct from `scene-health` above, which is a raw event-count overview of
 * the selected window. This one is a *comparison* against the project's own
 * preceding window, and is the panel that answers 'which scene should I look
 * at first'.
 */
export const sceneHealthScorePanel = definePanel<SceneHealthScore[]>({
  id: "scene-health-score",
  title: SCENE_HEALTH_SCORE_TITLE,
  subtitle: SCENE_HEALTH_SCORE_SUBTITLE,
  help: SCENE_HEALTH_SCORE_HELP,
  span: 2,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.sceneHealth(
      {
        since: ctx.params.since,
        until: ctx.params.until,
        scene: ctx.params.scene,
      },
      { signal: ctx.signal },
    ),
  render: ({ data }) => <SceneHealthScoreView rows={data ?? []} />,
});

/**
 * Engine diagnostics (#16, ADR 0021 part 2) — React/HTML breakdowns, full
 * width, overview only. Opt-in `graphics_diagnostic` incidents by severity,
 * category, and backend; the empty state explains the opt-in.
 */
export const engineDiagnosticsPanel = definePanel<GraphicsDiagnosticCount[]>({
  id: "engine-diagnostics",
  title: ENGINE_DIAGNOSTICS_TITLE,
  subtitle: ENGINE_DIAGNOSTICS_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.graphicsDiagnosticCounts({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <GraphicsDiagnosticsView rows={data ?? []} />,
});

/**
 * Rendering technology (#120, ADR 0021 part 1) — React/HTML breakdowns, full
 * width, overview only. Session counts by graphics API, backend, and shading
 * language.
 */
export const renderingTechnologyPanel = definePanel<RenderingTechnologyCount[]>({
  id: "rendering-technology",
  title: RENDERING_TECH_TITLE,
  subtitle: RENDERING_TECH_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.renderingTechnology({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <RenderingTechnologyView rows={data ?? []} />,
});

/** Scene-traversal data: coverage voxels, camera-distance buckets, per-session navigation. */
interface SceneTraversalData {
  coverage: CoverageVoxel[];
  distance: CameraDistanceBucket[];
  navigation: NavigationStat[];
}

/** Voxel size for the traversal coverage query (world units). */
const COVERAGE_CELL_SIZE = 1;
/** Bucket width for the camera-distance histogram (world units). */
const DISTANCE_BUCKET_SIZE = 1;

/**
 * Scene traversal (#38/#39/#40) — React/HTML stats + histogram, full width,
 * overview only, collapsed by default. Coverage, camera distance, and
 * navigation effort derived server-side from `camera_sample`.
 */
export const sceneTraversalPanel = definePanel<SceneTraversalData>({
  id: "scene-traversal",
  title: SCENE_TRAVERSAL_TITLE,
  subtitle: SCENE_TRAVERSAL_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  collapsible: true,
  defaultCollapsed: true,
  load: async (ctx) => {
    const base = { ...ctx.params, source: undefined };
    const [coverage, distance, navigation] = await Promise.all([
      ctx.api.coverage({ ...base, cellSize: COVERAGE_CELL_SIZE }, { signal: ctx.signal }),
      ctx.api.cameraDistance({ ...base, bucketSize: DISTANCE_BUCKET_SIZE }, { signal: ctx.signal }),
      ctx.api.navigation(base, { signal: ctx.signal }),
    ]);
    return { coverage, distance, navigation };
  },
  render: ({ data }) => (
    <SceneTraversalView
      coverage={data?.coverage ?? []}
      cellSize={COVERAGE_CELL_SIZE}
      distance={data?.distance ?? []}
      bucketSize={DISTANCE_BUCKET_SIZE}
      navigation={data?.navigation ?? []}
    />
  ),
});

/**
 * Rendering performance summary — React/HTML stat grid, half width, both
 * surfaces. The `frame_perf` headline (samples, average / min / p50 FPS); the
 * distribution panel below it shows the shape behind the average.
 */
export const perfSummaryPanel = definePanel<PerfSummary | null>({
  id: "perf-summary",
  title: "Rendering performance",
  subtitle: "frame_perf samples",
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) => ctx.api.perf({ ...scoped(ctx), source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <PerfSummaryStats perf={data ?? null} />,
});

/** Top meshes — React/HTML list, half width. */
export const topMeshesPanel = definePanel<MeshCount[], typeof TOP_MESHES_SETTINGS>({
  id: "top-meshes",
  title: TOP_MESHES_TITLE,
  subtitle: TOP_MESHES_SUBTITLE,
  span: 1,
  surfaces: ["overview", "session"],
  settings: TOP_MESHES_SETTINGS,
  load: (ctx) =>
    ctx.api.topMeshes(
      {
        ...scoped(ctx),
        source: undefined,
        scene: undefined,
        limit: ctx.settings.limit,
      },
      { signal: ctx.signal },
    ),
  render: ({ data }) => <TopMeshesView meshes={data ?? []} />,
});

/**
 * Blind spots (#143) — React/HTML list, half width. The inverse of the mesh
 * leaderboards: meshes with high `mesh_visibility` on-screen time but little or
 * no `mesh_interaction` + `hover_dwell` engagement — rendered but never noticed.
 * Ranked most-seen-yet-least-touched first (server-side). Depends on object-dwell
 * capture being enabled; empty otherwise.
 */
export const blindSpotsPanel = definePanel<MeshBlindSpot[]>({
  id: "blind-spots",
  title: BLIND_SPOTS_TITLE,
  subtitle: BLIND_SPOTS_SUBTITLE,
  help: BLIND_SPOTS_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) => ctx.api.meshBlindSpots({ ...scoped(ctx), limit: 25 }, { signal: ctx.signal }),
  render: ({ data }) => <BlindSpotReportView meshes={data ?? []} />,
});

/** Pointer heatmap — 2D canvas, half width. */
export const pointerHeatmapPanel = definePanel<HeatmapBin[], typeof POINTER_HEATMAP_SETTINGS>({
  id: "pointer-heatmap",
  title: POINTER_HEATMAP_TITLE,
  subtitle: POINTER_HEATMAP_SUBTITLE,
  span: 1,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: POINTER_HEATMAP_SETTINGS,
  load: (ctx) =>
    ctx.api.pointerHeatmap({ ...scoped(ctx), bins: ctx.settings.bins }, { signal: ctx.signal }),
  render: ({ data, ctx }) => <PointerHeatmapView bins={data ?? []} gridSize={ctx.settings.bins} />,
});

/**
 * Mesh UV (texture-space) heatmap (#149) — 2D canvas, half width. Loads the top
 * meshes to populate an interactive picker, then self-fetches the selected mesh's
 * UV-binned interaction heat in the view (defaulting to the most-interacted mesh).
 */
export const meshUvHeatmapPanel = definePanel<MeshCount[], typeof MESH_UV_HEATMAP_SETTINGS>({
  id: "mesh-uv-heatmap",
  title: MESH_UV_HEATMAP_TITLE,
  subtitle: MESH_UV_HEATMAP_SUBTITLE,
  help: MESH_UV_HEATMAP_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: MESH_UV_HEATMAP_SETTINGS,
  load: (ctx) =>
    ctx.api.topMeshes(
      {
        ...scoped(ctx),
        source: undefined,
        scene: undefined,
        limit: 100,
      },
      { signal: ctx.signal },
    ),
  render: ({ data, ctx }) => (
    <MeshUvHeatmapView
      meshes={data ?? []}
      gridSize={ctx.settings.bins}
      scope={panelScope(ctx)}
      fetchHeatmap={(mesh, signal) =>
        ctx.api.meshUvHeatmap({ ...scoped(ctx), mesh, bins: ctx.settings.bins }, { signal })
      }
    />
  ),
});

/** View-direction dome — 3D Babylon scene, full width. */
export const cameraDomePanel = definePanel<DirectionBin[], typeof CAMERA_DOME_SETTINGS>({
  id: "camera-dome-3d",
  title: CAMERA_DOME_TITLE,
  subtitle: CAMERA_DOME_SUBTITLE,
  span: 2,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: CAMERA_DOME_SETTINGS,
  load: (ctx) =>
    ctx.api.cameraHeatmap(
      { ...scoped(ctx), source: undefined, bins: ctx.settings.bins },
      { signal: ctx.signal },
    ),
  render: ({ data, ctx }) => (
    <Lazy3D>
      <CameraDome3DLazy bins={data ?? []} gridSize={ctx.settings.bins} />
    </Lazy3D>
  ),
});

/**
 * Floor-plan dwell heatmap — 2D canvas, half width. Top-down X/Z heat of where
 * visitors stood/lingered (ADR 0026). Hidden in the orbit/"viewer" camera mode,
 * where a camera position orbits the model rather than tracking a walker.
 */
export const floorPlanPanel = definePanel<PositionBin[], typeof FLOOR_PLAN_SETTINGS>({
  id: "floor-plan",
  title: FLOOR_PLAN_TITLE,
  subtitle: FLOOR_PLAN_SUBTITLE,
  help: FLOOR_PLAN_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: FLOOR_PLAN_SETTINGS,
  enabled: (ctx) => ctx.filters.cameraMode !== "viewer",
  load: (ctx) =>
    ctx.api.cameraPositionHeatmap(
      { ...scoped(ctx), cellSize: ctx.settings.cellSize },
      { signal: ctx.signal },
    ),
  render: ({ data, ctx }) => (
    <FloorPlanHeatmapView bins={data ?? []} cellSize={ctx.settings.cellSize} />
  ),
});

/**
 * Aggregate desire lines (#73, ADR 0037) — 2D canvas, half width. Every
 * session's binned camera path overlaid as a faint poly-line; common routes
 * self-reinforce into bright desire lines. Overview-only (it's a crowd view) and
 * hidden in the orbit/"viewer" camera mode, where there is no walked path.
 */
export const desireLinesPanel = definePanel<AggregateTrajectoryPoint[]>({
  id: "desire-lines",
  title: DESIRE_LINES_TITLE,
  subtitle: DESIRE_LINES_SUBTITLE,
  help: DESIRE_LINES_HELP,
  span: 1,
  surfaces: ["overview"],
  clientOnly: true,
  enabled: (ctx) => ctx.filters.cameraMode !== "viewer",
  load: (ctx) =>
    ctx.api.aggregatePaths({ ...scoped(ctx), cellSize: FLOOR_CELL_SIZE }, { signal: ctx.signal }),
  render: ({ data }) => <DesireLinesView points={data ?? []} />,
});

const WALKED_PATH_SETTINGS = {
  colorByHeight: {
    type: "boolean",
    label: "Color by height",
    help: "Tint the route by camera height (world Y) so stairs, ramps, and floor changes show in plan view.",
    default: true,
  },
} as const satisfies PanelSettings;

/**
 * Walked path (ADR 0026, #92) — 2D canvas, half width, session surface only.
 * One session's ordered camera positions on the X/Z ground plane, oldest to
 * newest, color-coded by camera height. Shown only when the session was
 * recorded with a first-person (`free`) camera — an orbit camera's "path" is
 * just its orbit — which the host reports through `ctx.session`.
 */
export const walkedPathPanel = definePanel<TrajectoryPoint[], typeof WALKED_PATH_SETTINGS>({
  id: "walked-path",
  title: WALKED_PATH_TITLE,
  subtitle: WALKED_PATH_SUBTITLE,
  help: WALKED_PATH_HELP,
  span: 1,
  surfaces: ["session"],
  clientOnly: true,
  settings: WALKED_PATH_SETTINGS,
  enabled: (ctx) => ctx.surface === "session" && ctx.session?.scene?.cameraType === "free",
  load: (ctx) =>
    ctx.sessionId
      ? ctx.api.sessionTrajectory(
          ctx.sessionId,
          {
            scene: ctx.session?.scene?.sceneId ?? ctx.filters.scene,
            limit: 5000,
          },
          { signal: ctx.signal },
        )
      : Promise.resolve([]),
  render: ({ data, ctx }) => (
    <WalkedPathView points={data ?? []} colorByHeight={ctx.settings.colorByHeight} />
  ),
});

/**
 * Interaction-kind breakdown (#72, ADR 0023) — React/HTML stacked bars, half
 * width. Per-mesh split of how visitors act on objects (hover / pick / drag / …).
 */
export const meshKindsPanel = definePanel<MeshInteractionKind[]>({
  id: "mesh-interaction-kinds",
  title: MESH_KINDS_TITLE,
  subtitle: MESH_KINDS_SUBTITLE,
  help: MESH_KINDS_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) => ctx.api.meshKinds({ ...scoped(ctx), limit: 200 }, { signal: ctx.signal }),
  render: ({ data }) => <MeshInteractionKindsView rows={data ?? []} />,
});

/**
 * Reachability report (#151) — React/HTML, half width. Per-mesh mean distance
 * between where the user stood and what they interacted with (derived server-side
 * by ASOF-joining `mesh_interaction` points to the nearest preceding
 * `camera_sample`). Flags meshes/UI reached from beyond comfortable range.
 */
export const reachabilityPanel = definePanel<ReachabilityBin[]>({
  id: "reachability-report",
  title: REACHABILITY_TITLE,
  subtitle: REACHABILITY_SUBTITLE,
  help: REACHABILITY_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) =>
    ctx.api.reachability(
      { ...scoped(ctx), bucketSize: REACH_BUCKET_SIZE, limit: 500 },
      { signal: ctx.signal },
    ),
  render: ({ data }) => (
    <ReachabilityView
      bins={data ?? []}
      bucketSize={REACH_BUCKET_SIZE}
      threshold={DEFAULT_REACH_THRESHOLD}
    />
  ),
});

/** (mesh, source) rows the leaderboard reads: the most every collector version accepts. */
const MESH_SOURCE_ROWS = 1000;

/** Part-popularity leaderboard (#74) data: per-mesh source split + trend buckets. */
interface MeshLeaderboardData {
  sources: MeshSourceCount[];
  /** Missing for a single session, which has no trend to show. */
  trend?: MeshTrendPoint[];
  trendWindow?: MeshTrendWindow;
}

/**
 * Part-popularity leaderboard (#74) — React/HTML, half width. Ranked meshes with
 * a per-mesh trend sparkline (rising/falling delta) and an expandable input-source
 * split. The total/rank derive from summing the source split, so two reads — the
 * per-(mesh,source) split and the per-(mesh,bucket) trend, which is read in pages —
 * power the whole panel.
 *
 * A session has no trend: the range is the one chosen for the overview, so
 * comparing its halves would only tell when in that range the visit took place.
 */
export const meshLeaderboardPanel = definePanel<MeshLeaderboardData>({
  id: "mesh-leaderboard",
  title: MESH_LEADERBOARD_TITLE,
  subtitle: (ctx) =>
    ctx.surface === "session" ? MESH_LEADERBOARD_SESSION_SUBTITLE : MESH_LEADERBOARD_SUBTITLE,
  help: MESH_LEADERBOARD_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: async (ctx) => {
    const [sources, trend] = await Promise.all([
      ctx.api.topMeshesBySource(
        { ...scoped(ctx), source: undefined, limit: MESH_SOURCE_ROWS },
        { signal: ctx.signal },
      ),
      ctx.surface === "session"
        ? undefined
        : loadMeshTrend(ctx.api, { ...scoped(ctx), source: undefined }, ctx.signal),
    ]);
    return { sources, trend: trend?.points, trendWindow: trend?.window };
  },
  render: ({ data }) => (
    <MeshLeaderboardView
      sources={data.sources ?? []}
      trend={data.trend}
      trendWindow={data.trendWindow}
      incomplete={(data.sources ?? []).length >= MESH_SOURCE_ROWS}
    />
  ),
});

/** Input-modality split (#75) data: per-source share + most-used shortcuts. */
interface InputModalityData {
  sources: InteractionSource[];
  actions: InputActionCount[];
}

/**
 * Input-modality split + most-used shortcuts (#75, ADR 0023) — React/HTML, half
 * width. The per-source interaction share (from the input-source breakdown,
 * ADR 0011) paired with the most-used app-level `input_action` shortcuts. Two
 * reads: the existing source breakdown and the new shortcut leaderboard.
 */
export const inputModalityPanel = definePanel<InputModalityData>({
  id: "input-modality-split",
  title: INPUT_MODALITY_TITLE,
  subtitle: INPUT_MODALITY_SUBTITLE,
  help: INPUT_MODALITY_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: async (ctx) => {
    const [sources, actions] = await Promise.all([
      ctx.api.interactionsBySource(
        { ...scoped(ctx), source: undefined, limit: 100 },
        { signal: ctx.signal },
      ),
      ctx.api.topInputActions(
        { ...scoped(ctx), source: undefined, limit: 50 },
        { signal: ctx.signal },
      ),
    ]);
    return { sources, actions };
  },
  render: ({ data }) => (
    <InputModalitySplitView sources={data.sources ?? []} actions={data.actions ?? []} />
  ),
});

/** Dead-zone report (#76) data: scene-coverage voxels + the registered proxy. */
interface DeadZoneData {
  coverage: CoverageVoxel[];
  proxyMeshes: SceneProxyMesh[];
}

/**
 * Dead-zone report (#76) — React/HTML table, half width. The coldest proxy meshes
 * by camera proximity: the inverse of scene coverage, computed client-side by
 * intersecting the occupied camera-position voxels with the registered scene proxy
 * (ADR 0014). Renders a graceful empty-state/CTA when no proxy is registered.
 */
export const deadZonePanel = definePanel<DeadZoneData>({
  id: "dead-zone-report",
  title: DEAD_ZONE_TITLE,
  subtitle: DEAD_ZONE_SUBTITLE,
  help: DEAD_ZONE_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: async (ctx) => {
    const [coverage, proxyMeshes] = await Promise.all([
      ctx.api.coverage({ ...scoped(ctx), cellSize: FLOOR_CELL_SIZE }, { signal: ctx.signal }),
      resolveProxyMeshes(ctx),
    ]);
    return { coverage, proxyMeshes };
  },
  render: ({ data }) => (
    <DeadZoneReportView
      coverage={data.coverage ?? []}
      proxyMeshes={data.proxyMeshes ?? []}
      cellSize={FLOOR_CELL_SIZE}
    />
  ),
});

/** Performance distribution (#77) data: the FPS percentile bands + histogram. */
interface PerfDistributionData {
  distribution: PerfDistribution;
  histogram: FpsHistogramBin[];
}

/**
 * Performance distribution histogram (#77, ADR 0028 §1) — React/HTML, half width.
 * The p05/p50/p95 FPS bands plus a per-session median-FPS histogram, as a reusable
 * panel. No new aggregation — it wraps the existing `perfDistribution` +
 * `fpsHistogram` reads (the `PerformanceSummaryPanel` only shows avg/p50/min).
 */
export const perfDistributionPanel = definePanel<PerfDistributionData>({
  id: "perf-distribution",
  title: PERF_DISTRIBUTION_TITLE,
  subtitle: PERF_DISTRIBUTION_SUBTITLE,
  help: PERF_DISTRIBUTION_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: async (ctx) => {
    const [distribution, histogram] = await Promise.all([
      ctx.api.perfDistribution(scoped(ctx), { signal: ctx.signal }),
      ctx.api.fpsHistogram(scoped(ctx), { signal: ctx.signal }),
    ]);
    return { distribution, histogram };
  },
  render: ({ data }) => (
    <PerfDistributionView distribution={data.distribution} histogram={data.histogram ?? []} />
  ),
});

/**
 * 360° view-coverage histogram (#146) — React/HTML, half width. Sessions bucketed
 * by how much of the object they actually looked at (0–25 / 25–50 / 50–75 /
 * 75–100%), derived from the same `camera_sample` direction grid as the
 * view-direction dome. No new capture; complements the dome ("where they looked")
 * with a coverage gauge ("how much they saw").
 */
export const viewCoveragePanel = definePanel<ViewCoverageBin[]>({
  id: "view-coverage",
  title: VIEW_COVERAGE_TITLE,
  subtitle: VIEW_COVERAGE_SUBTITLE,
  help: VIEW_COVERAGE_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) => ctx.api.viewCoverageHistogram(scoped(ctx), { signal: ctx.signal }),
  render: ({ data }) => <ViewCoverageView bins={data ?? []} />,
});

/**
 * Perf-driven churn overlay (#144) — React/HTML, half width. Correlates FPS dips
 * / compile stalls against early session end and reports a perf-correlated churn
 * rate with its cause split, alongside the perf-distribution panel. Buildable-now:
 * derived from existing `frame_perf`, `compile_stall`, `session_end` events via
 * the `perfChurn` read — no schema change.
 */
export const perfChurnPanel = definePanel<PerfChurn, typeof PERF_CHURN_SETTINGS>({
  id: "perf-churn",
  title: PERF_CHURN_TITLE,
  subtitle: PERF_CHURN_SUBTITLE,
  help: PERF_CHURN_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  settings: PERF_CHURN_SETTINGS,
  load: (ctx) =>
    ctx.api.perfChurn(
      {
        ...scoped(ctx),
        windowMs: ctx.settings.windowSec * 1000,
        fpsThreshold: ctx.settings.fpsThreshold,
        stallMs: ctx.settings.stallMs,
      },
      { signal: ctx.signal },
    ),
  render: ({ data }) => <PerfChurnView churn={data} />,
});

/**
 * AR placement funnel (#156, ADR 0048) — React/HTML, half width. For retail
 * "view in your room" AR: time-to-place distribution, re-placement (attempts)
 * distribution, and coarse surface breakdown, from `ar_placement` settles.
 * Signals are coarse and on-device only (ADR 0003) — one row per settle, no
 * room geometry. Wraps the three `arPlacement*` reads; no schema migration.
 */
export const placementFunnelPanel = definePanel<PlacementFunnelData>({
  id: "ar-placement-funnel",
  title: PLACEMENT_FUNNEL_TITLE,
  subtitle: PLACEMENT_FUNNEL_SUBTITLE,
  help: PLACEMENT_FUNNEL_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: async (ctx) => {
    const [timeToPlace, attempts, surfaces] = await Promise.all([
      ctx.api.arPlacementTimeToPlace(scoped(ctx), { signal: ctx.signal }),
      ctx.api.arPlacementAttempts(scoped(ctx), { signal: ctx.signal }),
      ctx.api.arPlacementSurfaces(scoped(ctx), { signal: ctx.signal }),
    ]);
    return { timeToPlace, attempts, surfaces };
  },
  render: ({ data }) => <PlacementFunnelView data={data} />,
});

/**
 * Render-scale truth (#71, ADR 0021) — React/HTML stat block, half width. FPS
 * paired with the resolution the engine actually rendered at, flagging "good FPS
 * at a low render scale". A single aggregate row, so no client-only Babylon.
 */
export const renderScalePanel = definePanel<RenderScaleTruthData>({
  id: "render-scale-truth",
  title: RENDER_SCALE_TITLE,
  subtitle: RENDER_SCALE_SUBTITLE,
  help: RENDER_SCALE_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) => ctx.api.renderScale(scoped(ctx), { signal: ctx.signal }),
  render: ({ data }) => <RenderScaleTruthView data={data} />,
});

/** World (click) heatmap data: voxels + the scene-proxy backdrop + scene totals. */
interface WorldHeatmapData {
  voxels: WorldHeatmapBin[];
  proxyMeshes: SceneProxyMesh[];
  /** The selected scene's named regions, for the hover labels (ADR 0051 §2). */
  regions: SceneRegionInfo[];
  /** Scene-wide totals (ADR 0040 §3) behind the truncated voxel list. */
  totals: { cells: number; hits: number };
}

/**
 * World-space (3D) click heatmap — Babylon scene, full width. Voxel-binned
 * pointer hits in world space, drawn against the registered scene proxy as a
 * faint backdrop (ADR 0014). Client-only (Babylon loads in the browser). The
 * proxy is resolved alongside the voxels so the backdrop tracks the scene filter.
 *
 * Hovering a marker names *where* it is — the nearest proxy mesh and the region
 * it falls in (ADR 0051 §2, sketch §B.2) — resolved on the client from the proxy
 * and regions this panel already fetched, so the same vocabulary the summary
 * endpoint reports is in the tooltip without a second, differently-shaped query.
 */
export const worldHeatmapPanel = definePanel<WorldHeatmapData, typeof WORLD_HEATMAP_SETTINGS>({
  id: "world-heatmap-3d",
  title: WORLD_HEATMAP_TITLE,
  subtitle: WORLD_HEATMAP_SUBTITLE,
  span: 2,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: WORLD_HEATMAP_SETTINGS,
  load: async (ctx) => {
    const [voxels, proxyMeshes, regions, stats] = await Promise.all([
      ctx.api.worldHeatmap(
        { ...scoped(ctx), cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
      resolveProxyMeshes(ctx),
      resolveSceneRegions(ctx),
      ctx.api.worldHeatmapStats(
        { ...scoped(ctx), cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
    ]);
    return { voxels, proxyMeshes, regions, totals: { cells: stats.cells, hits: stats.hits } };
  },
  render: ({ data, ctx }) => (
    <Lazy3D>
      <WorldHeatmap3DLazy
        voxels={data.voxels}
        cellSize={ctx.settings.cellSize}
        proxyMeshes={data.proxyMeshes}
        voxelLabels={voxelHoverLabels(
          data.voxels,
          ctx.settings.cellSize,
          data.regions,
          data.proxyMeshes,
        )}
        totals={data.totals}
      />
    </Lazy3D>
  ),
});

/** Perf (FPS) heatmap data: the raw perf voxels + the scene-proxy backdrop. */
interface PerfHeatmapData {
  voxels: PerfHeatmapVoxel[];
  proxyMeshes: SceneProxyMesh[];
  regions: SceneRegionInfo[];
}

/** Error heatmap data: positioned-error voxels + the scene-proxy backdrop. */
interface ErrorHeatmapData {
  voxels: WorldHeatmapBin[];
  proxyMeshes: SceneProxyMesh[];
  regions: SceneRegionInfo[];
}

/** Boundary-touch heatmap data: guardian-approach voxels + the scene-proxy backdrop. */
interface BoundaryHeatmapData {
  voxels: WorldHeatmapBin[];
  proxyMeshes: SceneProxyMesh[];
  regions: SceneRegionInfo[];
}

/**
 * Performance heatmap (3D) — where FPS is bad in the scene (#145). `frame_perf`
 * samples are voxel-binned by the camera position captured at each sample, then
 * re-expressed for the shared {@link WorldHeatmap3DView}: the heat channel encodes
 * *slowness* (`(maxAvgFps + 1) - avgFps`) so the slowest cells read hottest and
 * biggest while every sampled voxel stays visible. Because the heat is a derived
 * "slowness" score rather than a raw count, each marker also carries an honest
 * per-voxel label (avg / min fps + sample count) surfaced on hover. Client-only
 * (Babylon loads in the browser); the scene proxy is resolved alongside so the
 * backdrop tracks the active scene filter (ADR 0014).
 */
export const perfHeatmapPanel = definePanel<PerfHeatmapData, typeof PERF_HEATMAP_SETTINGS>({
  id: "perf-heatmap-3d",
  title: PERF_HEATMAP_TITLE,
  subtitle: PERF_HEATMAP_SUBTITLE,
  span: 2,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: PERF_HEATMAP_SETTINGS,
  load: async (ctx) => {
    const [voxels, proxyMeshes, regions] = await Promise.all([
      ctx.api.perfHeatmap(
        { ...scoped(ctx), cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
      resolveProxyMeshes(ctx),
      resolveSceneRegions(ctx),
    ]);
    return { voxels, proxyMeshes, regions };
  },
  render: ({ data, ctx }) => {
    // Re-express FPS as a "slowness" heat: slowest cell → hottest/biggest, and
    // every sampled voxel keeps a value ≥ 1 so nothing drops out of the render.
    const maxAvgFps = data.voxels.reduce((m, v) => Math.max(m, v.avgFps), 0);
    const heatVoxels: WorldHeatmapBin[] = data.voxels.map((v) => ({
      vx: v.vx,
      vy: v.vy,
      vz: v.vz,
      count: maxAvgFps + 1 - v.avgFps,
    }));
    // The honest per-cell numbers, then where the cell is (ADR 0051 §2) when the
    // scene's proxy/regions can say — "42 fps avg · … · near stairs in atrium".
    const perfLabels = data.voxels.map(
      (v) =>
        `${Math.round(v.avgFps)} fps avg · ${Math.round(v.minFps)} fps min · ${v.samples} sample${
          v.samples === 1 ? "" : "s"
        }`,
    );
    const voxelLabels = voxelHoverLabels(
      heatVoxels,
      ctx.settings.cellSize,
      data.regions,
      data.proxyMeshes,
      perfLabels,
    );
    return (
      <Lazy3D>
        <WorldHeatmap3DLazy
          voxels={heatVoxels}
          cellSize={ctx.settings.cellSize}
          proxyMeshes={data.proxyMeshes}
          voxelLabels={voxelLabels}
          legendTitle="FPS (slowest = hottest)"
          legendLow="smooth"
          legendHigh="janky"
          legendNote="Each marker is a voxel where frame_perf was sampled, placed at the camera position. Color & size scale with slowness (lower FPS = hotter/bigger), so your worst-performing spots stand out. Hover a cell for its average/min FPS and sample count."
          emptyLabel="No frame_perf samples with position in range. Position capture is opt-in — update your SDK to record where FPS drops."
        />
      </Lazy3D>
    );
  },
});

/**
 * Spatial error heatmap (#154) — Babylon scene, full width. Voxel-binned world
 * `position` of positioned `runtime_error` + `graphics_diagnostic` events, drawn
 * against the registered scene proxy backdrop (ADR 0014). Reuses the world-heatmap
 * 3D view with error-flavored legend copy. Client-only (Babylon loads in the
 * browser). The proxy is resolved alongside the voxels so the backdrop tracks the
 * scene filter. Empty is the healthy case (only positioned errors participate).
 */
export const errorHeatmapPanel = definePanel<ErrorHeatmapData, typeof ERROR_HEATMAP_SETTINGS>({
  id: "error-heatmap-3d",
  title: ERROR_HEATMAP_TITLE,
  subtitle: ERROR_HEATMAP_SUBTITLE,
  span: 2,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: ERROR_HEATMAP_SETTINGS,
  load: async (ctx) => {
    const [voxels, proxyMeshes, regions] = await Promise.all([
      ctx.api.errorHeatmap(
        { ...scoped(ctx), cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
      resolveProxyMeshes(ctx),
      resolveSceneRegions(ctx),
    ]);
    return { voxels, proxyMeshes, regions };
  },
  render: ({ data, ctx }) => (
    <Lazy3D>
      <WorldHeatmap3DLazy
        voxels={data.voxels}
        cellSize={ctx.settings.cellSize}
        proxyMeshes={data.proxyMeshes}
        voxelLabels={voxelHoverLabels(
          data.voxels,
          ctx.settings.cellSize,
          data.regions,
          data.proxyMeshes,
        )}
        legendTitle="Error density"
        legendLow="fewer errors"
        legendHigh="most errors"
        legendNote="Each marker is a voxel where a runtime error or engine diagnostic fired, binned by the camera position at that moment. Color & size scale with the error count, normalized to the 95th-percentile cell so a few hotspots don't wash out the rest."
        emptyLabel="No positioned errors in range."
      />
    </Lazy3D>
  ),
});

/**
 * Guardian/boundary-touch heatmap (#157, ADR 0048) — Babylon scene, full width.
 * Voxel-binned world `position` of `xr_boundary_proximity` events: *where* in the
 * play space headsets approached their guardian boundary, drawn against the
 * registered scene proxy backdrop (ADR 0014). Reuses the world-heatmap 3D view
 * with guardian-flavored legend copy. The boundary polygon and room geometry are
 * never captured — each event carries only a coarse on-device position + duration
 * (ADR 0003). Client-only (Babylon loads in the browser); empty is the calm case.
 */
export const boundaryHeatmapPanel = definePanel<
  BoundaryHeatmapData,
  typeof BOUNDARY_HEATMAP_SETTINGS
>({
  id: "boundary-heatmap-3d",
  title: BOUNDARY_HEATMAP_TITLE,
  subtitle: BOUNDARY_HEATMAP_SUBTITLE,
  span: 2,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: BOUNDARY_HEATMAP_SETTINGS,
  load: async (ctx) => {
    const [voxels, proxyMeshes, regions] = await Promise.all([
      ctx.api.boundaryHeatmap(
        { ...scoped(ctx), cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
      resolveProxyMeshes(ctx),
      resolveSceneRegions(ctx),
    ]);
    return { voxels, proxyMeshes, regions };
  },
  render: ({ data, ctx }) => (
    <Lazy3D>
      <WorldHeatmap3DLazy
        voxels={data.voxels}
        cellSize={ctx.settings.cellSize}
        proxyMeshes={data.proxyMeshes}
        voxelLabels={voxelHoverLabels(
          data.voxels,
          ctx.settings.cellSize,
          data.regions,
          data.proxyMeshes,
        )}
        legendTitle="Boundary contact density"
        legendLow="rare"
        legendHigh="most contact"
        legendNote="Each marker is a voxel where a headset neared its play-space (guardian) boundary, binned by the HMD position at closest approach. Color & size scale with the approach count. The boundary shape and room size are never captured — only the coarse on-device position of each approach."
        emptyLabel="No guardian-boundary approaches in range. Room-scale sessions that never crowd the boundary leave this empty."
      />
    </Lazy3D>
  ),
});

/**
 * Navigation-style mix — React/HTML breakdown, half width. Orbit vs. pan vs.
 * dolly vs. zoom vs. roll vs. fly share of deliberate camera navigation, plus
 * average gesture duration, from `camera_gesture` (ADR 0025). Gesture magnitude
 * isn't aggregated today, so v1 reports counts + duration only (#69).
 */
export const navigationMixPanel = definePanel<CameraGestureStat[]>({
  id: "navigation-mix",
  title: NAVIGATION_MIX_TITLE,
  subtitle: NAVIGATION_MIX_SUBTITLE,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) =>
    ctx.api.cameraGestures({ ...scoped(ctx), source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <NavigationMixView stats={data ?? []} />,
});

/**
 * VR comfort & locomotion (#148) — React/HTML breakdown, half width. The XR-
 * focused companion to the navigation-style mix: for sessions using an XR input
 * source, the teleport vs. smooth-locomotion vs. navigate share plus a heavy-vs-
 * light locomotion / early-exit correlation, all from existing `camera_gesture` +
 * `mesh_interaction` + session-span data (ADR 0025). No schema change.
 */
export const xrLocomotionComfortPanel = definePanel<XrLocomotionStat[]>({
  id: "xr-locomotion-comfort",
  title: XR_LOCOMOTION_TITLE,
  subtitle: XR_LOCOMOTION_SUBTITLE,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) =>
    ctx.api.xrLocomotion({ ...scoped(ctx), source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <XrLocomotionComfortView stats={data ?? []} />,
});

/**
 * Guardian boundary contacts (#157, ADR 0048) — React/HTML, half width. A room-
 * scale comfort companion to the VR locomotion panel: per XR session, how often
 * the headset neared its play-space boundary and how long it lingered in the
 * guardian zone, from `xr_boundary_proximity` events (one per approach). Frequent
 * contact means the physical space didn't fit the experience. Privacy-preserving:
 * only the coarse on-device position + duration is ever sent — never the boundary
 * shape or room size (ADR 0003 / ADR 0048).
 */
export const boundaryContactsPanel = definePanel<BoundaryContactStat[]>({
  id: "xr-boundary-contacts",
  title: BOUNDARY_CONTACTS_TITLE,
  subtitle: BOUNDARY_CONTACTS_SUBTITLE,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) => ctx.api.boundaryContacts(scoped(ctx), { signal: ctx.signal }),
  render: ({ data }) => <BoundaryContactsView stats={data ?? []} />,
});

/**
 * Tracking quality (#155, ADR 0048) — React/HTML breakdown, half width. Sits
 * alongside the scene-health panel: for XR sessions that reported a tracking
 * transition, the share of session time spent with degraded / lost spatial
 * tracking, split by hand vs. controller. Built from `capability_change
 * { kind: "tracking" }` transitions + session span — no schema change.
 */
export const trackingQualityPanel = definePanel<TrackingQualityStat[]>({
  id: "tracking-quality",
  title: TRACKING_QUALITY_TITLE,
  subtitle: TRACKING_QUALITY_SUBTITLE,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) =>
    ctx.api.trackingQuality({ ...scoped(ctx), source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <TrackingQualityView stats={data ?? []} />,
});

/**
 * Scene/level retention funnel (#147) — React/HTML, half width. A canned Sankey
 * preset built directly from `scene_change` markers: session counts flowing
 * scene → scene in observed order, weighted by distinct sessions, so
 * level-to-level drop-off is visible with zero configuration (the complement to
 * the caller-authored funnel, ADR 0038). Overview-only — it's a crowd view of
 * how visitors move between areas, not a single-session drill-down.
 */
export const sceneRetentionPanel = definePanel<SceneRetentionLink[]>({
  id: "scene-retention-funnel",
  title: SCENE_RETENTION_TITLE,
  subtitle: SCENE_RETENTION_SUBTITLE,
  help: SCENE_RETENTION_HELP,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.sceneRetention({ ...scoped(ctx), scene: undefined, limit: 50 }, { signal: ctx.signal }),
  render: ({ data }) => <SceneRetentionFunnelView links={data ?? []} />,
});

/**
 * Backtracking hotspots (#153) — React/HTML leaderboard, half width. Ranks
 * scenes/areas by how often visitors re-walk a coarse grid cell (the
 * confusion / unclear-signage signal), derived from the same `camera_sample`
 * position stream as desire lines. Consecutive dwell samples collapse, so this
 * measures returning to an area — not standing still.
 */
export const backtrackPanel = definePanel<BacktrackRatioStat[]>({
  id: "backtrack-ratio",
  title: BACKTRACK_TITLE,
  subtitle: BACKTRACK_SUBTITLE,
  help: BACKTRACK_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) =>
    ctx.api.backtrackRatio({ ...scoped(ctx), source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <BacktrackRatioView stats={data ?? []} />,
});

/**
 * Load → bounce funnel (#152) — React/HTML bars, half width. Buckets sessions by
 * their initial `asset_load` time and shows the bounce rate (no interaction after
 * load) per band. The dashboard passes the default `LOAD_BANDS` explicitly so the
 * client and the view agree on the buckets and their labels (the DB stays
 * label-free, mirroring the funnel panel).
 */
export const loadBounceFunnelPanel = definePanel<LoadBounceBand[]>({
  id: "load-bounce-funnel",
  title: LOAD_BOUNCE_TITLE,
  subtitle: LOAD_BOUNCE_SUBTITLE,
  help: LOAD_BOUNCE_HELP,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.loadBounce({ ...scoped(ctx), bands: [...LOAD_BANDS] }, { signal: ctx.signal }),
  render: ({ data }) => <LoadBounceFunnelView rows={data ?? []} boundaries={LOAD_BANDS} />,
});

/** Aggregate gaze→mesh flow data: position-aware links + the scene-proxy backdrop. */
interface FlowData {
  links: FlowLink[];
  proxyMeshes: SceneProxyMesh[];
  /** Resolved base query (no camera mode) the panel re-issues per walk/orbit/all. */
  flowQuery: QueryParams;
  /** What `flowQuery` is about, to tell a live refresh from a filter change. */
  scope: string;
}

/**
 * Click → part flow (Flow Sankey, 3D) — Babylon scene, full width. Aggregate
 * gaze-direction → clicked-mesh links (no timeline), with a position-aware
 * standpoint mode (§7.8). The panel owns the camera-mode dimension: it re-issues
 * the flow query scoped to walk/orbit/all through `ctx.api`, so `load` only seeds
 * the initial rows + proxy backdrop. Client-only (Babylon).
 */
export const flowPanel = definePanel<FlowData, typeof FLOW_SANKEY_SETTINGS>({
  id: "flow-sankey-3d",
  title: FLOW_SANKEY_TITLE,
  subtitle: FLOW_SANKEY_SUBTITLE,
  help: FLOW_SANKEY_HELP,
  span: 2,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: FLOW_SANKEY_SETTINGS,
  load: async (ctx) => {
    // The panel re-issues the flow query per camera mode, so the base query
    // strips the global camera-mode filter (the panel's own toggle owns it).
    const flowQuery: QueryParams = { ...scoped(ctx), cameraMode: undefined };
    const [links, proxyMeshes] = await Promise.all([
      ctx.api.flowHeatmap(
        { ...flowQuery, bins: CAMERA_BINS, limit: 400, groupByOrigin: true },
        { signal: ctx.signal },
      ),
      resolveProxyMeshes(ctx),
    ]);
    // Only what the query depends on: a setting or the global camera mode doesn't
    // change it, and must not make the next live refresh look like a filter change.
    const scope = panelScope({
      ...ctx,
      settings: {},
      filters: { ...ctx.filters, cameraMode: undefined },
      params: flowQuery,
    });
    return { links, proxyMeshes, flowQuery, scope };
  },
  render: ({ data, ctx }) => (
    <Lazy3D>
      <FlowSankey3DLazy
        links={data.links}
        gridSize={CAMERA_BINS}
        proxyMeshes={data.proxyMeshes}
        maxLinks={ctx.settings.maxLinks}
        api={ctx.api}
        flowQuery={data.flowQuery}
        scope={data.scope}
        hasFirstPerson={ctx.capabilities.hasFirstPerson}
      />
    </Lazy3D>
  ),
});

/** Gaze-vs-click divergence data: both voxel grids (equal cellSize) + backdrop. */
interface DivergenceData {
  gaze: WorldHeatmapBin[];
  click: WorldHeatmapBin[];
  proxyMeshes: SceneProxyMesh[];
}

/**
 * Gaze vs. click divergence overlay — Babylon scene, full width. Overlays where
 * viewers *look* (gaze heat) against where they *act* (pointer world heat) over
 * the scene proxy (ADR 0014), to reveal attention that doesn't convert to
 * interaction (ADR 0030). Both grids load at the same `WORLD_CELL_SIZE` so the
 * voxels align and the client-side divergence field is meaningful. Client-only.
 */
export const divergencePanel = definePanel<DivergenceData, typeof DIVERGENCE_SETTINGS>({
  id: "gaze-click-divergence-3d",
  title: GAZE_CLICK_TITLE,
  subtitle: GAZE_CLICK_SUBTITLE,
  span: 2,
  surfaces: ["overview", "session"],
  clientOnly: true,
  settings: DIVERGENCE_SETTINGS,
  load: async (ctx) => {
    const [gaze, click, proxyMeshes] = await Promise.all([
      ctx.api.gazeHeatmap(
        { ...scoped(ctx), source: undefined, cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
      ctx.api.worldHeatmap(
        { ...scoped(ctx), cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
      resolveProxyMeshes(ctx),
    ]);
    return { gaze, click, proxyMeshes };
  },
  render: ({ data, ctx }) => (
    <Lazy3D>
      <GazeClickDivergence3DLazy
        gazeVoxels={data.gaze}
        clickVoxels={data.click}
        cellSize={ctx.settings.cellSize}
        proxyMeshes={data.proxyMeshes}
      />
    </Lazy3D>
  ),
});

/**
 * The complete, portable OSS panel catalog. This is the single source of truth
 * for the built-in analytics panels (ADR 0036 / ADR 0047): a host builds its
 * entire panel set from this array and adds only chrome + layout. Self-hosters
 * append their own `PanelDefinition`s (build-time registration).
 */
export const variantLeaderboardPanel = definePanel<VariantLeaderboardRow[]>({
  id: "variant-leaderboard",
  title: VARIANT_LEADERBOARD_TITLE,
  subtitle: VARIANT_LEADERBOARD_SUBTITLE,
  help: VARIANT_LEADERBOARD_HELP,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) => ctx.api.variantLeaderboard({}, scoped(ctx), { signal: ctx.signal }),
  render: ({ data, ctx }) => (
    <VariantLeaderboardView
      initialRows={data ?? []}
      api={ctx.api}
      params={scoped(ctx)}
      scope={panelScope(ctx)}
    />
  ),
});

/** Max rows kept in the live-presence event feed (mirrors the dashboard shell). */
const LIVE_FEED_MAX = 40;

/**
 * Whether the open session is currently live (present in the presence roster).
 * Mirrors the dashboard's `detailIsLive`: the replay only tails the per-session
 * SSE channel and follows the growing edge when the session is actually live.
 */
function isSessionLive(ctx: PanelContext): boolean {
  if (!ctx.live.enabled || !ctx.sessionId) return false;
  return ctx.live.presence?.sessions.some((s) => s.sessionId === ctx.sessionId) ?? false;
}

/**
 * Live-presence panel body (ADR 0032 §3, ADR 0049). Self-managed: it accumulates
 * the firehose into a rolling feed via `ctx.live.subscribe` and keeps a 1s clock
 * so relative times stay fresh, then renders the presentational `LivePresenceView`.
 */
function LivePresencePanelBody({ ctx }: { ctx: PanelContext }) {
  const { enabled, subscribe } = ctx.live;
  const [feed, setFeed] = useState<LiveEvent[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) {
      setFeed([]);
      return;
    }
    return subscribe((event) => {
      setFeed((prev) => [event, ...prev].slice(0, LIVE_FEED_MAX));
    });
  }, [enabled, subscribe]);

  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled]);

  return (
    <LivePresenceView
      snapshot={ctx.live.presence}
      status={ctx.live.status}
      feed={feed}
      now={now}
      onSelectSession={ctx.actions.selectSession}
    />
  );
}

/**
 * Live presence (ADR 0032 §3) — overview surface, full width. Self-fetching: it
 * reads presence + the event firehose from `ctx.live`, so it declares no `load`.
 */
export const livePresencePanel = definePanel({
  id: "live-presence",
  title: LIVE_PRESENCE_TITLE,
  subtitle: LIVE_PRESENCE_SUBTITLE,
  help: LIVE_PRESENCE_HELP,
  span: 2,
  surfaces: ["overview"],
  render: ({ ctx }) => <LivePresencePanelBody ctx={ctx} />,
});

/**
 * Session replay (ADR 0035, ADR 0049) — session surface, full width. Babylon-
 * backed and code-split (lazy), so importing the catalog never loads `@babylonjs/*`.
 * Self-driving: it backfills the session's event stream and (when the session is
 * live) tails the per-session channel through `ctx.api`, so it declares no `load`
 * and needs no direct collector transport — a host backing `ctx.api` gets replay
 * for free.
 */
export const sessionReplayPanel = definePanel({
  id: "session-replay",
  title: SESSION_REPLAY_TITLE,
  subtitle: (ctx) => sessionReplaySubtitle(isSessionLive(ctx)),
  span: 2,
  surfaces: ["session"],
  clientOnly: true,
  render: ({ ctx }) =>
    ctx.sessionId ? (
      <Lazy3D>
        <SessionReplayLazy api={ctx.api} sessionId={ctx.sessionId} isLive={isSessionLive(ctx)} />
      </Lazy3D>
    ) : null,
});

// --- Trailing panels: the dedicated performance detail (ADR 0028), input mix,
// the 2D view-direction disc, the bespoke 3D mounts, and the sessions table. ---

/** Frame time (ADR 0028) — React/HTML stats, half width, overview only. */
export const frameTimePanel = definePanel<FrameTimePercentiles | null>({
  id: "frame-time",
  title: FRAME_TIME_TITLE,
  subtitle: FRAME_TIME_SUBTITLE,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.frameTimePercentiles({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <FrameTimeView frameTime={data ?? null} />,
});

/** Jank (ADR 0028) — React/HTML stats, half width, overview only. */
export const jankPanel = definePanel<JankRate | null>({
  id: "jank",
  title: JANK_TITLE,
  subtitle: JANK_SUBTITLE,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) => ctx.api.jankRate({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <JankView jank={data ?? null} />,
});

/** FPS by device (ADR 0028) — React/HTML table, full width, overview only. */
export const perfByDevicePanel = definePanel<PerfByDevice[]>({
  id: "perf-by-device",
  title: PERF_BY_DEVICE_TITLE,
  subtitle: PERF_BY_DEVICE_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  load: (ctx) => ctx.api.perfByDevice({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <PerfByDeviceView rows={data ?? []} />,
});

/**
 * FPS by scene (ADR 0028) — React/HTML table, half width, overview only. Always
 * compares every scene, independent of the scene filter.
 */
export const perfByScenePanel = definePanel<PerfByScene[]>({
  id: "perf-by-scene",
  title: PERF_BY_SCENE_TITLE,
  subtitle: PERF_BY_SCENE_SUBTITLE,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.perfByScene(
      { ...ctx.params, source: undefined, scene: undefined },
      { signal: ctx.signal },
    ),
  render: ({ data }) => <PerfBySceneView rows={data ?? []} />,
});

/** Stability (ADR 0028) — React/HTML stats, half width, overview only. */
export const stabilityPanel = definePanel<StabilityCounts | null>({
  id: "stability",
  title: STABILITY_TITLE,
  subtitle: STABILITY_SUBTITLE,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.stabilityCounts({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <StabilityView stability={data ?? null} />,
});

/** Resource footprint (ADR 0028) — React/HTML stats, full width, overview only. */
export const resourceFootprintPanel = definePanel<ResourcePercentiles | null>({
  id: "resource-footprint",
  title: RESOURCE_FOOTPRINT_TITLE,
  subtitle: RESOURCE_FOOTPRINT_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  load: (ctx) =>
    ctx.api.resourcePercentiles({ ...ctx.params, source: undefined }, { signal: ctx.signal }),
  render: ({ data }) => <ResourceFootprintView resources={data ?? null} />,
});

/**
 * Input sources (ADR 0011) — React/HTML list, half width, overview only. Which
 * input sources drive the scene's interactions, with the per-event-type split.
 * Honours the input-source filter (unlike the modality split, which always shows
 * every source).
 */
export const inputSourcesPanel = definePanel<InteractionSource[]>({
  id: "input-sources",
  title: INPUT_SOURCES_TITLE,
  subtitle: INPUT_SOURCES_SUBTITLE,
  span: 1,
  surfaces: ["overview"],
  load: (ctx) => ctx.api.interactionsBySource(ctx.params, { signal: ctx.signal }),
  render: ({ data }) => <InputSourcesView rows={data ?? []} />,
});

/**
 * View-direction heatmap (2D polar disc) — canvas, half width, both surfaces.
 * The flat companion of the 3D dome: azimuth around the disc, tilt as radius.
 */
export const viewDirectionPanel = definePanel<DirectionBin[]>({
  id: "view-direction-heatmap",
  title: VIEW_DIRECTION_TITLE,
  subtitle: VIEW_DIRECTION_SUBTITLE,
  help: VIEW_DIRECTION_HELP,
  span: 1,
  surfaces: ["overview", "session"],
  load: (ctx) =>
    ctx.api.cameraHeatmap(
      { ...scoped(ctx), source: undefined, bins: CAMERA_BINS },
      { signal: ctx.signal },
    ),
  render: ({ data }) => <ViewDirectionHeatmapView bins={data ?? []} gridSize={CAMERA_BINS} />,
});

/** Gaze heatmap data: gaze hit-point voxels + the scene-proxy backdrop. */
interface GazeHeatmapData {
  voxels: WorldHeatmapBin[];
  proxyMeshes: SceneProxyMesh[];
  regions: SceneRegionInfo[];
}

/**
 * Gaze heatmap (3D) — Babylon scene, full width, overview only. Camera-forward
 * gaze hit-points voxel-binned in world space against the scene proxy backdrop;
 * reuses the world-heatmap 3D view with gaze-specific legend copy.
 */
export const gazeHeatmapPanel = definePanel<GazeHeatmapData, typeof WORLD_HEATMAP_SETTINGS>({
  id: "gaze-heatmap-3d",
  title: GAZE_HEATMAP_TITLE,
  subtitle: GAZE_HEATMAP_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  clientOnly: true,
  settings: WORLD_HEATMAP_SETTINGS,
  load: async (ctx) => {
    const [voxels, proxyMeshes, regions] = await Promise.all([
      ctx.api.gazeHeatmap(
        { ...ctx.params, source: undefined, cellSize: ctx.settings.cellSize },
        { signal: ctx.signal },
      ),
      resolveProxyMeshes(ctx),
      resolveSceneRegions(ctx),
    ]);
    return { voxels, proxyMeshes, regions };
  },
  render: ({ data, ctx }) => (
    <Lazy3D>
      <WorldHeatmap3DLazy
        voxels={data?.voxels ?? []}
        cellSize={ctx.settings.cellSize}
        proxyMeshes={data?.proxyMeshes ?? []}
        voxelLabels={voxelHoverLabels(
          data?.voxels ?? [],
          ctx.settings.cellSize,
          data?.regions ?? [],
          data?.proxyMeshes ?? [],
        )}
        legendTitle="Gaze density"
        legendLow="few looks"
        legendHigh="most looks"
        legendNote="Each marker is a voxel where the camera-forward (gaze) ray hit your scene. Enable gaze capture in the SDK to populate this."
        emptyLabel="No gaze hit-points in range. Enable gaze capture in the SDK."
      />
    </Lazy3D>
  ),
});

/** Click-rays data: the joined click/view rays + the scene-proxy backdrop. */
interface ClickRaysData {
  rays: ClickRay[];
  proxyMeshes: SceneProxyMesh[];
}

/**
 * Click rays (3D) — Babylon scene, full width, overview only. Each click joined
 * to the viewpoint it was made from, against the scene proxy backdrop.
 */
export const clickRaysPanel = definePanel<ClickRaysData, typeof WORLD_HEATMAP_SETTINGS>({
  id: "click-rays-3d",
  title: CLICK_RAYS_TITLE,
  subtitle: CLICK_RAYS_SUBTITLE,
  span: 2,
  surfaces: ["overview"],
  clientOnly: true,
  settings: WORLD_HEATMAP_SETTINGS,
  load: async (ctx) => {
    const [rays, proxyMeshes] = await Promise.all([
      ctx.api.clickRays({ ...ctx.params, cellSize: ctx.settings.cellSize }, { signal: ctx.signal }),
      resolveProxyMeshes(ctx),
    ]);
    return { rays, proxyMeshes };
  },
  render: ({ data, ctx }) => (
    <Lazy3D>
      <ClickRays3DLazy
        rays={data?.rays ?? []}
        cellSize={ctx.settings.cellSize}
        proxyMeshes={data?.proxyMeshes ?? []}
      />
    </Lazy3D>
  ),
});

/**
 * Sessions — React/HTML table, full width, both surfaces. The most recent
 * sessions in range; a row click opens the drill-down through
 * `ctx.actions.selectSession`, and the open session is highlighted.
 */
export const sessionsPanel = definePanel<SessionSummary[]>({
  id: "sessions",
  title: "Sessions",
  subtitle: "Most recent sessions · select to drill in",
  span: 2,
  surfaces: ["overview", "session"],
  load: (ctx) =>
    ctx.api.sessions({ ...ctx.params, source: undefined, limit: 100 }, { signal: ctx.signal }),
  render: ({ data, ctx }) => (
    <SessionsTableView
      sessions={data ?? []}
      onSelect={ctx.actions.selectSession}
      selectedId={ctx.sessionId}
    />
  ),
});

/**
 * Conditional subscriptions (#311, ADR 0051 §6) — read-only. Lists what the
 * collector is standing watch for and how each one last went; authoring stays
 * in the API / CLI / an agent, so no form ever puts a webhook secret in a
 * browser.
 */
export const subscriptionsPanel = definePanel<SubscriptionsPanelData>({
  id: "subscriptions",
  title: SUBSCRIPTIONS_TITLE,
  subtitle: SUBSCRIPTIONS_SUBTITLE,
  surfaces: ["overview"],
  collapsible: true,
  // No `ctx.params`: a subscription is standing configuration, so the dashboard's
  // time range has nothing to say about it.
  //
  // The firing log is fetched per subscription, which is one request each — so
  // it is capped at the few that have actually fired and to a handful of rows.
  // A project may hold 100 subscriptions; a panel that read every one's log
  // would open 100 requests to render a list nobody scrolls that far down.
  load: async (ctx) => {
    const subscriptions = await ctx.api.subscriptions({ signal: ctx.signal });
    const recent = subscriptions
      .filter((sub) => sub.lastFiredAt != null)
      .sort((a, b) => Date.parse(b.lastFiredAt ?? "") - Date.parse(a.lastFiredAt ?? ""))
      .slice(0, SUBSCRIPTION_FIRING_LOGS);
    const logs = await Promise.all(
      recent.map(async (sub) => {
        try {
          return [
            sub.id,
            await ctx.api.subscriptionEvents(sub.id, { limit: 3 }, { signal: ctx.signal }),
          ] as const;
        } catch {
          // One unreadable log must not blank the whole panel.
          return [sub.id, []] as const;
        }
      }),
    );
    return { subscriptions, firings: Object.fromEntries(logs) };
  },
  render: ({ data }) => (
    <SubscriptionsView rows={data?.subscriptions ?? []} firings={data?.firings ?? {}} />
  ),
});

export const ossPanelCatalog: PanelDefinition<unknown>[] = [
  sessionReplayPanel,
  livePresencePanel,
  eventVolumePanel,
  sceneHealthPanel,
  // --- significance / scene health (#307) ---
  sceneHealthScorePanel,
  engineDiagnosticsPanel,
  renderingTechnologyPanel,
  sceneTraversalPanel,
  perfSummaryPanel,
  topMeshesPanel,
  meshLeaderboardPanel,
  blindSpotsPanel,
  variantLeaderboardPanel,
  pointerHeatmapPanel,
  meshUvHeatmapPanel,
  cameraDomePanel,
  viewCoveragePanel,
  floorPlanPanel,
  desireLinesPanel,
  walkedPathPanel,
  meshKindsPanel,
  reachabilityPanel,
  inputModalityPanel,
  renderScalePanel,
  perfDistributionPanel,
  perfChurnPanel,
  placementFunnelPanel,
  worldHeatmapPanel,
  perfHeatmapPanel,
  errorHeatmapPanel,
  boundaryHeatmapPanel,
  navigationMixPanel,
  xrLocomotionComfortPanel,
  boundaryContactsPanel,
  trackingQualityPanel,
  sceneRetentionPanel,
  backtrackPanel,
  loadBounceFunnelPanel,
  deadZonePanel,
  flowPanel,
  divergencePanel,
  frameTimePanel,
  jankPanel,
  perfByDevicePanel,
  perfByScenePanel,
  stabilityPanel,
  resourceFootprintPanel,
  inputSourcesPanel,
  viewDirectionPanel,
  gazeHeatmapPanel,
  clickRaysPanel,
  // Standing configuration rather than a measurement, so it sits just above the
  // session table — the shell's ordering keeps `sessions` last (ADR 0036).
  subscriptionsPanel,
  sessionsPanel,
] as PanelDefinition<unknown>[];
