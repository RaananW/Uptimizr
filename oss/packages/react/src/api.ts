// Typed client for the collector's query API (`@uptimizr/collector-server`).
//
// This is the single source of the query client and its response types: the
// standalone dashboard and any app embedding `@uptimizr/react` panels both read
// the collector over HTTP through this class, authenticated with a project API
// key. The browser never talks to ClickHouse/Postgres directly.
//
// Response shapes mirror the row types returned by `@uptimizr/db` query
// builders. They are intentionally additive: new fields can appear without
// breaking existing readers.

import type { AnyEvent, PanelSpecV1, PanelSpecV1Input, QueryV1Input } from "@uptimizr/schema";
import type { LiveEvent, LiveSessionState } from "./live";

export interface SessionSummary {
  session_id: string;
  visitor_id: string;
  events: number;
  started_at: string;
  ended_at: string;
}

/** A single bin of the 2D pointer heatmap grid. */
export interface HeatmapBin {
  gx: number;
  gy: number;
  count: number;
}

/** A single bin of the camera view-direction heatmap (spherical angles). */
export interface DirectionBin {
  azimuth_bin: number;
  elevation_bin: number;
  count: number;
}

/**
 * One bucket of the 360° view-coverage histogram (#146): `bucket` is the
 * inclusive lower bound (percent) of a 25-wide coverage band (`0`, `25`, `50`,
 * `75`) and `sessions` is how many sessions saw that fraction of the object.
 */
export interface ViewCoverageBin {
  bucket: number;
  sessions: number;
}

export interface MeshCount {
  mesh: string;
  count: number;
}

/**
 * One blind-spot / never-noticed mesh (#143): a mesh's `mesh_visibility`
 * on-screen time cross-referenced against its `mesh_interaction` + `hover_dwell`
 * engagement. High `visible_ms` with low `interactions + hover_episodes` is a
 * blind spot — rendered but never noticed. The inverse of the leaderboard.
 */
export interface MeshBlindSpot {
  mesh: string;
  /** Total on-screen time from `mesh_visibility` summaries, in ms (> 0). */
  visible_ms: number;
  /** Number of `mesh_visibility` summaries contributing to `visible_ms`. */
  vis_samples: number;
  /** Number of `mesh_interaction` events on the mesh (active engagement). */
  interactions: number;
  /** Total hover-without-action time from `hover_dwell` summaries, in ms. */
  hover_ms: number;
  /** Number of `hover_dwell` hesitation episodes on the mesh. */
  hover_episodes: number;
}

/**
 * One (mesh, interaction-kind) tally (#72): how many times each interaction kind
 * (hover / pick / click / drag / …) landed on a given mesh.
 */
export interface MeshInteractionKind {
  mesh: string;
  kind: string;
  count: number;
}

/**
 * One (mesh, distance-band) tally for the reachability report (#151): how many
 * interactions with `mesh` landed in the band `bucket * bucketSize` ..
 * `(bucket+1) * bucketSize` world units from the click-time camera standpoint,
 * plus the mean distance within that band. Far bands flag meshes/UI reached from
 * an uncomfortable range.
 */
export interface ReachabilityBin {
  mesh: string;
  bucket: number;
  count: number;
  avg_distance: number;
}

/**
 * One (mesh, source) tally (#74): a mesh's interaction count broken out by the
 * input `source` (mouse / touch / xr-controller / …). Summing a mesh's rows
 * reproduces its overall interaction total, so the leaderboard derives both the
 * rank and the per-row source split from this one shape.
 */
export interface MeshSourceCount {
  mesh: string;
  source: string;
  count: number;
}

/**
 * One (mesh, bucket) tally (#74): a mesh's interaction count within a fixed
 * time window, for the leaderboard's per-mesh trend sparkline. `bucket` is the
 * window start as epoch milliseconds.
 */
export interface MeshTrendPoint {
  mesh: string;
  bucket: number;
  count: number;
}

/**
 * One (action, source) tally (#75, ADR 0023): how many times an app-level
 * `input_action` label (a keyboard chord / gamepad button) fired, split by input
 * `source`. The most-used-shortcuts leaderboard.
 */
export interface InputActionCount {
  action: string;
  source: string;
  count: number;
}

/** A single voxel of the world-space (3D) pointer heatmap. */
export interface WorldHeatmapBin {
  vx: number;
  vy: number;
  vz: number;
  count: number;
}

/**
 * Scene-wide totals for a spatial (world/gaze) heatmap (ADR 0040 §3). Reports the
 * *true* occupied-cell and hit counts behind the truncated top-N voxel list, plus
 * the effective `cellSize` the collector used (which may be derived from scene or
 * region bounds when the caller didn't pin one). Lets the viewer label coverage,
 * cold spots, and "showing top N of M cells". Region-aware when a region is set.
 */
export interface SpatialStats {
  /** Effective voxel size (world units) the totals were computed at. */
  cellSize: number;
  /** Number of occupied (non-empty) cells across the whole scene/region. */
  cells: number;
  /** Total hits (sum of per-cell counts) across the whole scene/region. */
  hits: number;
}

/**
 * One cell of the top-down "floor plan" camera-position heatmap (ADR 0026):
 * `camera_sample` world positions binned on the X/Z ground plane. `avg_y` is
 * the mean eye height in the cell; `count` is the number of samples.
 */
export interface PositionBin {
  gx: number;
  gz: number;
  avg_y: number;
  count: number;
}

/** One ordered point of a session's walked path (ADR 0026), oldest first. */
export interface TrajectoryPoint {
  ts: number;
  x: number;
  y: number;
  z: number;
}

/**
 * One ordered, ground-binned point of an aggregate desire line (#73, ADR 0037),
 * keyed by `session_id` so the consumer can draw one poly-line per session and
 * let overlaps build density.
 */
export interface AggregateTrajectoryPoint {
  session_id: string;
  ts: number;
  gx: number;
  gz: number;
}

/**
 * A view-gated click ray (design §7.2/§7.3): an aggregated `pointer_click`
 * correlated to the nearest preceding `camera_sample`. Carries the camera
 * origin voxel (for view-gating), the averaged origin/hit world points (the ray
 * endpoints), the clicked `mesh`, and a hit `count`.
 */
export interface ClickRay {
  camVoxel: [number, number, number];
  origin: [number, number, number];
  hitVoxel: [number, number, number];
  hit: [number, number, number];
  mesh: string;
  count: number;
}

/** One aggregate flow link from a camera-direction bin to a clicked mesh. */
export interface FlowLink {
  azimuth_bin: number;
  elevation_bin: number;
  mesh: string;
  count: number;
  /**
   * Standpoint voxel — the click-time camera-position cell. Present only in the
   * position-aware mode (§7.8), i.e. when `groupByOrigin`/`originVoxel` is set.
   */
  originVoxel?: [number, number, number];
  /** Averaged standpoint world point for the voxel (position-aware mode, §7.8). */
  origin?: [number, number, number];
}

/** A distinct developer-assigned scene with activity (ADR 0010). */
export interface SceneInfo {
  scene_id: string;
  events: number;
  last_seen: string;
}

// --- Project metadata (#310, ADR 0051 §5) ----------------------------------

/** What `GET /api/v1/whoami` reports about the configured key. */
export interface WhoAmI {
  projectId: string;
  keyId: string;
  /** e.g. `["query", "annotate"]` — what this key may do. */
  capabilities: string[];
  label: string | null;
}

/** What an annotation is about (ADR 0051 §5). */
export type AnnotationTargetKind = "project" | "scene" | "mesh" | "region" | "metric" | "window";

/** An annotation as written by a client. */
export interface AnnotationInput {
  targetKind: AnnotationTargetKind;
  /** Required for `scene` / `mesh` / `region` / `metric`. */
  targetId?: string;
  /** Start of the annotated period, epoch ms. Required for `window`. */
  since?: number;
  /** End of the annotated period, epoch ms. */
  until?: number;
  text: string;
}

/** A stored annotation, as the collector returns it (timestamps are ISO 8601). */
export interface AnnotationRow {
  id: string;
  projectId: string;
  targetKind: AnnotationTargetKind;
  targetId: string | null;
  since: string | null;
  until: string | null;
  text: string;
  /** Whether a person or an agent wrote it — the collector decides, not the payload. */
  authorKind: "user" | "agent";
  authorKeyId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A stored glossary entry. */
export interface GlossaryRow {
  projectId: string;
  term: string;
  meaning: string;
  updatedAt: string;
}

/** A saved analysis as written by a client. */
export interface SavedAnalysisInput {
  title: string;
  /** The question, as an opaque JSON document the collector stores but does not interpret. */
  query: Record<string, unknown>;
  conclusion?: string;
}

/** A stored saved analysis. */
export interface SavedAnalysisRow {
  id: string;
  projectId: string;
  title: string;
  query: Record<string, unknown>;
  conclusion: string | null;
  authorKind: "user" | "agent";
  authorKeyId: string | null;
  createdAt: string;
}

// --- Declarative panel specs (#315, ADR 0051 §7) ---------------------------

/**
 * A stored panel spec as the collector returns it (timestamps are ISO 8601).
 *
 * `spec` is the wire contract from `@uptimizr/schema` rather than a copy of it:
 * a panel spec is rendered by `specPanel()` in this very package, so a second,
 * drifting definition of it would be a bug waiting to happen.
 */
export interface PanelSpecRow {
  id: string;
  projectId: string;
  spec: PanelSpecV1;
  /** Whether a person or an agent pinned it — the collector decides. */
  authorKind: "user" | "agent";
  authorKeyId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Axis-aligned bounding box `[minX, minY, minZ, maxX, maxY, maxZ]`. */
export type Aabb = [number, number, number, number, number, number];

/** A single mesh proxy (world-space AABB) from a registered scene (ADR 0014). */
export interface SceneProxyMesh {
  name: string;
  aabb: Aabb;
  /**
   * Slash-joined named ancestor chain (e.g. `"npc/npc-body"`), when the mesh has
   * a fully-named hierarchy (ADR 0033). Lets viewers match a proxy mesh to a
   * tracked moving actor so it can be drawn as a live marker instead of a box.
   */
  path?: string;
}

/**
 * A registered scene representation (proxy geometry) used as a backdrop under
 * the world heatmap so hotspots read against the developer's actual scene.
 */
export interface SceneRepresentation {
  sceneId: string;
  label: string | null;
  kind: "none" | "proxy" | "asset";
  upAxis: "y" | "z";
  unitScale: number;
  bounds: Aabb | null;
  proxy: { meshes: SceneProxyMesh[] } | null;
  contentHash: string | null;
}

/**
 * One declared region of a scene (ADR 0051 §2, sketch §B.2): a labelled
 * world-space box that names a place, so a hotspot can be described as "the
 * checkout counter" rather than as a voxel centre. Regions may overlap; a point
 * belongs to the smallest box that contains it.
 */
export interface SceneRegionInfo {
  sceneId: string;
  regionId: string;
  label: string;
  description: string | null;
  bounds: Aabb;
}

/** One bucket of the event-volume time-series (the 4th dimension). */
export interface TimeseriesBucket {
  /** Start of the bucket as epoch milliseconds. */
  bucket: number;
  events: number;
  avg_fps: number;
}

/** Per-event-type count over the active range. */
export interface EventTypeCount {
  event_type: string;
  count: number;
}

// --- significance / scene health (#307) ------------------------------------

/**
 * One factor of a scene-health score (ADR 0051 §4).
 *
 * Every field exists so the score can be taken apart: `metric` is the registry
 * id behind the reading, `raw` the value that metric produced in `unit`,
 * `baseline` the project norm it was compared with, `score` the 0-100 it
 * contributed and `weight` how much of the total it carried. `score` is null
 * for a factor that could not be measured; `note` says why.
 */
export interface SceneHealthFactor {
  id: string;
  metric: string;
  raw: number | null;
  baseline: number | null;
  score: number | null;
  weight: number;
  unit: string;
  note: string;
}

/** One scene's health score and the factors behind it (ADR 0051 §4). */
export interface SceneHealthScore {
  scene: string;
  /** 0-100 against the project's own preceding window; 50 is the project norm. */
  score: number | null;
  factors: SceneHealthFactor[];
  sampleSize: number;
  since: number;
  until: number;
}

/**
 * One step of a configured funnel (#78, ADR 0038). Steps are predicates over the
 * wide event table: `type` is required; `name` matches a gesture/interaction kind
 * or custom-event name; `mesh` restricts to one object. `label` is presentation-
 * only. The OSS dashboard authors none of this — steps are supplied by the caller
 * (CLI / hosted); authoring + persistence live in the hosted product.
 */
export interface FunnelStep {
  type: string;
  name?: string;
  mesh?: string;
  label?: string;
}

/** One row of a funnel result: the step index and how many sessions reached it (#78). */
export interface FunnelStepResult {
  step: number;
  sessions: number;
}

/**
 * One directed scene-to-scene retention link (#147): how many distinct sessions
 * made the consecutive transition `from → to`, derived from the observed order of
 * `scene_change` markers. This is the canned "level funnel" preset — a zero-config
 * complement to the caller-authored funnel (ADR 0038); no steps to author.
 */
export interface SceneRetentionLink {
  /** Scene the session moved *from* (the previous scene_change target). */
  from: string;
  /** Scene the session moved *to* (the next scene_change target). */
  to: string;
  /** Distinct sessions that made this consecutive transition. */
  sessions: number;
}

/**
 * One load-time band of the load→bounce funnel (#152): how many sessions loaded
 * within band `band` (0-based, ascending load time) and, of those, how many
 * **bounced** — produced no interaction (`pointer_*` / `mesh_interaction` /
 * `camera_gesture`) at/after their initial `asset_load`. The view derives the
 * bounce rate (`bounced / sessions`) and labels each band from its boundaries.
 */
export interface LoadBounceBand {
  band: number;
  sessions: number;
  bounced: number;
}

/**
 * One row of the variant → conversion leaderboard (#150): a single variant (a
 * `custom` event grouped by its `name`) with its view count, distinct sessions,
 * conversions to the chosen success event, mean dwell (ms) before the next
 * variant switch/conversion, and the derived conversion rate (`conversions /
 * sessions`, `0` when unviewed).
 */
export interface VariantLeaderboardRow {
  variant: string;
  views: number;
  sessions: number;
  conversions: number;
  avgDwellMs: number;
  conversionRate: number;
}

/** An occupied camera-position voxel (scene coverage / dead zones, #38). */
export interface CoverageVoxel {
  vx: number;
  vy: number;
  vz: number;
  count: number;
}

/**
 * One voxel of the spatial FPS heatmap (#145): `frame_perf` samples binned by their
 * captured camera position. `samples` is the sample count in the cell, `avgFps` its
 * mean FPS, and `minFps` its worst single sample — so the viewer can paint *where*
 * performance degrades in world space.
 */
export interface PerfHeatmapVoxel {
  vx: number;
  vy: number;
  vz: number;
  samples: number;
  avgFps: number;
  minFps: number;
}

/** One bucket of the camera-to-center distance histogram (zoom, #39). */
export interface CameraDistanceBucket {
  bucket: number;
  count: number;
}

/** Per-session navigation effort / friction summary (#40). */
export interface NavigationStat {
  session_id: string;
  segments: number;
  total_distance: number;
  active_segments: number;
  active_distance: number;
}

/**
 * One scene/area of the path-retrace / backtracking leaderboard (#153): how
 * often visitors re-walk a coarse grid cell, derived from the `camera_sample`
 * position stream. A high `backtrack_ratio` flags a confusing area — a dead end,
 * a missed cue, or an unclear puzzle — that's a candidate for signage / level fixes.
 */
export interface BacktrackRatioStat {
  /** Developer-assigned scene id the counts are pooled over. */
  scene: string;
  /** Distinct sessions that entered any cell in this scene. */
  sessions: number;
  /** Total coarse-grid cell entries (consecutive dwell samples collapsed). */
  entries: number;
  /** Entries into an already-visited cell — the re-walked-area signal. */
  revisits: number;
  /** `revisits / entries` in [0, 1); higher = more backtracking / confusion. */
  backtrack_ratio: number;
}

/**
 * Per-kind camera-navigation gesture summary from `camera_gesture` events
 * (ADR 0025): the orbit / pan / dolly / zoom / roll / fly / navigate breakdown
 * with per-kind counts and durations. Powers the navigation-style mix panel.
 */
export interface CameraGestureStat {
  /** Gesture class (`orbit` / `pan` / `dolly` / `zoom` / `roll` / `fly` / `navigate`). */
  kind: string;
  /** Number of gestures of this kind. */
  gestures: number;
  /** Total time spent in this gesture kind, in ms. */
  total_ms: number;
  /** Average gesture duration, in ms. */
  avg_ms: number;
  /** Longest single gesture, in ms. */
  max_ms: number;
}

/** One `(event_type, source)` row of the input-source breakdown (ADR 0011). */
export interface InteractionSource {
  event_type: string;
  source: string;
  count: number;
  sessions: number;
}

/**
 * Per-XR-session locomotion + comfort row (#148): the locomotion-style mix for
 * one session that used an XR input source, plus its wall-clock span so the
 * dashboard can correlate heavy locomotion (a motion-sickness risk) with early
 * exits. A teleport emits both a `fly` gesture and a `mesh_interaction
 * { kind: "teleport" }` (ADR 0025), so `fly_gestures` counts smooth + teleport
 * flies while `teleports` isolates the discrete jumps; smooth locomotion is
 * `fly_gestures - teleports`.
 */
export interface XrLocomotionStat {
  session_id: string;
  /** `camera_gesture { kind: "fly" }` count (smooth thumbstick + teleport flies). */
  fly_gestures: number;
  /** `camera_gesture { kind: "navigate" }` count (untyped user-bracketed moves). */
  navigate_gestures: number;
  /** `mesh_interaction { kind: "teleport" }` count (discrete viewpoint jumps). */
  teleports: number;
  /** Total time spent in fly + navigate gestures, in ms. */
  locomotion_ms: number;
  /** First event timestamp for the session (engine-formatted). */
  started_at: string;
  /** Last event timestamp for the session (engine-formatted). */
  ended_at: string;
}

/**
 * One session's guardian/boundary-contact rollup (#157, ADR 0048): how many
 * times the headset approached its play-space boundary and how long it spent in
 * the near-boundary zone. A room-scale comfort signal — no room geometry.
 */
export interface BoundaryContactStat {
  session_id: string;
  /** Number of near-boundary approaches (one `xr_boundary_proximity` event each). */
  contacts: number;
  /** Total time spent within the near-boundary zone across approaches, in ms. */
  near_ms: number;
}

/**
 * Per-XR-session tracking-quality row (#155, ADR 0048): how much of one XR
 * session ran with degraded / lost spatial tracking, split by hand vs.
 * controller, plus its wall-clock span so the dashboard can derive the degraded
 * share as `degraded_ms / (ended_at − started_at)`. Sourced from the session's
 * `capability_change { kind: "tracking" }` transitions (each carries the
 * completed degraded-episode length). Only sessions that reported a tracking
 * transition are returned.
 */
export interface TrackingQualityStat {
  session_id: string;
  /** Total degraded / lost-tracking time in the session, in ms (all sources). */
  degraded_ms: number;
  /** Degraded time attributed to hand tracking, in ms. */
  hand_degraded_ms: number;
  /** Degraded time attributed to controller (`xr-controller`) tracking, in ms. */
  controller_degraded_ms: number;
  /** Number of completed degraded episodes in the session. */
  degraded_episodes: number;
  /** First event timestamp for the session (engine-formatted). */
  started_at: string;
  /** Last event timestamp for the session (engine-formatted). */
  ended_at: string;
}

/** Input-source vocabulary for the pointer/world heatmap filter (ADR 0011). */
export type InputSource =
  "mouse" | "touch" | "stylus" | "pen" | "xr-controller" | "hand" | "gaze" | "transient" | "other";

export interface PerfSummary {
  samples: number;
  avg_fps: number;
  min_fps: number;
  p50_fps: number;
}

/**
 * Render-scale truth (#71, ADR 0021): the FPS headline paired with the
 * resolution the engine actually rendered at. `downscaled_share` is the fraction
 * of reported frames that rendered below native resolution (0..1).
 */
export interface RenderScaleTruth {
  samples: number;
  avg_fps: number;
  p50_fps: number;
  avg_render_scale: number;
  p50_render_scale: number;
  downscaled_samples: number;
  scale_samples: number;
  downscaled_share: number;
}

/** Per-session-then-aggregate FPS percentiles (ADR 0028 §1). */
export interface PerfDistribution {
  sessions: number;
  samples: number;
  p05_fps: number;
  p50_fps: number;
  p95_fps: number;
}

/** One bin of the per-session-median FPS histogram (ADR 0028 §1). */
export interface FpsHistogramBin {
  bucket: number;
  sessions: number;
}

/** Per-session-then-aggregate frame-time percentiles, in ms (ADR 0028 §1). */
export interface FrameTimePercentiles {
  sessions: number;
  samples: number;
  p50_ms: number;
  p95_ms: number;
}

/** Per-session-then-aggregate jank rate (ADR 0028 §1). */
export interface JankRate {
  sessions: number;
  total_long_frames: number;
  median_rate: number;
  worst_decile_rate: number;
}

/**
 * AR placement funnel (#156, ADR 0048). One bucket of the time-to-place
 * histogram: `bucket` is the lower edge in ms (bucket .. bucket + bucketMs),
 * `placements` is the count of `ar_placement` settles that landed in it.
 */
export interface ArPlacementTimeToPlaceBin {
  bucket: number;
  placements: number;
}

/**
 * AR placement funnel (#156, ADR 0048). One row of the re-placement
 * distribution: how many placement settles took exactly `attempts` tries.
 */
export interface ArPlacementAttemptsBin {
  attempts: number;
  placements: number;
}

/**
 * AR placement funnel (#156, ADR 0048). One coarse surface class the object was
 * placed on, with the placement count and the average final `scale`
 * (1 = authored real-world size).
 */
export interface ArPlacementSurfaceRow {
  surface: string;
  placements: number;
  avg_scale: number;
}

/**
 * Perf-correlated churn (#144): of the sessions that ended in range
 * (`sessions`), how many ended within the configured window after an FPS dip or
 * a `compile_stall` (`churn_sessions`), with the cause attributed. A session
 * whose window held both causes is counted in each cause column but only once in
 * `churn_sessions`, so the cause columns can sum to more than the total.
 */
export interface PerfChurn {
  sessions: number;
  churn_sessions: number;
  fps_churn_sessions: number;
  stall_churn_sessions: number;
}

/** FPS segmented by device class from `session_start.device` (ADR 0028 §2). */
export interface PerfByDevice {
  engine: string;
  is_mobile: string;
  renderer: string;
  /** Coarse browser family derived from the User-Agent at ingestion (ADR 0041). */
  browser: string;
  /** Coarse OS family derived from the User-Agent at ingestion (ADR 0041). */
  os: string;
  sessions: number;
  samples: number;
  p50_fps: number;
}

/** FPS segmented by scene, per-session-then-aggregate (ADR 0028 §1). */
export interface PerfByScene {
  scene_id: string;
  sessions: number;
  samples: number;
  p50_fps: number;
}

/** Per-session-then-aggregate GPU/memory footprint percentiles (ADR 0028 §1). */
export interface ResourcePercentiles {
  sessions: number;
  samples: number;
  p50_js_heap_bytes: number;
  p95_js_heap_bytes: number;
  p50_texture_bytes: number;
  p95_texture_bytes: number;
  p50_triangles: number;
  p95_triangles: number;
}

/** Stability-incident counts (context losses, compile stalls). */
export interface StabilityCounts {
  context_losses: number;
  compile_stalls: number;
  incidents: number;
}

/**
 * Opt-in engine-diagnostic counts (ADR 0021 part 2): one row per crossed
 * `(severity, category, backend)` cell with the rollup-aware incident total. The
 * dashboard folds these into the by-category, by-severity, and by-backend
 * breakdowns. `backend` is `""` when the connector didn't report one.
 */
export interface GraphicsDiagnosticCount {
  severity: string;
  category: string;
  backend: string;
  incidents: number;
}

/**
 * Always-on rendering-technology mix (ADR 0021 part 1): one row per crossed
 * `(api, backend, apiVersion, shadingLanguage)` cell with the session count. The
 * dashboard folds these into the by-api, by-backend, and by-shading-language
 * breakdowns. Each field is `""` when the connector didn't report one.
 */
export interface RenderingTechnologyCount {
  api: string;
  backend: string;
  apiVersion: string;
  shadingLanguage: string;
  sessions: number;
}

/** Coarse per-session descriptor (from the session's `session_start` event). */
export interface SessionMeta {
  sessionId: string;
  startedAt?: string;
  device?: {
    gpu?: string;
    renderer?: string;
    screen?: { width: number; height: number; dpr?: number };
    [key: string]: unknown;
  };
  scene?: {
    sceneId?: string;
    /** Coarse camera kind recorded at session start (mirrors the schema's `cameraKind`). */
    cameraType?: "arc-rotate" | "free" | "follow" | "static" | "other";
    [key: string]: unknown;
  };
  user?: Record<string, unknown>;
}

/** Coarse, non-identifying recency bucket for a live session (ADR 0032 §3a). */
export type ActivityLevel = "active" | "recent" | "idle";

/** A single non-identifying live roster entry (ADR 0032 §3a). */
export interface PresenceRosterItem {
  sessionId: string;
  sceneId: string;
  /** Server receive time of the session's first seen event (epoch ms). */
  startedAt: number;
  /** Server receive time of the session's most recent event (epoch ms). */
  lastSeen: number;
  /** Coarse recency bucket derived from `lastSeen`. */
  activity: ActivityLevel;
}

/** Aggregate live snapshot for a project, pushed over SSE (ADR 0032 §3). */
export interface PresenceSnapshot {
  /** Distinct live sessions within the window. */
  activeSessions: number;
  /** Distinct live visitors within the window. */
  activeVisitors: number;
  /** Non-identifying roster, most-recently-active first. */
  sessions: PresenceRosterItem[];
}

/** A short-lived live-stream auth token minted from a project API key (ADR 0032 §7). */
export interface LiveToken {
  token: string;
  /** Token expiry as epoch milliseconds. */
  expiresAt: number;
}

/**
 * A conditional subscription as the collector's read API returns it (#311,
 * ADR 0051 §6).
 *
 * Deliberately read-only in `@uptimizr/react`: OSS ships no authoring UI for
 * subscriptions (ADR 0038's stance on configuration that belongs in a file or a
 * CLI), so the panel shows what is standing and how it last went, and creation
 * happens through the API, `uptimizr subscriptions add` or an agent.
 *
 * A webhook target's `secret` is always the collector's mask, never the secret.
 */
export interface Subscription {
  id: string;
  projectId: string;
  name: string;
  /** Registry metric id the subscription watches. */
  metric: string;
  filters: { scene?: string };
  evaluate: { every: string; window: string; bucket?: "hour" | "day" };
  /** Closed union, discriminated on `kind` (see `@uptimizr/schema`). */
  predicate: { kind: string } & Record<string, unknown>;
  cooldown: string;
  delivery: ({ kind: string } & Record<string, unknown>)[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** ISO timestamp of the last firing, or `null` if it never has. */
  lastFiredAt: string | null;
  /** Bounded, redacted text of the last delivery failure, or `null`. */
  lastError: string | null;
  /** Consecutive delivery failures since the last success. */
  failures: number;
}

/** One recorded firing of a subscription (bounded to the last 100 per id). */
export interface SubscriptionEvent {
  id: string;
  subscriptionId: string;
  projectId: string;
  /** ISO timestamp of the firing. */
  at: string;
  payload: Record<string, unknown>;
}

/** Shared time-range + binning query parameters. */
export interface QueryParams {
  since?: number;
  until?: number;
  bins?: number;
  limit?: number;
  /** Scope an aggregate to a single session id. */
  session?: string;
  /** Restrict to one developer-assigned scene (ADR 0010). */
  scene?: string;
  /** Restrict a pointer/world heatmap to one input source (ADR 0011). */
  source?: InputSource;
  /** Restrict to one camera mode: viewer (orbit) or first-person (walkable) (ADR 0026). */
  cameraMode?: "viewer" | "first-person";
  /** World-heatmap voxel size in world units. */
  cellSize?: number;
  /**
   * World/gaze region drill-down (ADR 0040 §4): restrict a spatial heatmap to the
   * axis-aligned box `[minX, minY, minZ, maxX, maxY, maxZ]`. Serialized as a
   * comma list; omit for the whole scene.
   */
  region?: readonly [number, number, number, number, number, number];
  /** §7.8 position-aware flow: also group links by standpoint (camera-position) voxel. */
  groupByOrigin?: boolean;
  /** §7.8 position-aware flow: restrict to clicks made from one standpoint voxel `[vx, vy, vz]`. */
  originVoxel?: [number, number, number];
  /** Time-series bucket width in seconds. */
  interval?: number;
  /** Time-series: restrict the volume to a single event type. */
  type?: string;
  /** Camera-distance histogram: world-space center the distance is measured from. */
  centerX?: number;
  centerY?: number;
  centerZ?: number;
  /** Camera-distance histogram bucket width in world units. */
  bucketSize?: number;
  /** Navigation: minimum per-sample travel (world units) counted as active movement. */
  moveThreshold?: number;
  /** FPS histogram bin width (frames per second). */
  bucket?: number;
  /** AR placement time-to-place histogram bin width, in ms (#156, default 2000). */
  bucketMs?: number;
  /** Perf-churn (#144): correlation window before session end, in ms (default 30000). */
  windowMs?: number;
  /** Perf-churn (#144): a `frame_perf` sample below this FPS counts as a dip (default 30). */
  fpsThreshold?: number;
  /** Perf-churn (#144): a `compile_stall` of at least this many ms counts (default 100). */
  stallMs?: number;
  /** Funnel (#78): JSON-encoded array of step predicates; supply via {@link CollectorApi.funnel}. */
  steps?: string;
  /** Error heatmap (#154): narrow to engine diagnostics of this `graphics_diagnostic.severity`. */
  severity?: string;
  /** Error heatmap (#154): narrow to engine diagnostics of this `graphics_diagnostic.category`. */
  category?: string;
  /** Error heatmap (#154): narrow to JS errors of this `runtime_error.kind`. */
  errorKind?: string;
  /** Load→bounce funnel (#152): comma-separated ascending ms band boundaries; supply via {@link CollectorApi.loadBounce}. */
  bands?: string;
  /** Per-mesh UV heatmap (#149): the mesh whose texture space is binned (required for that endpoint). */
  mesh?: string;
  /**
   * Variant leaderboard (#150): JSON-encoded single {@link FunnelStep} predicate
   * selecting which events count as variant views (default `{ type: "custom" }`).
   */
  variant?: string;
  /**
   * Variant leaderboard (#150): JSON-encoded single {@link FunnelStep} predicate
   * for the "success" event used to compute conversion rate; omit for no conversion.
   */
  conversion?: string;
  /**
   * Query DSL (ADR 0051 §3): the whole `queryV1` document, URL-encoded, for the
   * GET form of `/api/v1/query`. The one parameter here that is not a filter —
   * it *is* the request. Supply it via {@link CollectorApi.query}.
   */
  q?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Numeric back-compatibility shim for aggregate columns.
 *
 * **The collector no longer needs this.** Since ADR 0051 §2 (#298) every store
 * coerces numeric columns at the point rows leave its driver, and every query
 * route serialises through the metric registry's row schema, so a numeric column
 * arrives here as a JSON number on DuckDB, ClickHouse, Postgres and SQL Server
 * alike. The old pitfall — "ClickHouse returns `count()` as `"42"`" — is gone.
 *
 * It is kept, in one documented place instead of ~165 unexplained casts, because
 * `@uptimizr/react` is published independently of the collector: a dashboard
 * (including the redistributable static export) can legitimately be pointed at
 * an **older** collector that still emits strings, and silently summing strings
 * there would be a worse failure than a redundant cast here. Call sites also use
 * it with `?? 0` to turn a `null` aggregate — SQL's answer for "no samples" —
 * into a chartable zero, which is a display decision, not a wire-format one.
 *
 * Semantics are exactly `Number(value)`; when the collector is current, every
 * call is already a no-op on a number. Drop this once the supported collector
 * range no longer includes a pre-#298 release.
 */
const num = (value: unknown): number => (typeof value === "number" ? value : Number(value));
/**
 * A nullable numeric cell (#307). A derived insight reports `null` for "not
 * defined for this data", which must survive the client rather than collapsing
 * to `0` — a score of 0 is the worst possible reading, and absence is not.
 */
const numOrNull = (value: unknown): number | null =>
  value == null ? null : Number.isFinite(Number(value)) ? Number(value) : null;

/** Options every read method of {@link CollectorApi} takes as its last argument. */
export interface ReadOptions {
  /**
   * Cancels the read. The call rejects with the signal's reason at once. The
   * HTTP request is cancelled too, unless another caller is still waiting for
   * the same one.
   */
  signal?: AbortSignal;
}

/**
 * One request that several callers can wait for. A caller that aborts stops
 * waiting at once, but the request itself is cancelled only when every caller
 * has aborted, so one panel can never cancel another panel's read.
 */
class SharedRequest<T> {
  private readonly controller = new AbortController();
  /** Callers that haven't aborted. One without a signal never leaves. */
  private waiting = 0;
  readonly result: Promise<T>;

  constructor(run: (signal: AbortSignal) => Promise<T>) {
    this.result = run(this.controller.signal);
    // Every caller may have left by the time it fails.
    this.result.catch(() => {});
  }

  /** Whether every caller aborted, so there is no result to join. */
  get cancelled(): boolean {
    return this.controller.signal.aborted;
  }

  join(signal?: AbortSignal): Promise<T> {
    this.waiting += 1;
    if (!signal) return this.result;
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        reject(signal.reason as Error);
        this.waiting -= 1;
        if (this.waiting === 0) this.controller.abort(signal.reason);
      };
      signal.addEventListener("abort", leave, { once: true });
      const done = () => signal.removeEventListener("abort", leave);
      this.result.then(done, done);
      this.result.then(resolve, reject);
    });
  }
}

/** Optional lifecycle hooks for {@link CollectorApi.liveSession}. */
export interface LiveSessionOptions {
  /**
   * Fired before each (re)connection so the consumer can clear connect-time backfill
   * state. Within a connection no event is delivered twice.
   */
  onReset?: () => void;
  /**
   * Fired whenever the connection lifecycle changes (status / gated / applied count).
   * The status is `idle` again once the session has ended.
   */
  onState?: (state: LiveSessionState) => void;
}

/**
 * What kind of client is calling, sent as `x-uptimizr-client` on every request.
 *
 * The collector's agent audit log (ADR 0051 §7) skips `"dashboard"` so an
 * agent's activity is not buried under a dashboard's panel refreshes; every
 * other value is recorded. It is a volume filter, not a security boundary —
 * anyone holding the key could send any value, and anyone holding the key can
 * already do everything the key allows.
 */
export type CollectorClientKind = "dashboard" | "assistant" | "agent";

/**
 * Thin, dependency-free client over the collector query API. Construct one per
 * `(baseUrl, apiKey)` pair; methods map one-to-one to query endpoints. Every
 * read takes {@link ReadOptions} last, whose `signal` cancels it.
 *
 * `client` identifies the caller to the collector's audit log and defaults to
 * `"dashboard"` — the UI case this class exists for. Agent-shaped callers (the
 * in-browser assistant) pass their own kind so their reads are audited.
 */
/** How long a fetched scene representation is reused (see `CollectorApi.sceneRepresentation`). */
const REPRESENTATION_TTL_MS = 60_000;
/**
 * How long "this scene has no representation" is reused before asking again. Well
 * above the interval of live refreshes, because each of them asks for every scene.
 */
const MISSING_REPRESENTATION_TTL_MS = 30_000;

export class CollectorApi {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly client: CollectorClientKind = "dashboard",
  ) {}

  /** Auth + client-identity headers sent on every request. */
  private headers(): Record<string, string> {
    return { "x-api-key": this.apiKey, "x-uptimizr-client": this.client };
  }

  /**
   * GETs in flight, by URL. Panels that refresh together ask for the same URL
   * at the same moment (every 3D panel lists the scenes, for one), so a request
   * that is already running is shared instead of sent again.
   */
  private readonly inFlight = new Map<string, SharedRequest<unknown>>();
  /** Scene representations by scene id, with when they were fetched (see {@link sceneRepresentation}). */
  private readonly representations = new Map<
    string,
    { at: number; request: SharedRequest<SceneRepresentation | null> }
  >();
  /** `ts` of the newest event {@link sessionEvents} returned, by session (see {@link liveSession}). */
  private readonly loadedUntil = new Map<string, number>();

  private async get<T>(
    path: string,
    params: QueryParams = {},
    { signal }: ReadOptions = {},
  ): Promise<T> {
    signal?.throwIfAborted();
    const url = new URL(path, ensureTrailingSlash(this.baseUrl));
    for (const [key, value] of Object.entries(params)) {
      if (value != null) url.searchParams.set(key, String(value));
    }
    const key = url.toString();
    const running = this.inFlight.get(key);
    // A caller that joins gets its own copy, so no caller can change what
    // another one reads.
    if (running && !running.cancelled) return structuredClone(await running.join(signal)) as T;
    const request = new SharedRequest<unknown>(async (requestSignal) => {
      const res = await fetch(url, {
        headers: this.headers(),
        cache: "no-store",
        signal: requestSignal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new ApiError(body || res.statusText, res.status);
      }
      return (await res.json()) as unknown;
    });
    this.inFlight.set(key, request);
    const forget = () => {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    };
    // Registered before any caller joins, so the entry is gone when they resume.
    request.result.then(forget, forget);
    return (await request.join(signal)) as T;
  }

  /**
   * Read-only passthrough for the in-browser analytics assistant (ADR 0050):
   * issue a raw `GET` against any documented query endpoint and return the
   * parsed JSON. It mirrors `@uptimizr/agent-core`'s `CollectorClient` contract
   * so the assistant reads through the **same** authenticated client the panels
   * use — one transport for the whole package, never a second one. The surface
   * stays read-only, aggregate, and project-scoped (ADR 0003 / ADR 0017).
   */
  read(path: string, params?: QueryParams, options?: ReadOptions): Promise<unknown> {
    return this.get<unknown>(path, params, options);
  }

  /**
   * The one non-GET transport in this client, used only by the metadata methods
   * below. A `204 No Content` (every successful delete) resolves to `null`
   * rather than failing to parse an empty body.
   */
  private async send<T>(
    method: "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = new URL(path, ensureTrailingSlash(this.baseUrl));
    const res = await fetch(url, {
      method,
      headers:
        body === undefined
          ? this.headers()
          : { ...this.headers(), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ApiError(text || res.statusText, res.status);
    }
    if (res.status === 204) return null as T;
    return (await res.json()) as T;
  }

  // --- Project metadata (#310, ADR 0051 §5) --------------------------------
  //
  // The only writes this client can make. They reach three endpoints —
  // annotations, glossary, saved analyses — and nothing else: no method here
  // can write, alter or delete an analytics event (ADR 0051 §9). Each write
  // needs an API key holding `annotate`, which {@link whoami} reports, and the
  // collector audits every one.

  /**
   * What the configured key is allowed to do. The assistant calls it once so it
   * offers its "Annotate this" / "Save this analysis" actions only when they
   * would actually work.
   */
  whoami(options?: ReadOptions): Promise<WhoAmI> {
    return this.get<WhoAmI>("api/v1/whoami", undefined, options);
  }

  /** The project's annotations, newest first; a range filter is an overlap test. */
  annotations(params?: QueryParams, options?: ReadOptions): Promise<AnnotationRow[]> {
    return this.get<AnnotationRow[]>("api/v1/annotations", params, options);
  }

  /** Leave a note. Requires an `annotate` key. */
  createAnnotation(annotation: AnnotationInput): Promise<AnnotationRow> {
    return this.send<AnnotationRow>("POST", "api/v1/annotations", annotation);
  }

  /** Remove a note. Requires an `annotate` key. */
  async deleteAnnotation(id: string): Promise<void> {
    await this.send<null>("DELETE", `api/v1/annotations/${encodeURIComponent(id)}`);
  }

  /** The project's glossary, ordered by term. */
  glossary(params?: QueryParams, options?: ReadOptions): Promise<GlossaryRow[]> {
    return this.get<GlossaryRow[]>("api/v1/glossary", params, options);
  }

  /** Define (or redefine) a term. Requires an `annotate` key. */
  defineTerm(term: string, meaning: string): Promise<GlossaryRow> {
    return this.send<GlossaryRow>("PUT", `api/v1/glossary/${encodeURIComponent(term)}`, {
      meaning,
    });
  }

  /** The project's saved analyses, newest first. */
  analyses(params?: QueryParams, options?: ReadOptions): Promise<SavedAnalysisRow[]> {
    return this.get<SavedAnalysisRow[]>("api/v1/analyses", params, options);
  }

  /** Save an analysis. Requires an `annotate` key. */
  saveAnalysis(analysis: SavedAnalysisInput): Promise<SavedAnalysisRow> {
    return this.send<SavedAnalysisRow>("POST", "api/v1/analyses", analysis);
  }

  // --- The query DSL and pinned panels (#315, ADR 0051 §3/§7) --------------

  /**
   * Run one `queryV1` document against `GET /api/v1/query`.
   *
   * The GET form — the whole document URL-encoded in `q` — rather than the POST
   * one, so a spec panel's data load is an ordinary cacheable read that goes
   * through this class's existing `get`, with its headers, its `no-store` and
   * its `ApiError`. The collector treats both forms identically.
   *
   * `format` defaults to `full` here rather than to the DSL's own `table`: a
   * panel renders rows, and the envelope's window/sample metadata is something
   * the host already knows from the filter bar. Pass `format` explicitly to
   * get an envelope instead.
   *
   * The result is `unknown` on purpose. One route can run any metric, so its
   * row shape is only known at request time — the registry's own `row` schema
   * is what describes it, and a caller that wants types reaches for the
   * metric-specific method beside this one.
   */
  query(query: QueryV1Input, options?: ReadOptions): Promise<unknown> {
    return this.get<unknown>(
      "api/v1/query",
      { q: JSON.stringify({ format: "full", ...query }) },
      options,
    );
  }

  /** The project's pinned panels, oldest first. A `query` key is enough. */
  panels(params?: QueryParams, options?: ReadOptions): Promise<PanelSpecRow[]> {
    return this.get<PanelSpecRow[]>("api/v1/panels", params, options);
  }

  /** Pin a panel to the project's dashboard. Requires an `annotate` key. */
  pinPanel(spec: PanelSpecV1Input): Promise<PanelSpecRow> {
    return this.send<PanelSpecRow>("POST", "api/v1/panels", spec);
  }

  /**
   * Replace a pinned panel's spec, keeping its id and its place in the grid.
   * Requires an `annotate` key.
   */
  updatePanel(id: string, spec: PanelSpecV1Input): Promise<PanelSpecRow> {
    return this.send<PanelSpecRow>("PUT", `api/v1/panels/${encodeURIComponent(id)}`, spec);
  }

  /** Unpin a panel. Requires an `annotate` key. */
  async unpinPanel(id: string): Promise<void> {
    await this.send<null>("DELETE", `api/v1/panels/${encodeURIComponent(id)}`);
  }

  sessions(params?: QueryParams, options?: ReadOptions): Promise<SessionSummary[]> {
    return this.get<SessionSummary[]>("api/v1/sessions", params, options).then((rows) =>
      rows.map((r) => ({ ...r, events: num(r.events) })),
    );
  }

  pointerHeatmap(params?: QueryParams, options?: ReadOptions): Promise<HeatmapBin[]> {
    return this.get<HeatmapBin[]>("api/v1/heatmaps/pointer", params, options);
  }

  /** Per-mesh texture-space (UV) heatmap (#149): requires a `mesh` param. */
  meshUvHeatmap(params?: QueryParams, options?: ReadOptions): Promise<HeatmapBin[]> {
    return this.get<HeatmapBin[]>("api/v1/heatmaps/mesh-uv", params, options);
  }

  cameraHeatmap(params?: QueryParams, options?: ReadOptions): Promise<DirectionBin[]> {
    return this.get<DirectionBin[]>("api/v1/heatmaps/camera", params, options);
  }

  /** 360° view-coverage histogram: sessions bucketed by how much of the object they saw (#146). */
  viewCoverageHistogram(params?: QueryParams, options?: ReadOptions): Promise<ViewCoverageBin[]> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/coverage/view-histogram",
      params,
      options,
    ).then((rows) =>
      rows.map((r) => ({ bucket: num(r.bucket ?? 0), sessions: num(r.sessions ?? 0) })),
    );
  }

  topMeshes(params?: QueryParams, options?: ReadOptions): Promise<MeshCount[]> {
    return this.get<MeshCount[]>("api/v1/meshes/top", params, options).then((rows) =>
      rows.map((r) => ({ ...r, count: num(r.count) })),
    );
  }

  /**
   * Blind-spot / never-noticed meshes (#143): per mesh, on-screen visibility time
   * cross-referenced against interaction + hover engagement. Ranked so the
   * most-seen-yet-least-touched objects come first — the inverse of the
   * most-interacted / part-popularity leaderboards.
   */
  meshBlindSpots(params?: QueryParams, options?: ReadOptions): Promise<MeshBlindSpot[]> {
    return this.get<Record<string, unknown>[]>("api/v1/meshes/blind-spots", params, options).then(
      (rows) =>
        rows.map((r) => ({
          mesh: String(r.mesh ?? ""),
          visible_ms: num(r.visible_ms ?? 0),
          vis_samples: num(r.vis_samples ?? 0),
          interactions: num(r.interactions ?? 0),
          hover_ms: num(r.hover_ms ?? 0),
          hover_episodes: num(r.hover_episodes ?? 0),
        })),
    );
  }

  /** Per-mesh interaction-kind breakdown (#72): how people act on each object. */
  meshKinds(params?: QueryParams, options?: ReadOptions): Promise<MeshInteractionKind[]> {
    return this.get<Record<string, unknown>[]>("api/v1/meshes/kinds", params, options).then(
      (rows) =>
        rows.map((r) => ({
          mesh: String(r.mesh ?? ""),
          kind: String(r.kind ?? ""),
          count: num(r.count ?? 0),
        })),
    );
  }

  /**
   * Reachability report (#151): per-mesh histogram of the standpoint→interaction
   * distance in `bucketSize`-wide world-unit bands, with each band's mean
   * distance. Far bands flag meshes/UI reached from an uncomfortable range.
   */
  reachability(params?: QueryParams, options?: ReadOptions): Promise<ReachabilityBin[]> {
    return this.get<Record<string, unknown>[]>("api/v1/meshes/reachability", params, options).then(
      (rows) =>
        rows.map((r) => ({
          mesh: String(r.mesh ?? ""),
          bucket: num(r.bucket ?? 0),
          count: num(r.count ?? 0),
          avg_distance: num(r.avg_distance ?? 0),
        })),
    );
  }

  /**
   * Per-mesh source split (#74): the most-interacted-mesh tally broken out by the
   * input source. Summing a mesh's rows gives its overall rank, so the leaderboard
   * reads both the ranking and the per-row breakdown from this one call.
   */
  topMeshesBySource(params?: QueryParams, options?: ReadOptions): Promise<MeshSourceCount[]> {
    return this.get<Record<string, unknown>[]>("api/v1/meshes/sources", params, options).then(
      (rows) =>
        rows.map((r) => ({
          mesh: String(r.mesh ?? ""),
          source: String(r.source ?? ""),
          count: num(r.count ?? 0),
        })),
    );
  }

  /**
   * Per-mesh interaction trend (#74): interaction counts bucketed into fixed
   * time windows, for the leaderboard's per-mesh sparkline and rising/falling
   * delta. Pass `interval` (seconds) to size the buckets.
   */
  topMeshesTrend(params?: QueryParams, options?: ReadOptions): Promise<MeshTrendPoint[]> {
    return this.get<Record<string, unknown>[]>("api/v1/meshes/trend", params, options).then(
      (rows) =>
        rows.map((r) => ({
          mesh: String(r.mesh ?? ""),
          bucket: num(r.bucket ?? 0),
          count: num(r.count ?? 0),
        })),
    );
  }

  /**
   * Most-used shortcuts / actions (#75): rank `input_action` events by their
   * app-level action label, split by source (keyboard / gamepad / …). Pairs with
   * {@link interactionsBySource} (the modality share) for the input panel.
   */
  topInputActions(params?: QueryParams, options?: ReadOptions): Promise<InputActionCount[]> {
    return this.get<Record<string, unknown>[]>("api/v1/input-actions/top", params, options).then(
      (rows) =>
        rows.map((r) => ({
          action: String(r.action ?? ""),
          source: String(r.source ?? ""),
          count: num(r.count ?? 0),
        })),
    );
  }

  perf(params?: QueryParams, options?: ReadOptions): Promise<PerfSummary> {
    // ClickHouse returns count()/aggregate columns as JSON strings (and NULL for
    // the fps stats when there are no samples). Coerce to numbers so the empty
    // guard (`samples === 0`) and number formatting behave correctly.
    // Every store returns the summary as a one-row result set (the route hands
    // the row array through verbatim), so unwrap the first row; a bare object
    // is accepted too for hosts that already flatten it.
    return this.get<Record<string, unknown> | Record<string, unknown>[]>(
      "api/v1/perf",
      params,
      options,
    ).then((raw) => {
      const row = (Array.isArray(raw) ? raw[0] : raw) ?? {};
      return {
        samples: num(row.samples ?? 0),
        avg_fps: num(row.avg_fps ?? 0),
        min_fps: num(row.min_fps ?? 0),
        p50_fps: num(row.p50_fps ?? 0),
      };
    });
  }

  /**
   * Render-scale truth (#71): FPS paired with the resolution the engine actually
   * rendered at. Derives `downscaled_share` from the two counts so the ratio is
   * exact regardless of how each engine returns its aggregates.
   */
  renderScale(params?: QueryParams, options?: ReadOptions): Promise<RenderScaleTruth> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/render-scale", params, options).then(
      (rows) => {
        const r = rows[0] ?? {};
        const downscaled = num(r.downscaled_samples ?? 0);
        const scaled = num(r.scale_samples ?? 0);
        return {
          samples: num(r.samples ?? 0),
          avg_fps: num(r.avg_fps ?? 0),
          p50_fps: num(r.p50_fps ?? 0),
          avg_render_scale: num(r.avg_render_scale ?? 0),
          p50_render_scale: num(r.p50_render_scale ?? 0),
          downscaled_samples: downscaled,
          scale_samples: scaled,
          downscaled_share: scaled > 0 ? downscaled / scaled : 0,
        };
      },
    );
  }

  /** Per-session FPS distribution: p05/p50/p95 summarized across sessions (#81). */
  perfDistribution(params?: QueryParams, options?: ReadOptions): Promise<PerfDistribution> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/distribution", params, options).then(
      (rows) => {
        const r = rows[0] ?? {};
        return {
          sessions: num(r.sessions ?? 0),
          samples: num(r.samples ?? 0),
          p05_fps: num(r.p05_fps ?? 0),
          p50_fps: num(r.p50_fps ?? 0),
          p95_fps: num(r.p95_fps ?? 0),
        };
      },
    );
  }

  /** Histogram of per-session median FPS, bucketed into `bucket`-wide bins (#81). */
  fpsHistogram(params?: QueryParams, options?: ReadOptions): Promise<FpsHistogramBin[]> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/fps-histogram", params, options).then(
      (rows) => rows.map((r) => ({ bucket: num(r.bucket ?? 0), sessions: num(r.sessions ?? 0) })),
    );
  }

  /**
   * AR placement time-to-place histogram (#156, ADR 0048): how long each
   * "view in your room" placement took to settle, bucketed into `bucketMs`-wide
   * bins (default 2000 ms).
   */
  arPlacementTimeToPlace(
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<ArPlacementTimeToPlaceBin[]> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/ar/placement/time-to-place",
      params,
      options,
    ).then((rows) =>
      rows.map((r) => ({
        bucket: num(r.bucket ?? 0),
        placements: num(r.placements ?? 0),
      })),
    );
  }

  /**
   * AR re-placement distribution (#156, ADR 0048): how many placement settles
   * took exactly `attempts` tries — the friction/hesitation signal.
   */
  arPlacementAttempts(
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<ArPlacementAttemptsBin[]> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/ar/placement/attempts",
      params,
      options,
    ).then((rows) =>
      rows.map((r) => ({
        attempts: num(r.attempts ?? 0),
        placements: num(r.placements ?? 0),
      })),
    );
  }

  /**
   * AR placement surface breakdown (#156, ADR 0048): coarse surface class
   * (floor/wall/table/ceiling/unknown) each object was placed on, with the
   * average final scale.
   */
  arPlacementSurfaces(
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<ArPlacementSurfaceRow[]> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/ar/placement/surfaces",
      params,
      options,
    ).then((rows) =>
      rows.map((r) => ({
        surface: String(r.surface ?? "unknown"),
        placements: num(r.placements ?? 0),
        avg_scale: num(r.avg_scale ?? 0),
      })),
    );
  }

  /** Per-session frame-time percentiles in ms: typical (p50) and worst (p95) (#81). */
  frameTimePercentiles(params?: QueryParams, options?: ReadOptions): Promise<FrameTimePercentiles> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/frame-time", params, options).then(
      (rows) => {
        const r = rows[0] ?? {};
        return {
          sessions: num(r.sessions ?? 0),
          samples: num(r.samples ?? 0),
          p50_ms: num(r.p50_ms ?? 0),
          p95_ms: num(r.p95_ms ?? 0),
        };
      },
    );
  }

  /** Per-session jank rate: median and worst-decile long-frames-per-window (#81). */
  jankRate(params?: QueryParams, options?: ReadOptions): Promise<JankRate> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/jank", params, options).then((rows) => {
      const r = rows[0] ?? {};
      return {
        sessions: num(r.sessions ?? 0),
        total_long_frames: num(r.total_long_frames ?? 0),
        median_rate: num(r.median_rate ?? 0),
        worst_decile_rate: num(r.worst_decile_rate ?? 0),
      };
    });
  }

  /** Perf-correlated churn: ended sessions that followed an FPS dip / compile stall (#144). */
  perfChurn(params?: QueryParams, options?: ReadOptions): Promise<PerfChurn> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/churn", params, options).then(
      (rows) => {
        const r = rows[0] ?? {};
        return {
          sessions: num(r.sessions ?? 0),
          churn_sessions: num(r.churn_sessions ?? 0),
          fps_churn_sessions: num(r.fps_churn_sessions ?? 0),
          stall_churn_sessions: num(r.stall_churn_sessions ?? 0),
        };
      },
    );
  }

  /** FPS segmented by device class (backend / mobile / GPU / browser / OS) (#82, #11). */
  perfByDevice(params?: QueryParams, options?: ReadOptions): Promise<PerfByDevice[]> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/by-device", params, options).then(
      (rows) =>
        rows.map((r) => ({
          engine: String(r.engine ?? ""),
          is_mobile: String(r.is_mobile ?? ""),
          renderer: String(r.renderer ?? ""),
          browser: String(r.browser ?? ""),
          os: String(r.os ?? ""),
          sessions: num(r.sessions ?? 0),
          samples: num(r.samples ?? 0),
          p50_fps: num(r.p50_fps ?? 0),
        })),
    );
  }

  /** FPS segmented by scene (#82). */
  perfByScene(params?: QueryParams, options?: ReadOptions): Promise<PerfByScene[]> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/by-scene", params, options).then(
      (rows) =>
        rows.map((r) => ({
          scene_id: String(r.scene_id ?? ""),
          sessions: num(r.sessions ?? 0),
          samples: num(r.samples ?? 0),
          p50_fps: num(r.p50_fps ?? 0),
        })),
    );
  }

  /** Per-session GPU/memory footprint percentiles (#83). */
  resourcePercentiles(params?: QueryParams, options?: ReadOptions): Promise<ResourcePercentiles> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/perf/resource-percentiles",
      params,
      options,
    ).then((rows) => {
      const r = rows[0] ?? {};
      return {
        sessions: num(r.sessions ?? 0),
        samples: num(r.samples ?? 0),
        p50_js_heap_bytes: num(r.p50_js_heap_bytes ?? 0),
        p95_js_heap_bytes: num(r.p95_js_heap_bytes ?? 0),
        p50_texture_bytes: num(r.p50_texture_bytes ?? 0),
        p95_texture_bytes: num(r.p95_texture_bytes ?? 0),
        p50_triangles: num(r.p50_triangles ?? 0),
        p95_triangles: num(r.p95_triangles ?? 0),
      };
    });
  }

  /** Stability-incident counts: context losses + compile stalls (#83). */
  stabilityCounts(params?: QueryParams, options?: ReadOptions): Promise<StabilityCounts> {
    return this.get<Record<string, unknown>[]>("api/v1/perf/stability", params, options).then(
      (rows) => {
        const r = rows[0] ?? {};
        return {
          context_losses: num(r.context_losses ?? 0),
          compile_stalls: num(r.compile_stalls ?? 0),
          incidents: num(r.incidents ?? 0),
        };
      },
    );
  }

  /**
   * Opt-in engine-diagnostic counts (#16, ADR 0021 part 2): `graphics_diagnostic`
   * incidents crossed by `(severity, category, backend)`, folding markers and
   * per-session rollups. Off by default, so an empty array is the clean case.
   */
  graphicsDiagnosticCounts(
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<GraphicsDiagnosticCount[]> {
    return this.get<Record<string, unknown>[]>("api/v1/graphics-diagnostics", params, options).then(
      (rows) =>
        rows.map((r) => ({
          severity: String(r.severity ?? ""),
          category: String(r.category ?? ""),
          backend: String(r.backend ?? ""),
          incidents: num(r.incidents ?? 0),
        })),
    );
  }

  /**
   * Always-on rendering-technology mix (#120, ADR 0021 part 1): `session_start`
   * counts crossed by `(api, backend, apiVersion, shadingLanguage)`. Always-on, so
   * a populated array is the common case.
   */
  /**
   * The project's conditional subscriptions (#311, ADR 0051 §6), oldest first.
   * A `query` key is enough — a subscription is project configuration, not a
   * credential, and any webhook secret is masked by the collector.
   */
  subscriptions(options?: ReadOptions): Promise<Subscription[]> {
    return this.get<Subscription[]>("api/v1/subscriptions", undefined, options);
  }

  /** One subscription's recent firings, newest first. */
  subscriptionEvents(
    id: string,
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<SubscriptionEvent[]> {
    return this.get<SubscriptionEvent[]>(
      `api/v1/subscriptions/${encodeURIComponent(id)}/events`,
      params,
      options,
    );
  }

  renderingTechnology(
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<RenderingTechnologyCount[]> {
    return this.get<Record<string, unknown>[]>("api/v1/rendering-technology", params, options).then(
      (rows) =>
        rows.map((r) => ({
          api: String(r.api ?? ""),
          backend: String(r.backend ?? ""),
          apiVersion: String(r.api_version ?? ""),
          shadingLanguage: String(r.shading_language ?? ""),
          sessions: num(r.sessions ?? 0),
        })),
    );
  }

  /** World-space (3D) pointer heatmap voxels. */
  worldHeatmap(params?: QueryParams, options?: ReadOptions): Promise<WorldHeatmapBin[]> {
    return this.get<WorldHeatmapBin[]>("api/v1/heatmaps/world", params, options).then((rows) =>
      rows.map((r) => ({
        vx: num(r.vx),
        vy: num(r.vy),
        vz: num(r.vz),
        count: num(r.count),
      })),
    );
  }

  /** World-space (3D) gaze heatmap voxels — camera-pose surface hits (ADR 0030). */
  gazeHeatmap(params?: QueryParams, options?: ReadOptions): Promise<WorldHeatmapBin[]> {
    return this.get<WorldHeatmapBin[]>("api/v1/heatmaps/gaze", params, options).then((rows) =>
      rows.map((r) => ({
        vx: num(r.vx),
        vy: num(r.vy),
        vz: num(r.vz),
        count: num(r.count),
      })),
    );
  }

  /**
   * Spatial error heatmap (#154): voxel-binned world `position` of positioned
   * `runtime_error` + `graphics_diagnostic` events — *where* in the scene things
   * break. Optional `severity`/`category` narrow to engine diagnostics; `errorKind`
   * narrows to JS errors. Reuses the world-heatmap voxel shape.
   */
  errorHeatmap(params?: QueryParams, options?: ReadOptions): Promise<WorldHeatmapBin[]> {
    return this.get<WorldHeatmapBin[]>("api/v1/heatmaps/errors", params, options).then((rows) =>
      rows.map((r) => ({
        vx: num(r.vx),
        vy: num(r.vy),
        vz: num(r.vz),
        count: num(r.count),
      })),
    );
  }

  /**
   * Guardian/boundary-touch heatmap (#157, ADR 0048): voxel-binned world
   * `position` of `xr_boundary_proximity` events — *where* the headset neared its
   * play-space boundary. Computed on-device; the boundary polygon/room geometry
   * are never captured. Reuses the world-heatmap voxel shape.
   */
  boundaryHeatmap(params?: QueryParams, options?: ReadOptions): Promise<WorldHeatmapBin[]> {
    return this.get<WorldHeatmapBin[]>("api/v1/heatmaps/boundary", params, options).then((rows) =>
      rows.map((r) => ({
        vx: num(r.vx),
        vy: num(r.vy),
        vz: num(r.vz),
        count: num(r.count),
      })),
    );
  }

  /** Boundary-touch heatmap totals (ADR 0040 §3): the sibling of {@link worldHeatmapStats}. */
  boundaryHeatmapStats(params?: QueryParams, options?: ReadOptions): Promise<SpatialStats> {
    return this.get<Record<string, unknown>>(
      "api/v1/heatmaps/boundary/stats",
      params,
      options,
    ).then((r) => ({
      cellSize: num(r.cellSize ?? 0),
      cells: num(r.cells ?? 0),
      hits: num(r.hits ?? 0),
    }));
  }

  /**
   * World heatmap totals (ADR 0040 §3): the true occupied-cell and hit counts
   * behind the truncated voxel list, plus the effective `cellSize`. Pair with
   * {@link worldHeatmap} to label coverage and "showing top N of M cells".
   */
  worldHeatmapStats(params?: QueryParams, options?: ReadOptions): Promise<SpatialStats> {
    return this.get<Record<string, unknown>>("api/v1/heatmaps/world/stats", params, options).then(
      (r) => ({
        cellSize: num(r.cellSize ?? 0),
        cells: num(r.cells ?? 0),
        hits: num(r.hits ?? 0),
      }),
    );
  }

  /** Gaze heatmap totals (ADR 0040 §3): the gaze sibling of {@link worldHeatmapStats}. */
  gazeHeatmapStats(params?: QueryParams, options?: ReadOptions): Promise<SpatialStats> {
    return this.get<Record<string, unknown>>("api/v1/heatmaps/gaze/stats", params, options).then(
      (r) => ({
        cellSize: num(r.cellSize ?? 0),
        cells: num(r.cells ?? 0),
        hits: num(r.hits ?? 0),
      }),
    );
  }

  /** Top-down floor-plan camera-position heatmap: where visitors stand (ADR 0026). */
  cameraPositionHeatmap(params?: QueryParams, options?: ReadOptions): Promise<PositionBin[]> {
    return this.get<Record<string, unknown>[]>("api/v1/heatmaps/position", params, options).then(
      (rows) =>
        rows.map((r) => ({
          gx: num(r.gx),
          gz: num(r.gz),
          avg_y: num(r.avg_y ?? 0),
          count: num(r.count ?? 0),
        })),
    );
  }

  /** One session's ordered walked path: camera positions, oldest first (ADR 0026). */
  sessionTrajectory(
    id: string,
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<TrajectoryPoint[]> {
    return this.get<Record<string, unknown>[]>(
      `api/v1/sessions/${encodeURIComponent(id)}/trajectory`,
      params,
      options,
    ).then((rows) =>
      rows.map((r) => ({
        ts: num(r.ts),
        x: num(r.x),
        y: num(r.y),
        z: num(r.z),
      })),
    );
  }

  /**
   * Aggregate desire lines (#73, ADR 0037): every session's camera path, binned
   * onto the ground grid and ordered, keyed by session. Overlay one low-opacity
   * poly-line per session so the common routes self-reinforce into desire lines.
   */
  aggregatePaths(params?: QueryParams, options?: ReadOptions): Promise<AggregateTrajectoryPoint[]> {
    return this.get<Record<string, unknown>[]>("api/v1/paths", params, options).then((rows) =>
      rows.map((r) => ({
        session_id: String(r.session_id ?? ""),
        ts: num(r.ts),
        gx: num(r.gx),
        gz: num(r.gz),
      })),
    );
  }

  /** View-gated click rays: camera-origin → hit, per voxel and clicked mesh. */
  clickRays(params?: QueryParams, options?: ReadOptions): Promise<ClickRay[]> {
    return this.get<Record<string, unknown>[]>("api/v1/heatmaps/click-rays", params, options).then(
      (rows) =>
        rows.map((r): ClickRay => ({
          camVoxel: [num(r.cam_vx), num(r.cam_vy), num(r.cam_vz)],
          origin: [num(r.origin_x), num(r.origin_y), num(r.origin_z)],
          hitVoxel: [num(r.hit_vx), num(r.hit_vy), num(r.hit_vz)],
          hit: [num(r.hit_x), num(r.hit_y), num(r.hit_z)],
          mesh: String(r.mesh ?? ""),
          count: num(r.count),
        })),
    );
  }

  /**
   * Aggregate gaze→mesh flow links for no-timeline directional analysis (§7.5).
   * In position-aware mode (§7.8) each link also carries its standpoint voxel.
   */
  flowHeatmap(params?: QueryParams, options?: ReadOptions): Promise<FlowLink[]> {
    return this.get<Record<string, unknown>[]>("api/v1/heatmaps/flow", params, options).then(
      (rows) =>
        rows.map((r) => {
          const link: FlowLink = {
            azimuth_bin: num(r.azimuth_bin),
            elevation_bin: num(r.elevation_bin),
            mesh: String(r.mesh ?? ""),
            count: num(r.count),
          };
          if (r.origin_vx != null) {
            link.originVoxel = [num(r.origin_vx), num(r.origin_vy), num(r.origin_vz)];
            link.origin = [num(r.origin_x), num(r.origin_y), num(r.origin_z)];
          }
          return link;
        }),
    );
  }

  /** Distinct scenes (+ activity) for the scene selector (ADR 0010). */
  scenes(params?: QueryParams, options?: ReadOptions): Promise<SceneInfo[]> {
    return this.get<SceneInfo[]>("api/v1/scenes", params, options).then((rows) =>
      rows.map((r) => ({ ...r, events: num(r.events) })),
    );
  }

  /** Event-volume time-series, bucketed by interval (the 4th dimension). */
  timeseries(params?: QueryParams, options?: ReadOptions): Promise<TimeseriesBucket[]> {
    return this.get<Record<string, unknown>[]>("api/v1/timeseries", params, options).then((rows) =>
      rows.map((r) => ({
        bucket: num(r.bucket),
        events: num(r.events ?? 0),
        avg_fps: num(r.avg_fps ?? 0),
      })),
    );
  }

  /** Per-event-type counts over the active range (powers the health panel). */
  eventCounts(params?: QueryParams, options?: ReadOptions): Promise<EventTypeCount[]> {
    return this.get<Record<string, unknown>[]>("api/v1/event-counts", params, options).then(
      (rows) => rows.map((r) => ({ event_type: String(r.event_type), count: num(r.count ?? 0) })),
    );
  }

  // --- significance / scene health (#307) ---

  /**
   * Scene health scores, least healthy first (ADR 0051 §4).
   *
   * Derived rather than aggregated: the collector reads one bucket series per
   * factor and computes the score in TypeScript, so the rows are the same on
   * every store. Omit `scene` to score the busiest scenes in the range.
   */
  sceneHealth(params?: QueryParams, options?: ReadOptions): Promise<SceneHealthScore[]> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/insights/scene-health",
      params,
      options,
    ).then((rows) =>
      rows.map((r) => ({
        scene: String(r.scene ?? ""),
        score: numOrNull(r.score),
        factors: Array.isArray(r.factors)
          ? (r.factors as Record<string, unknown>[]).map((f) => ({
              id: String(f.id ?? ""),
              metric: String(f.metric ?? ""),
              raw: numOrNull(f.raw),
              baseline: numOrNull(f.baseline),
              score: numOrNull(f.score),
              weight: num(f.weight ?? 0),
              unit: String(f.unit ?? ""),
              note: String(f.note ?? ""),
            }))
          : [],
        sampleSize: num(r.sampleSize ?? 0),
        since: num(r.since ?? 0),
        until: num(r.until ?? 0),
      })),
    );
  }

  /**
   * Ordered, per-session conversion funnel (#78, ADR 0038). `steps` is the funnel
   * definition (2–20 predicates); a session reaches step N iff it matched step N's
   * predicate at or after the time it first reached step N−1. Returns one row per
   * step with the surviving session count. Authoring lives in the hosted product —
   * here the caller supplies the steps.
   */
  funnel(
    steps: FunnelStep[],
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<FunnelStepResult[]> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/funnel",
      {
        ...params,
        steps: JSON.stringify(steps),
      },
      options,
    ).then((rows) => rows.map((r) => ({ step: num(r.step), sessions: num(r.sessions ?? 0) })));
  }

  /**
   * Canned scene/level retention funnel (#147). Session counts flowing scene →
   * scene in observed order, built directly from `scene_change` markers — no
   * steps to author (the zero-config complement to {@link CollectorApi.funnel}).
   * Each row is a consecutive transition `from → to` weighted by distinct
   * sessions, busiest first. `limit` caps the number of links.
   */
  sceneRetention(params?: QueryParams, options?: ReadOptions): Promise<SceneRetentionLink[]> {
    return this.get<Record<string, unknown>[]>("api/v1/scene-retention", params, options).then(
      (rows) =>
        rows.map((r) => ({
          from: String(r.from_scene ?? ""),
          to: String(r.to_scene ?? ""),
          sessions: num(r.sessions ?? 0),
        })),
    );
  }

  /**
   * Load → bounce/abandon funnel (#152): sessions bucketed by initial-load band,
   * with the count that bounced (no interaction at/after load) per band. `bands`
   * is an ascending list of ms boundaries; omit it to use the collector default.
   * The consumer derives the bounce rate and attaches band labels.
   */
  loadBounce(
    params?: Omit<QueryParams, "bands"> & { bands?: number[] },
    options?: ReadOptions,
  ): Promise<LoadBounceBand[]> {
    const { bands, ...rest } = params ?? {};
    return this.get<Record<string, unknown>[]>(
      "api/v1/load-bounce",
      {
        ...rest,
        ...(bands != null && bands.length > 0 ? { bands: bands.join(",") } : {}),
      },
      options,
    ).then((rows) =>
      rows.map((r) => ({
        band: num(r.band ?? 0),
        sessions: num(r.sessions ?? 0),
        bounced: num(r.bounced ?? 0),
      })),
    );
  }

  /**
   * Variant → conversion leaderboard (#150). Ranks variants — `custom` events
   * grouped by their `name` — by view count, and reports distinct sessions, mean
   * dwell before the next variant switch/conversion, and (when `conversion` is
   * supplied) the conversion rate to that success event. `variant` selects which
   * events count as views (default `{ type: "custom" }`); both predicates reuse
   * the funnel-step shape (ADR 0038). Read-only; the caller supplies the events.
   */
  variantLeaderboard(
    opts: { variant?: FunnelStep; conversion?: FunnelStep } = {},
    params?: QueryParams,
    options?: ReadOptions,
  ): Promise<VariantLeaderboardRow[]> {
    return this.get<Record<string, unknown>[]>(
      "api/v1/variant-leaderboard",
      {
        ...params,
        variant: opts.variant ? JSON.stringify(opts.variant) : undefined,
        conversion: opts.conversion ? JSON.stringify(opts.conversion) : undefined,
      },
      options,
    ).then((rows) =>
      rows.map((r) => {
        const sessions = num(r.sessions ?? 0);
        const conversions = num(r.conversions ?? 0);
        return {
          variant: String(r.variant),
          views: num(r.views ?? 0),
          sessions,
          conversions,
          avgDwellMs: num(r.avg_dwell_ms ?? 0),
          conversionRate: sessions > 0 ? conversions / sessions : 0,
        };
      }),
    );
  }

  /** Occupied camera-position voxels for scene coverage / dead-zone analysis (#38). */
  coverage(params?: QueryParams, options?: ReadOptions): Promise<CoverageVoxel[]> {
    return this.get<Record<string, unknown>[]>("api/v1/coverage", params, options).then((rows) =>
      rows.map((r) => ({
        vx: num(r.vx),
        vy: num(r.vy),
        vz: num(r.vz),
        count: num(r.count ?? 0),
      })),
    );
  }

  /** Spatial FPS heatmap voxels — where FPS is bad in world space (#145). */
  perfHeatmap(params?: QueryParams, options?: ReadOptions): Promise<PerfHeatmapVoxel[]> {
    return this.get<Record<string, unknown>[]>("api/v1/heatmaps/perf", params, options).then(
      (rows) =>
        rows.map((r) => ({
          vx: num(r.vx),
          vy: num(r.vy),
          vz: num(r.vz),
          samples: num(r.samples ?? 0),
          avgFps: num(r.avg_fps ?? 0),
          minFps: num(r.min_fps ?? 0),
        })),
    );
  }

  /** Camera-to-center distance histogram for zoom / distance distribution (#39). */
  cameraDistance(params?: QueryParams, options?: ReadOptions): Promise<CameraDistanceBucket[]> {
    return this.get<Record<string, unknown>[]>("api/v1/camera/distance", params, options).then(
      (rows) => rows.map((r) => ({ bucket: num(r.bucket), count: num(r.count ?? 0) })),
    );
  }

  /** Per-session navigation effort / friction (#40). */
  navigation(params?: QueryParams, options?: ReadOptions): Promise<NavigationStat[]> {
    return this.get<Record<string, unknown>[]>("api/v1/navigation", params, options).then((rows) =>
      rows.map((r) => ({
        session_id: String(r.session_id ?? ""),
        segments: num(r.segments ?? 0),
        total_distance: num(r.total_distance ?? 0),
        active_segments: num(r.active_segments ?? 0),
        active_distance: num(r.active_distance ?? 0),
      })),
    );
  }

  /**
   * Path-retrace / backtracking ratio (#153): a per-scene leaderboard of how
   * often visitors re-walk a coarse grid cell, derived from the `camera_sample`
   * position stream. Drives the backtracking-hotspots panel.
   */
  backtrackRatio(params?: QueryParams, options?: ReadOptions): Promise<BacktrackRatioStat[]> {
    return this.get<Record<string, unknown>[]>("api/v1/backtrack", params, options).then((rows) =>
      rows.map((r) => ({
        scene: String(r.scene ?? ""),
        sessions: num(r.sessions ?? 0),
        entries: num(r.entries ?? 0),
        revisits: num(r.revisits ?? 0),
        backtrack_ratio: num(r.backtrack_ratio ?? 0),
      })),
    );
  }

  /**
   * Per-kind camera-navigation gesture breakdown from `camera_gesture` events
   * (ADR 0025): orbit / pan / dolly / zoom / roll / fly / navigate, each with a
   * count and duration stats. Drives the navigation-style mix panel.
   */
  cameraGestures(params?: QueryParams, options?: ReadOptions): Promise<CameraGestureStat[]> {
    return this.get<Record<string, unknown>[]>("api/v1/camera-gestures", params, options).then(
      (rows) =>
        rows.map((r) => ({
          kind: String(r.kind ?? ""),
          gestures: num(r.gestures ?? 0),
          total_ms: num(r.total_ms ?? 0),
          avg_ms: num(r.avg_ms ?? 0),
          max_ms: num(r.max_ms ?? 0),
        })),
    );
  }

  /** Input-source breakdown: per `(event_type, source)` interaction counts (ADR 0011). */
  interactionsBySource(params?: QueryParams, options?: ReadOptions): Promise<InteractionSource[]> {
    return this.get<Record<string, unknown>[]>("api/v1/interactions/sources", params, options).then(
      (rows) =>
        rows.map((r) => ({
          event_type: String(r.event_type ?? ""),
          source: String(r.source ?? ""),
          count: num(r.count ?? 0),
          sessions: num(r.sessions ?? 0),
        })),
    );
  }

  /**
   * XR locomotion & comfort (#148): per XR session, its locomotion-style mix
   * (fly / navigate / teleport counts + duration) and wall-clock span. Drives the
   * VR comfort & locomotion panel.
   */
  xrLocomotion(params?: QueryParams, options?: ReadOptions): Promise<XrLocomotionStat[]> {
    return this.get<Record<string, unknown>[]>("api/v1/xr/locomotion", params, options).then(
      (rows) =>
        rows.map((r) => ({
          session_id: String(r.session_id ?? ""),
          fly_gestures: num(r.fly_gestures ?? 0),
          navigate_gestures: num(r.navigate_gestures ?? 0),
          teleports: num(r.teleports ?? 0),
          locomotion_ms: num(r.locomotion_ms ?? 0),
          started_at: String(r.started_at ?? ""),
          ended_at: String(r.ended_at ?? ""),
        })),
    );
  }

  /**
   * Guardian/boundary contacts (#157, ADR 0048): per XR session, how many times
   * the headset approached its play-space boundary and the total near-boundary
   * time. A room-scale comfort signal beside the VR locomotion panel.
   */
  boundaryContacts(params?: QueryParams, options?: ReadOptions): Promise<BoundaryContactStat[]> {
    return this.get<Record<string, unknown>[]>("api/v1/xr/boundary-contacts", params, options).then(
      (rows) =>
        rows.map((r) => ({
          session_id: String(r.session_id ?? ""),
          contacts: num(r.contacts ?? 0),
          near_ms: num(r.near_ms ?? 0),
        })),
    );
  }

  /**
   * XR tracking quality (#155, ADR 0048): per XR session that reported a tracking
   * transition, its degraded / lost-tracking time split by hand vs. controller
   * and wall-clock span. Drives the tracking-quality timeline panel.
   */
  trackingQuality(params?: QueryParams, options?: ReadOptions): Promise<TrackingQualityStat[]> {
    return this.get<Record<string, unknown>[]>("api/v1/xr/tracking", params, options).then((rows) =>
      rows.map((r) => ({
        session_id: String(r.session_id ?? ""),
        degraded_ms: num(r.degraded_ms ?? 0),
        hand_degraded_ms: num(r.hand_degraded_ms ?? 0),
        controller_degraded_ms: num(r.controller_degraded_ms ?? 0),
        degraded_episodes: num(r.degraded_episodes ?? 0),
        started_at: String(r.started_at ?? ""),
        ended_at: String(r.ended_at ?? ""),
      })),
    );
  }

  /** Coarse descriptor for a single session (device/scene/user). */
  sessionMeta(id: string, options?: ReadOptions): Promise<SessionMeta> {
    return this.get<SessionMeta>(
      `api/v1/sessions/${encodeURIComponent(id)}/meta`,
      undefined,
      options,
    );
  }

  /**
   * Registered proxy geometry for a scene (ADR 0014), or `null` when the scene
   * has never been registered. Powers the 3D heatmap backdrop.
   *
   * Cached per scene: a representation changes only when the scene registers a
   * new proxy, but every 3D panel asks for every scene's on each refresh (every
   * 5 s while data is live). A found representation is reused for
   * {@link REPRESENTATION_TTL_MS}, a missing one for
   * {@link MISSING_REPRESENTATION_TTL_MS}, so a scene that registers late still
   * shows up soon. A failed request is not cached.
   */
  async sceneRepresentation(
    sceneId: string,
    { signal }: ReadOptions = {},
  ): Promise<SceneRepresentation | null> {
    signal?.throwIfAborted();
    const now = Date.now();
    const cached = this.representations.get(sceneId);
    if (cached && !cached.request.cancelled) {
      const value = await cached.request.join(signal).catch(() => undefined);
      signal?.throwIfAborted();
      if (value !== undefined) {
        const ttl = value ? REPRESENTATION_TTL_MS : MISSING_REPRESENTATION_TTL_MS;
        // Each caller gets its own copy, as with a shared request.
        if (now - cached.at < ttl) return structuredClone(value);
      }
    }
    const request = new SharedRequest(async (requestSignal) => {
      try {
        return await this.get<SceneRepresentation>(
          `api/v1/scenes/${encodeURIComponent(sceneId)}/representation`,
          undefined,
          { signal: requestSignal },
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    });
    const entry = { at: now, request };
    this.representations.set(sceneId, entry);
    request.result.catch(() => {
      if (this.representations.get(sceneId) === entry) this.representations.delete(sceneId);
    });
    return structuredClone(await request.join(signal));
  }

  /**
   * A scene's declared regions (ADR 0051 §2), or `[]` when it has none — "this
   * scene has no regions" is a normal answer, not a 404. Feeds the 3D panels'
   * hover labels, which name the region a voxel falls in alongside the nearest
   * proxy mesh.
   */
  async sceneRegions(sceneId: string, options?: ReadOptions): Promise<SceneRegionInfo[]> {
    try {
      return await this.get<SceneRegionInfo[]>(
        `api/v1/scenes/${encodeURIComponent(sceneId)}/regions`,
        undefined,
        options,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return [];
      throw err;
    }
  }

  /**
   * Exchange the project API key for a short-lived live token (ADR 0032 §7).
   * `EventSource` cannot send headers, so the live SSE endpoints authenticate
   * with this token as a `?token=` query param instead of the API key.
   */
  async liveToken(): Promise<LiveToken> {
    const url = new URL("api/v1/live/token", ensureTrailingSlash(this.baseUrl));
    const res = await fetch(url, {
      method: "POST",
      headers: this.headers(),
      cache: "no-store",
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new ApiError(body || res.statusText, res.status);
    }
    return (await res.json()) as LiveToken;
  }

  /** SSE URL for the aggregate presence roster (ADR 0032 §3). */
  livePresenceUrl(token: string): string {
    const url = new URL("api/v1/live/presence", ensureTrailingSlash(this.baseUrl));
    url.searchParams.set("token", token);
    return url.toString();
  }

  /**
   * SSE URL for the project event firehose (ADR 0032 §3). `types` optionally
   * restricts the stream to a comma-separated event-type allow-list.
   */
  liveStreamUrl(token: string, types?: readonly string[]): string {
    const url = new URL("api/v1/live/stream", ensureTrailingSlash(this.baseUrl));
    url.searchParams.set("token", token);
    if (types && types.length > 0) url.searchParams.set("types", types.join(","));
    return url.toString();
  }

  /** SSE URL for a single session's live-follow tail (ADR 0032 §3, gated by retention). */
  liveSessionUrl(token: string, sessionId: string): string {
    const url = new URL(
      `api/v1/live/sessions/${encodeURIComponent(sessionId)}`,
      ensureTrailingSlash(this.baseUrl),
    );
    url.searchParams.set("token", token);
    return url.toString();
  }

  /**
   * The session's ordered raw event stream (ADR 0015) — the replay backfill.
   * Fetches the collector's replay endpoint (`GET api/v1/sessions/:id/events`)
   * with the project key, validates the payload, and returns events sorted by
   * `ts`, ready for a `ReplayPlayer`.
   *
   * This is the data seam the Session Replay panel backfills through, so the
   * panel never touches the transport itself: an OSS client fetches with the
   * key (below); a host client can implement it however its own auth works
   * (e.g. cookie-authed reads with `baseUrl`/`apiKey` left empty).
   *
   * The replay client is imported lazily so the core entry stays free of the
   * schema/zod validation graph until a consumer actually replays a session.
   */
  async sessionEvents(sessionId: string, { signal }: ReadOptions = {}): Promise<AnyEvent[]> {
    const { fetchSessionEvents } = await import("@uptimizr/replay");
    signal?.throwIfAborted();
    const events = await fetchSessionEvents({
      endpoint: this.baseUrl,
      apiKey: this.apiKey,
      sessionId,
      ...(signal ? { fetchImpl: (input, init) => fetch(input, { ...init, signal }) } : {}),
    }).catch((err: unknown) => {
      // The replay client reports an aborted download as a network error.
      signal?.throwIfAborted();
      throw err;
    });
    this.loadedUntil.set(sessionId, events.at(-1)?.ts ?? -Infinity);
    return events;
  }

  /**
   * Follow a single session's live event tail (ADR 0032 §3, §4) as a
   * subscription, mirroring `PanelLive.subscribe`: each event is delivered to
   * `handler` and the returned function tears the connection down.
   *
   * This is the transport seam the Session Replay panel tails through, so the
   * panel never constructs an `EventSource`/URL+token itself — each CollectorApi
   * implementation owns its own connection details (a host can add cookies /
   * `withCredentials`, which a bare URL can't express). `options.onReset` fires
   * before each (re)connection so the consumer can clear connect-time backfill;
   * `options.onState` surfaces the lifecycle, including the retention `gated`
   * 403 that stops the reconnect loop.
   *
   * A connection starts with the collector's recent events of the session. When
   * those don't reach back to what this client has already delivered or returned
   * from {@link sessionEvents}, it starts with the whole session instead, so that
   * nothing is missing. Events the schema doesn't know are skipped. The connection
   * closes when the session has ended.
   *
   * Like {@link sessionEvents}, the replay package is imported lazily.
   */
  liveSession(
    sessionId: string,
    handler: (event: LiveEvent) => void,
    options?: LiveSessionOptions,
  ): () => void {
    if (!this.apiKey || !this.baseUrl || !sessionId) {
      options?.onState?.({ status: "idle", gated: false, count: 0 });
      return () => {};
    }

    options?.onState?.({ status: "connecting", gated: false, count: 0 });
    options?.onReset?.();
    options?.onState?.({ status: "connecting", gated: false, count: 0 });

    let stopped = false;
    let stop: (() => void) | undefined;
    import("./liveSession").then(
      ({ followLiveSession }) => {
        if (stopped) return;
        stop = followLiveSession(
          {
            endpoint: this.baseUrl,
            apiKey: this.apiKey,
            sessionId,
            loadedUntil: this.loadedUntil.get(sessionId) ?? Infinity,
            liveToken: () => this.liveToken(),
            liveSessionUrl: (token) => this.liveSessionUrl(token, sessionId),
          },
          handler,
          options,
        );
      },
      (err: unknown) => {
        if (stopped) return;
        console.error("[uptimizr] could not load the live session client:", err);
        options?.onState?.({ status: "idle", gated: false, count: 0 });
      },
    );
    return () => {
      stopped = true;
      stop?.();
    };
  }
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}
