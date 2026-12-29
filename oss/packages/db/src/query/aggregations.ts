/**
 * Dialect-agnostic analytics aggregations (ADR 0020).
 *
 * Each builder describes an aggregation once and renders it through a
 * {@link Dialect}, returning a {@link QuerySpec}. ClickHouse-specific syntax is
 * confined to the dialect; the query *logic* lives here and is shared by every
 * engine (DuckDB for OSS, single-tenant ClickHouse for the scale tier).
 *
 * Invariant: no multi-tenant concepts here. Filtering is by `project_id` and the
 * optional scene/source/session dimensions only.
 *
 * Every builder tags its `QuerySpec` with the registry `metric` id it computes
 * (ADR 0051 §1). That tag is what lets each store's query runner apply numeric
 * coercion at the single point rows leave the driver (`query/coerce.ts`) without
 * the store call sites having to name the metric. The tag and the registry's
 * `builder` field are two halves of one mapping — `src/__tests__/registry.test.ts`
 * fails if they disagree, so a new aggregation still is not done until it has a
 * registry entry.
 */

import { defaultLimit } from "@uptimizr/metrics";
import {
  ParamBag,
  cameraModeClause,
  dayRangeClause,
  meshClause,
  rangeClause,
  regionClause,
  sceneClause,
  sessionClause,
  sourceClause,
  type Dialect,
} from "./dialect.js";
import type {
  QuerySpec,
  CameraModeOptions,
  CustomEventVocabularyOptions,
  ErrorHeatmapOptions,
  FunnelOptions,
  FunnelStepInput,
  LoadBounceFunnelOptions,
  VariantLeaderboardOptions,
  MeshOptions,
  RangeOptions,
  RegionOptions,
  SceneOptions,
  SceneRetentionOptions,
  SessionOptions,
  SourceOptions,
  TimeseriesOptions,
  WorldAabb,
} from "./types.js";

/** World/gaze voxel coordinates derive from the raycast `hit_point` vector. */
const HIT_POINT_COLS = { x: "hit_point[1]", y: "hit_point[2]", z: "hit_point[3]" } as const;
/** Floor-plan cells derive from the camera `position` vector (Y is height). */
const POSITION_COLS = { x: "position[1]", y: "position[2]", z: "position[3]" } as const;

/**
 * Bounds-driven default voxel size (ADR 0040 §1). Picks a `cellSize` so the
 * longest axis of `bounds` spans roughly `targetCells` cells, keeping spatial
 * resolution proportional to scene extent instead of a fixed world-unit default
 * that dissolves large scenes into a few coarse blocks. Returns `null` for a
 * missing or degenerate (zero/negative longest-axis) box so the caller can fall
 * back to its fixed default.
 */
export function defaultCellSizeForBounds(
  bounds: WorldAabb | null | undefined,
  targetCells = 64,
): number | null {
  if (bounds == null) return null;
  const [minX, minY, minZ, maxX, maxY, maxZ] = bounds;
  const longest = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  if (!Number.isFinite(longest) || longest <= 0 || targetCells <= 0) return null;
  return longest / targetCells;
}

/** List sessions for a project with event counts and time bounds. */
export function buildListSessions(
  projectId: string,
  opts: RangeOptions & CameraModeOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("list_sessions"));
  return {
    query: `
      SELECT
        session_id,
        ${d.anyValue("visitor_id")} AS visitor_id,
        count(*) AS events,
        min(ts) AS started_at,
        max(ts) AS ended_at
      FROM events
      WHERE project_id = ${pid}${range}${cameraMode}
      GROUP BY session_id
      ORDER BY started_at DESC
      LIMIT ${limit}
    `,
    metric: "list_sessions",
    query_params: bag.values,
  };
}

/**
 * 2D pointer heatmap: bin normalized screen positions into a `bins x bins` grid.
 * Covers `pointer_move` and `pointer_click`.
 */
export function buildPointerHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    SessionOptions &
    CameraModeOptions & { bins?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const bins = bag.add("bins", "u32", opts.bins ?? 50);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  return {
    query: `
      SELECT
        floor(screen[1] * ${bins}) AS gx,
        floor(screen[2] * ${bins}) AS gy,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type IN ('pointer_move', 'pointer_click')
        AND ${d.arrayLength("screen")} = 2${range}${scene}${source}${session}${cameraMode}
      GROUP BY gx, gy
      ORDER BY count DESC
    `,
    metric: "pointer_heatmap",
    query_params: bag.values,
  };
}

/**
 * Per-mesh texture-space (UV) heatmap (#149): bin the `uv` texture coordinates of
 * interaction events (`pointer_click`, `mesh_interaction`, `hover_dwell`) on one
 * mesh into a `bins x bins` grid over the object's own `[0, 1]` UV space. This is
 * the surface-attention companion to the world-space voxel heatmap — "which part
 * of the product model gets attention", independent of where the object sits in
 * the scene. `uv` rides in the JSON `payload` (no promoted column), so it is read
 * with the dialect's `jsonFloat`. The promoted `mesh` column already coalesces a
 * pointer hit's `hitMesh` with an interaction's `mesh`, so one filter spans all
 * three event types. Output matches {@link buildPointerHeatmap}'s `HeatmapBinRow`
 * (`gx`, `gy`, `count`) so it reuses the 2D heatmap renderer.
 */
export function buildMeshUvHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    SessionOptions &
    MeshOptions & { bins?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const bins = bag.add("bins", "u32", opts.bins ?? 50);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const mesh = meshClause(bag, opts);
  const u = d.jsonFloat("payload", "uv", "0");
  const v = d.jsonFloat("payload", "uv", "1");
  return {
    query: `
      SELECT gx, gy, count(*) AS count
      FROM (
        SELECT
          floor(${u} * ${bins}) AS gx,
          floor(${v} * ${bins}) AS gy
        FROM events
        WHERE project_id = ${pid}
          AND event_type IN ('pointer_click', 'mesh_interaction', 'hover_dwell')
          AND ${u} IS NOT NULL
          AND ${v} IS NOT NULL${range}${scene}${source}${session}${mesh}
      ) AS uv_hits
      GROUP BY gx, gy
      ORDER BY count DESC
    `,
    metric: "mesh_uv_heatmap",
    query_params: bag.values,
  };
}

/**
 * World-space (3D) pointer heatmap: voxel-bin the raycast hit points of pointer
 * events into a uniform grid of `cellSize`-sized cubes. Results are capped to the
 * busiest `limit` voxels.
 */
export function buildWorldHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    RegionOptions &
    CameraModeOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 0.5);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const region = regionClause(bag, opts, HIT_POINT_COLS);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("world_heatmap"));
  return {
    query: `
      SELECT
        floor(hit_point[1] / ${cellSize}) AS vx,
        floor(hit_point[2] / ${cellSize}) AS vy,
        floor(hit_point[3] / ${cellSize}) AS vz,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type IN ('pointer_move', 'pointer_click')
        AND ${d.arrayLength("hit_point")} = 3${range}${scene}${source}${cameraMode}${region}
      GROUP BY vx, vy, vz
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "world_heatmap",
    query_params: bag.values,
  };
}

/**
 * Scene-wide totals for the world (pointer) heatmap (ADR 0040 §3): the true count
 * of occupied voxels and total hits, computed with no `LIMIT` so the viewer can
 * report "showing top N of M cells" and reason about cold spots/coverage. Shares
 * every filter (including {@link RegionOptions.region}) with {@link buildWorldHeatmap}.
 * Uses a grouped sub-select so the dialect needs no `COUNT(DISTINCT tuple)`.
 */
export function buildWorldHeatmapStats(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    RegionOptions &
    CameraModeOptions & { cellSize?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 0.5);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const region = regionClause(bag, opts, HIT_POINT_COLS);
  return {
    query: `
      SELECT count(*) AS cells, coalesce(sum(c), 0) AS hits
      FROM (
        SELECT
          floor(hit_point[1] / ${cellSize}) AS vx,
          floor(hit_point[2] / ${cellSize}) AS vy,
          floor(hit_point[3] / ${cellSize}) AS vz,
          count(*) AS c
        FROM events
        WHERE project_id = ${pid}
          AND event_type IN ('pointer_move', 'pointer_click')
          AND ${d.arrayLength("hit_point")} = 3${range}${scene}${source}${cameraMode}${region}
        GROUP BY vx, vy, vz
      ) t
    `,
    metric: "world_heatmap_stats",
    query_params: bag.values,
  };
}

/**
 * World-space (3D) gaze heatmap (ADR 0030): voxel-bin the camera-pose gaze
 * surface hits (`camera_sample.hitPoint`) into the same uniform grid as the
 * pointer world heatmap. This is the "what did people actually look at" map — it
 * lands on real geometry and serves orbit/viewer, first-person, and XR scenes
 * alike. Distinct from the click-driven world heatmap (looked-at vs clicked) and
 * from the abstract direction sphere (surface vs angle). Results are capped to
 * the busiest `limit` voxels; an optional `session` scopes it to one visit
 * (ADR 0010 §1a). Gaze has no pointer input-source, so there is no `source` filter.
 */
export function buildGazeHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions &
    RegionOptions &
    CameraModeOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 0.5);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const region = regionClause(bag, opts, HIT_POINT_COLS);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("gaze_heatmap"));
  return {
    query: `
      SELECT
        floor(hit_point[1] / ${cellSize}) AS vx,
        floor(hit_point[2] / ${cellSize}) AS vy,
        floor(hit_point[3] / ${cellSize}) AS vz,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'camera_sample'
        AND ${d.arrayLength("hit_point")} = 3${range}${scene}${session}${cameraMode}${region}
      GROUP BY vx, vy, vz
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "gaze_heatmap",
    query_params: bag.values,
  };
}

/**
 * Scene-wide totals for the gaze heatmap (ADR 0040 §3): the true occupied-voxel
 * and hit counts behind the truncated top-N gaze voxels, with no `LIMIT`. Shares
 * every filter (including {@link RegionOptions.region}) with {@link buildGazeHeatmap}.
 */
export function buildGazeHeatmapStats(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions &
    RegionOptions &
    CameraModeOptions & { cellSize?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 0.5);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const region = regionClause(bag, opts, HIT_POINT_COLS);
  return {
    query: `
      SELECT count(*) AS cells, coalesce(sum(c), 0) AS hits
      FROM (
        SELECT
          floor(hit_point[1] / ${cellSize}) AS vx,
          floor(hit_point[2] / ${cellSize}) AS vy,
          floor(hit_point[3] / ${cellSize}) AS vz,
          count(*) AS c
        FROM events
        WHERE project_id = ${pid}
          AND event_type = 'camera_sample'
          AND ${d.arrayLength("hit_point")} = 3${range}${scene}${session}${cameraMode}${region}
        GROUP BY vx, vy, vz
      ) t
    `,
    metric: "gaze_heatmap_stats",
    query_params: bag.values,
  };
}

/**
 * View-direction heatmap: bin camera forward vectors by spherical angles.
 * `azimuth = atan2(z, x)`, `elevation = asin(y / |v|)`, each bucketed into `bins`.
 */
export function buildCameraDirectionHeatmap(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & CameraModeOptions & { bins?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const bins = bag.add("bins", "u32", opts.bins ?? 36);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  return {
    query: `
      SELECT
        floor((atan2(direction[3], direction[1]) + pi()) / (2 * pi()) * ${bins}) AS azimuth_bin,
        floor((asin(direction[2] / greatest(${d.vectorNorm("direction")}, 1e-6)) + pi() / 2) / pi() * ${bins}) AS elevation_bin,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'camera_sample'
        AND ${d.arrayLength("direction")} = 3${range}${scene}${session}${cameraMode}
      GROUP BY azimuth_bin, elevation_bin
      ORDER BY count DESC
    `,
    metric: "camera_heatmap",
    query_params: bag.values,
  };
}

/**
 * 360° view-coverage histogram (#146): how much of a 3D object each session
 * actually looked at, bucketed across sessions. Each session's `camera_sample`
 * `direction` samples are binned into the **same** azimuth/elevation grid as the
 * view-direction dome ({@link buildCameraDirectionHeatmap}); the fraction of the
 * `bins × bins` cells a session visited is its coverage score (0–100%). Sessions
 * are then grouped into four coverage buckets — `0` (0–25%), `25` (25–50%), `50`
 * (50–75%), `75` (75–100%) — answering "how many visitors saw <25% of the
 * product". A single integer `bin_id = azimuth_bin * bins + elevation_bin` keeps
 * the distinct-cell count cross-dialect (no `COUNT(DISTINCT a, b)`), and
 * `least(floor(pct / 25), 3)` folds a full-coverage (100%) session into the top
 * bucket instead of a spurious fifth `100` bucket. Purely derived from the
 * existing `camera_sample` stream — no schema change.
 */
export function buildViewCoverageHistogram(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & CameraModeOptions & { bins?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const bins = bag.add("bins", "u32", opts.bins ?? 36);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  return {
    query: `
      SELECT
        least(floor(coverage_pct / 25), 3) * 25 AS bucket,
        count(*) AS sessions
      FROM (
        SELECT
          session_id,
          count(DISTINCT bin_id) * 100.0 / (${bins} * ${bins}) AS coverage_pct
        FROM (
          SELECT
            session_id,
            floor((atan2(direction[3], direction[1]) + pi()) / (2 * pi()) * ${bins}) * ${bins}
              + floor((asin(direction[2] / greatest(${d.vectorNorm("direction")}, 1e-6)) + pi() / 2) / pi() * ${bins}) AS bin_id
          FROM events
          WHERE project_id = ${pid}
            AND event_type = 'camera_sample'
            AND ${d.arrayLength("direction")} = 3${range}${scene}${session}${cameraMode}
        ) binned
        GROUP BY session_id
      ) per_session
      GROUP BY bucket
      ORDER BY bucket ASC
    `,
    metric: "view_coverage_histogram",
    query_params: bag.values,
  };
}

/**
 * Top-down "floor plan" camera-position heatmap (ADR 0026): bin `camera_sample`
 * world positions onto the X/Z ground plane in `cellSize`-sized cells, tracking the
 * mean height per cell. For first-person (`cameraType: "free"`) sessions this is
 * the "where do visitors walk / dwell" map; capped to the busiest `limit` cells.
 */
export function buildCameraPositionHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions &
    RegionOptions &
    CameraModeOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 1);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const region = regionClause(bag, opts, POSITION_COLS);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("position_heatmap"));
  return {
    query: `
      SELECT
        floor(position[1] / ${cellSize}) AS gx,
        floor(position[3] / ${cellSize}) AS gz,
        avg(position[2]) AS avg_y,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'camera_sample'
        AND ${d.arrayLength("position")} = 3${range}${scene}${session}${cameraMode}${region}
      GROUP BY gx, gz
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "position_heatmap",
    query_params: bag.values,
  };
}

/**
 * A single session's walked path (ADR 0026): the ordered `camera_sample` world
 * positions for one session, oldest first. Drives the dashboard's trajectory view
 * (a poly-line over the floor plan). Capped to `limit` points.
 */
export function buildSessionTrajectory(
  projectId: string,
  opts: RangeOptions & SceneOptions & { session: string; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const session = bag.add("session", "string", opts.session);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("session_trajectory"));
  return {
    query: `
      SELECT
        ${d.epochMs("ts")} AS ts,
        position[1] AS x,
        position[2] AS y,
        position[3] AS z
      FROM events
      WHERE project_id = ${pid}
        AND session_id = ${session}
        AND event_type = 'camera_sample'
        AND ${d.arrayLength("position")} = 3${range}${scene}
      ORDER BY ts ASC, ${d.storedOrder("single")}
      LIMIT ${limit}
    `,
    metric: "session_trajectory",
    query_params: bag.values,
  };
}

/**
 * Aggregate desire lines (#73): the *crowd* analog of a single session's
 * trajectory. Every session's `camera_sample` path is binned onto the X/Z ground
 * grid (`cellSize` world units) and returned as ordered points keyed by
 * `session_id`, oldest first. Overlaying many low-opacity poly-lines lets the
 * common routes self-reinforce into "desire lines" — the paths visitors actually
 * walk, vs. the ones the level designer intended (ADR 0037).
 *
 * Binning in SQL caps cardinality and removes sub-cell jitter; the consumer
 * dedupes consecutive identical cells and draws one poly-line per session. The
 * row cap (`limit`) is a volume guard for busy projects.
 *
 * `region` clips each path to the box, like every other spatial builder: a
 * sample is kept when its position lies inside (all three axes, inclusive), and
 * a session that never enters contributes nothing. A path that leaves and comes
 * back keeps both visits as rows of the same session with a jump in `ts` between
 * them, so a consumer that draws lines must break at the jump instead of joining
 * the exit to the re-entry.
 */
export function buildAggregateTrajectories(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    CameraModeOptions &
    RegionOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const region = regionClause(bag, opts, POSITION_COLS);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 1);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("aggregate_paths"));
  return {
    query: `
      SELECT
        session_id,
        ${d.epochMs("ts")} AS ts,
        floor(position[1] / ${cellSize}) AS gx,
        floor(position[3] / ${cellSize}) AS gz
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'camera_sample'
        AND ${d.arrayLength("position")} = 3${range}${scene}${cameraMode}${region}
      ORDER BY session_id ASC, ts ASC, ${d.storedOrder("single")}
      LIMIT ${limit}
    `,
    metric: "aggregate_paths",
    query_params: bag.values,
  };
}

/**
 * Click ↔ gaze correlation: aggregate each `pointer_click` into a ray from an
 * origin voxel to a hit voxel, where the voxel size matches the world heatmap so
 * origins and hits share the same grid.
 *
 * Origin selection (ADR 0011 — source-agnostic): pose-enabled sources (XR
 * controllers, hands, gaze) carry their own world-space pointing ray, so when a
 * click has a `ray.origin` we use it verbatim — the controller/hand/gaze is the
 * true pointing origin, not the headset/camera. Flat pointers (mouse, touch,
 * stylus) have no native ray; when the ASOF-joined `camera_sample` carries the
 * projection intrinsics (`fov`/`aspect`/`near`, #22, ADR 0043) we unproject the
 * click's normalized `screen[x, y]` onto the camera **near plane** and use that
 * point as the origin, so flat-pointer rays fan out across the near plane the way
 * the clicks were actually made. The near-plane basis assumes the canonical
 * world-up `(0, 1, 0)` and no camera roll (true for mouse/touch); a degenerate
 * look-straight-up/down view (or any missing/zero intrinsic, e.g. legacy data)
 * falls back to the nearest preceding `camera_sample` **position** — the
 * historical view-gated behavior. The camera join is therefore a LEFT join so
 * pose clicks survive even in sessions that never emit a `camera_sample`; rows
 * with neither a ray, a reconstructable near-plane point, nor a camera origin are
 * dropped.
 */
export function buildClickGazeRay(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    SessionOptions & {
      cellSize?: number;
      limit?: number;
    },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 0.5);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        floor(j.ox / ${cellSize}) AS cam_vx,
        floor(j.oy / ${cellSize}) AS cam_vy,
        floor(j.oz / ${cellSize}) AS cam_vz,
        avg(j.ox) AS origin_x,
        avg(j.oy) AS origin_y,
        avg(j.oz) AS origin_z,
        floor(j.hx / ${cellSize}) AS hit_vx,
        floor(j.hy / ${cellSize}) AS hit_vy,
        floor(j.hz / ${cellSize}) AS hit_vz,
        avg(j.hx) AS hit_x,
        avg(j.hy) AS hit_y,
        avg(j.hz) AS hit_z,
        j.mesh AS mesh,
        count(*) AS count
      FROM (
        SELECT
          ja.hx AS hx, ja.hy AS hy, ja.hz AS hz, ja.mesh AS mesh,
          CASE
            WHEN ja.has_ray = 1 THEN ja.rox
            WHEN ja.recon = 1 THEN ja.px + ja.dx * ja.near / ja.dlen
              + (ja.dz / ja.hlen) * ja.off_r
              + (-(ja.dx * ja.dy) / (ja.dlen * ja.hlen)) * ja.off_u
            WHEN ja.cam_present = 1 THEN ja.px
          END AS ox,
          CASE
            WHEN ja.has_ray = 1 THEN ja.roy
            WHEN ja.recon = 1 THEN ja.py + ja.dy * ja.near / ja.dlen
              + (ja.hlen / ja.dlen) * ja.off_u
            WHEN ja.cam_present = 1 THEN ja.py
          END AS oy,
          CASE
            WHEN ja.has_ray = 1 THEN ja.roz
            WHEN ja.recon = 1 THEN ja.pz + ja.dz * ja.near / ja.dlen
              + (-(ja.dx) / ja.hlen) * ja.off_r
              + (-(ja.dy * ja.dz) / (ja.dlen * ja.hlen)) * ja.off_u
            WHEN ja.cam_present = 1 THEN ja.pz
          END AS oz
        FROM (
          SELECT
            c.hx AS hx, c.hy AS hy, c.hz AS hz, c.mesh AS mesh,
            c.has_ray AS has_ray, c.rox AS rox, c.roy AS roy, c.roz AS roz,
            m.cam_present AS cam_present,
            m.px AS px, m.py AS py, m.pz AS pz,
            m.dx AS dx, m.dy AS dy, m.dz AS dz, m.cam_near AS near,
            sqrt(m.dx * m.dx + m.dy * m.dy + m.dz * m.dz) AS dlen,
            sqrt(m.dx * m.dx + m.dz * m.dz) AS hlen,
            (2 * c.sx - 1) * m.cam_near * tan(m.cam_fov / 2) * m.cam_aspect AS off_r,
            (1 - 2 * c.sy) * m.cam_near * tan(m.cam_fov / 2) AS off_u,
            CASE WHEN c.has_ray = 0 AND c.has_screen = 1
              AND m.cam_fov > 0 AND m.cam_aspect > 0 AND m.cam_near > 0
              AND sqrt(m.dx * m.dx + m.dz * m.dz)
                  > 1e-6 * sqrt(m.dx * m.dx + m.dy * m.dy + m.dz * m.dz)
              THEN 1 ELSE 0 END AS recon
          FROM (
            SELECT session_id, ts,
              hit_point[1] AS hx, hit_point[2] AS hy, hit_point[3] AS hz, mesh,
              CASE WHEN ${d.arrayLength("ray_origin")} = 3 THEN 1 ELSE 0 END AS has_ray,
              ray_origin[1] AS rox, ray_origin[2] AS roy, ray_origin[3] AS roz,
              CASE WHEN ${d.arrayLength("screen")} = 2 THEN 1 ELSE 0 END AS has_screen,
              screen[1] AS sx, screen[2] AS sy
            FROM events
            WHERE project_id = ${pid}
              AND event_type = 'pointer_click'
              AND ${d.arrayLength("hit_point")} = 3${range}${scene}${source}${session}
          ) AS c
          ${d.asofJoin({
            kind: "left",
            right: `(
            SELECT session_id, ts, 1 AS cam_present,
              position[1] AS px, position[2] AS py, position[3] AS pz,
              direction[1] AS dx, direction[2] AS dy, direction[3] AS dz,
              fov AS cam_fov, aspect AS cam_aspect, near AS cam_near
            FROM events
            WHERE project_id = ${pid}
              AND event_type = 'camera_sample'
              AND ${d.arrayLength("position")} = 3${range}${scene}${session}
          )`,
            alias: "m",
            keys: [["c.session_id", "session_id"]],
            leftTs: "c.ts",
            op: ">=",
            rightTs: "ts",
          })}
        ) AS ja
      ) AS j
      WHERE j.ox IS NOT NULL
      GROUP BY cam_vx, cam_vy, cam_vz, hit_vx, hit_vy, hit_vz, mesh
      ORDER BY count DESC
      LIMIT ${bag.add("limit", "u32", opts.limit ?? defaultLimit("click_rays"))}
    `,
    metric: "click_rays",
    query_params: bag.values,
  };
}

/**
 * Aggregate gaze→mesh flow links: ASOF-join each `pointer_click` to the nearest
 * preceding `camera_sample` in the same session, then group by
 * `(direction-bin, mesh)`. Each row is one weighted link from a direction bin to
 * a clicked mesh.
 *
 * Position-aware mode (design §7.8): when `groupByOrigin` is set or an
 * `originVoxel` filter is given, the click-time camera **position** is restored
 * as a source dimension — rows additionally carry the standpoint voxel
 * (`origin_v*`) and its averaged world point (`origin_*`). The standpoint origin
 * prefers the click's own ray origin for pose sources (ADR 0011), falling back
 * to the joined `camera_sample` position. Omitting both options reproduces the
 * §7.5 direction-only links unchanged.
 */
export function buildFlowHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions &
    CameraModeOptions & {
      bins?: number;
      limit?: number;
      /** Standpoint voxel edge (world units) for position-aware mode (§7.8). */
      cellSize?: number;
      /** Group links by standpoint voxel in addition to direction + mesh (§7.8). */
      groupByOrigin?: boolean;
      /** Restrict to clicks whose standpoint falls in this voxel (§7.8). */
      originVoxel?: readonly [number, number, number];
    },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const bins = bag.add("bins", "u32", opts.bins ?? 24);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("flow_links"));

  // §7.8 is opt-in: only restructure the query when a position dimension is asked
  // for, so the default §7.5 flow renders byte-for-byte as before.
  const positionAware = opts.groupByOrigin === true || opts.originVoxel != null;
  if (!positionAware) {
    return {
      query: `
      SELECT
        floor((atan2(m.dz, m.dx) + pi()) / (2 * pi()) * ${bins}) AS azimuth_bin,
        floor((asin(m.dy / greatest(sqrt(m.dx * m.dx + m.dy * m.dy + m.dz * m.dz), 1e-6)) + pi() / 2) / pi() * ${bins}) AS elevation_bin,
        c.mesh AS mesh,
        count(*) AS count
      FROM (
        SELECT session_id, ts, mesh
        FROM events
        WHERE project_id = ${pid}
          AND event_type = 'pointer_click'
          AND mesh != ''${range}${scene}${session}${cameraMode}
      ) AS c
      ${d.asofJoin({
        kind: "inner",
        right: `(
        SELECT session_id, ts, direction[1] AS dx, direction[2] AS dy, direction[3] AS dz
        FROM events
        WHERE project_id = ${pid}
          AND event_type = 'camera_sample'
          AND ${d.arrayLength("direction")} = 3${range}${scene}${session}${cameraMode}
      )`,
        alias: "m",
        keys: [["c.session_id", "session_id"]],
        leftTs: "c.ts",
        op: ">=",
        rightTs: "ts",
      })}
      GROUP BY azimuth_bin, elevation_bin, mesh
      ORDER BY count DESC
      LIMIT ${limit}
    `,
      metric: "flow_links",
      query_params: bag.values,
    };
  }

  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 0.5);
  let originFilter = "";
  if (opts.originVoxel != null) {
    const ovx = bag.add("originVx", "f64", opts.originVoxel[0]);
    const ovy = bag.add("originVy", "f64", opts.originVoxel[1]);
    const ovz = bag.add("originVz", "f64", opts.originVoxel[2]);
    originFilter = `
      WHERE floor(j.ox / ${cellSize}) = ${ovx}
        AND floor(j.oy / ${cellSize}) = ${ovy}
        AND floor(j.oz / ${cellSize}) = ${ovz}`;
  }
  return {
    query: `
      SELECT
        floor((atan2(j.dz, j.dx) + pi()) / (2 * pi()) * ${bins}) AS azimuth_bin,
        floor((asin(j.dy / greatest(sqrt(j.dx * j.dx + j.dy * j.dy + j.dz * j.dz), 1e-6)) + pi() / 2) / pi() * ${bins}) AS elevation_bin,
        floor(j.ox / ${cellSize}) AS origin_vx,
        floor(j.oy / ${cellSize}) AS origin_vy,
        floor(j.oz / ${cellSize}) AS origin_vz,
        avg(j.ox) AS origin_x,
        avg(j.oy) AS origin_y,
        avg(j.oz) AS origin_z,
        j.mesh AS mesh,
        count(*) AS count
      FROM (
        SELECT
          c.mesh AS mesh,
          m.dx AS dx, m.dy AS dy, m.dz AS dz,
          CASE WHEN c.has_ray = 1 THEN c.rox ELSE m.px END AS ox,
          CASE WHEN c.has_ray = 1 THEN c.roy ELSE m.py END AS oy,
          CASE WHEN c.has_ray = 1 THEN c.roz ELSE m.pz END AS oz
        FROM (
          SELECT session_id, ts, mesh,
            CASE WHEN ${d.arrayLength("ray_origin")} = 3 THEN 1 ELSE 0 END AS has_ray,
            ray_origin[1] AS rox, ray_origin[2] AS roy, ray_origin[3] AS roz
          FROM events
          WHERE project_id = ${pid}
            AND event_type = 'pointer_click'
            AND mesh != ''${range}${scene}${session}${cameraMode}
        ) AS c
        ${d.asofJoin({
          kind: "inner",
          right: `(
          SELECT session_id, ts,
            position[1] AS px, position[2] AS py, position[3] AS pz,
            direction[1] AS dx, direction[2] AS dy, direction[3] AS dz
          FROM events
          WHERE project_id = ${pid}
            AND event_type = 'camera_sample'
            AND ${d.arrayLength("direction")} = 3
            AND ${d.arrayLength("position")} = 3${range}${scene}${session}${cameraMode}
        )`,
          alias: "m",
          keys: [["c.session_id", "session_id"]],
          leftTs: "c.ts",
          op: ">=",
          rightTs: "ts",
        })}
      ) AS j${originFilter}
      GROUP BY azimuth_bin, elevation_bin, origin_vx, origin_vy, origin_vz, mesh
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "flow_links",
    query_params: bag.values,
  };
}

/**
 * Most-interacted meshes (from `mesh_interaction` and pointer hits). Ties break on
 * the mesh name, so the leader and the row cap are a function of the data rather
 * than of the engine's scan order.
 */
export function buildTopMeshes(
  projectId: string,
  opts: RangeOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("top_meshes"));
  return {
    query: `
      SELECT mesh, count(*) AS count
      FROM events
      WHERE project_id = ${pid} AND mesh != ''${range}${session}
      GROUP BY mesh
      ORDER BY count DESC, mesh ASC
      LIMIT ${limit}
    `,
    metric: "top_meshes",
    query_params: bag.values,
  };
}

/**
 * Per-mesh source split (#74): the most-interacted-mesh tally broken out by the
 * input `source` that drove each interaction (mouse / touch / xr-controller /
 * hand / …). Scoped to **active** interactions — `mesh_interaction` (hover / pick
 * / click / drag) and `pointer_click` — so passive `camera_sample` gaze hits do
 * NOT inflate popularity (this is the deliberate difference from
 * {@link buildTopMeshes}, which counts every mesh-referencing event). Summing a
 * mesh's rows gives its leaderboard total; ranked by count.
 */
export function buildTopMeshesBySource(
  projectId: string,
  opts: RangeOptions & SceneOptions & SourceOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("mesh_sources"));
  return {
    query: `
      SELECT mesh, source, count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type IN ('mesh_interaction', 'pointer_click')
        AND mesh != ''${range}${scene}${source}${session}
      GROUP BY mesh, source
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "mesh_sources",
    query_params: bag.values,
  };
}

/**
 * Per-mesh interaction trend (#74): the active-interaction tally bucketed into
 * fixed `interval`-second time windows, so the leaderboard can draw a per-mesh
 * sparkline and a rising/falling delta over the active range. Scoped to the same
 * `mesh_interaction` + `pointer_click` events as {@link buildTopMeshesBySource}
 * (passive gaze excluded). Each row is a `(mesh, bucket)` count; the consumer
 * orders buckets per mesh and compares the recent half against the earlier half.
 * Ordered oldest bucket first for drawing.
 */
export function buildTopMeshesTrend(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    SessionOptions & { interval?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const interval = bag.add("interval", "u32", opts.interval ?? 3600);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("mesh_trend"));
  return {
    query: `
      SELECT
        mesh,
        ${d.timeBucketMs("ts", interval)} AS bucket,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type IN ('mesh_interaction', 'pointer_click')
        AND mesh != ''${range}${scene}${source}${session}
      GROUP BY mesh, bucket
      ORDER BY bucket ASC
      LIMIT ${limit}
    `,
    metric: "mesh_trend",
    query_params: bag.values,
  };
}

/**
 * Per-object attention / dwell from `mesh_visibility` summaries (#37). Sums the
 * bucketed on-screen and gaze-centred time per mesh and tracks the peak screen
 * fraction, ranked by total dwell. The 3D analog of time-on-element.
 */
export function buildMeshDwell(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("mesh_dwell"));
  return {
    query: `
      SELECT
        mesh,
        sum(visible_ms) AS visible_ms,
        sum(centered_ms) AS centered_ms,
        max(screen_fraction) AS max_screen_fraction,
        count(*) AS samples
      FROM events
      WHERE project_id = ${pid} AND event_type = 'mesh_visibility' AND mesh != ''${range}${scene}${session}
      GROUP BY mesh
      ORDER BY sum(visible_ms) DESC
      LIMIT ${limit}
    `,
    metric: "mesh_dwell",
    query_params: bag.values,
  };
}

/**
 * Blind-spot / never-noticed meshes (#143): the inverse of the Top-meshes and
 * part-popularity leaderboards. Cross-references what was *rendered* against what
 * was *engaged with* — per mesh, the total `mesh_visibility` on-screen time vs.
 * the count of `mesh_interaction` events and the `hover_dwell` hesitation. A mesh
 * with high visibility but zero (or near-zero) interaction + hover is a blind
 * spot: a product detail nobody noticed, or a prop/room that renders but nobody
 * investigates.
 *
 * Engagement is deliberately the two *active-attention* signals the issue names —
 * `mesh_interaction` (the source-neutral pick/hover/drag signal, ADR 0011) and
 * `hover_dwell` (hover-without-action, #48). Passive gaze (`camera_sample`) is
 * not engagement, and raw `pointer_click` is excluded because a mesh-hitting click
 * already surfaces as a `mesh_interaction`. Both durations live in the shared
 * `visible_ms` column (events.ts maps `mesh_visibility.visibleMs` and
 * `hover_dwell.dwellMs` onto it), so the whole report is one grouped scan.
 *
 * `HAVING sum(visible_ms) WHERE mesh_visibility > 0` keeps only meshes that were
 * actually seen (a blind spot must first be visible). Ranked by engagement
 * ascending, then visibility descending, so the most-seen-yet-least-touched
 * meshes rank first.
 */
export function buildMeshBlindSpots(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("mesh_blind_spots"));
  return {
    query: `
      SELECT
        mesh,
        sum(CASE WHEN event_type = 'mesh_visibility' THEN visible_ms ELSE 0 END) AS visible_ms,
        sum(CASE WHEN event_type = 'mesh_visibility' THEN 1 ELSE 0 END) AS vis_samples,
        sum(CASE WHEN event_type = 'mesh_interaction' THEN 1 ELSE 0 END) AS interactions,
        sum(CASE WHEN event_type = 'hover_dwell' THEN visible_ms ELSE 0 END) AS hover_ms,
        sum(CASE WHEN event_type = 'hover_dwell' THEN 1 ELSE 0 END) AS hover_episodes
      FROM events
      WHERE project_id = ${pid}
        AND event_type IN ('mesh_visibility', 'mesh_interaction', 'hover_dwell')
        AND mesh != ''${range}${scene}${session}
      GROUP BY mesh
      HAVING sum(CASE WHEN event_type = 'mesh_visibility' THEN visible_ms ELSE 0 END) > 0
      ORDER BY
        sum(CASE WHEN event_type = 'mesh_interaction' THEN 1 ELSE 0 END)
          + sum(CASE WHEN event_type = 'hover_dwell' THEN 1 ELSE 0 END) ASC,
        sum(CASE WHEN event_type = 'mesh_visibility' THEN visible_ms ELSE 0 END) DESC
      LIMIT ${limit}
    `,
    metric: "mesh_blind_spots",
    query_params: bag.values,
  };
}

/**
 * Interaction-kind breakdown (#72): per-mesh counts of each interaction *kind*
 * (hover / pick / click / drag / select / squeeze / grab / release / teleport)
 * from `mesh_interaction` events (ADR 0023). The dwell ranking says *which*
 * objects draw attention; this says *how* people act on them — separating a mesh
 * that's merely hovered from one that's actually picked or dragged. The kind is
 * carried in the engine-neutral `name` column (events.ts maps
 * `mesh_interaction.kind` → `name`). Ranked by count, capped to `limit`.
 */
export function buildMeshInteractionKinds(
  projectId: string,
  opts: RangeOptions & SceneOptions & SourceOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("mesh_interaction_kinds"));
  return {
    query: `
      SELECT
        mesh,
        name AS kind,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid} AND event_type = 'mesh_interaction' AND mesh != ''${range}${scene}${source}${session}
      GROUP BY mesh, name
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "mesh_interaction_kinds",
    query_params: bag.values,
  };
}

/**
 * Reachability report (#151): how far each interacted mesh sat from where the
 * user actually stood. ASOF-join every `mesh_interaction` that carries a world
 * `point` (→ `hit_point`) to the nearest **preceding** `camera_sample` in the
 * same session, take the Euclidean standpoint→hit distance, and histogram it per
 * mesh in `bucketSize`-wide world-unit bands. Meshes/UI whose interactions
 * cluster in far bands are consistently reached from an uncomfortable range —
 * actionable feedback for VR UI placement and first-person layout.
 *
 * The standpoint is the click-time camera **position** (the shared coordinate
 * frame, ADR 0018); interactions with no preceding camera sample in range can't
 * be measured, so the inner ASOF join drops them. Same nearest-in-time caveat as
 * the click-gaze / navigation joins: camera samples are frequent enough that the
 * approximation is sound for discrete interaction events. Honors the shared
 * scene/source/session filters (source constrains the *interaction* side only —
 * a `camera_sample`'s `source` is the realized `'mouse'` default, ADR 0011).
 */
export function buildReachability(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    SessionOptions & { bucketSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const bucketSize = bag.add("bucketSize", "f64", opts.bucketSize ?? 0.5);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("mesh_reachability"));
  return {
    query: `
      SELECT
        seg.mesh AS mesh,
        floor(seg.dist / ${bucketSize}) AS bucket,
        count(*) AS count,
        avg(seg.dist) AS avg_distance
      FROM (
        SELECT
          i.mesh AS mesh,
          sqrt(
            (i.hx - m.px) * (i.hx - m.px) +
            (i.hy - m.py) * (i.hy - m.py) +
            (i.hz - m.pz) * (i.hz - m.pz)
          ) AS dist
        FROM (
          SELECT session_id, ts, mesh,
            hit_point[1] AS hx, hit_point[2] AS hy, hit_point[3] AS hz
          FROM events
          WHERE project_id = ${pid}
            AND event_type = 'mesh_interaction'
            AND mesh != ''
            AND ${d.arrayLength("hit_point")} = 3${range}${scene}${source}${session}
        ) AS i
        ${d.asofJoin({
          kind: "inner",
          right: `(
          SELECT session_id, ts,
            position[1] AS px, position[2] AS py, position[3] AS pz
          FROM events
          WHERE project_id = ${pid}
            AND event_type = 'camera_sample'
            AND ${d.arrayLength("position")} = 3${range}${scene}${session}
        )`,
          alias: "m",
          keys: [["i.session_id", "session_id"]],
          leftTs: "i.ts",
          op: ">=",
          rightTs: "ts",
        })}
      ) AS seg
      GROUP BY mesh, bucket
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "mesh_reachability",
    query_params: bag.values,
  };
}

/**
 * Dead-click rate (#46): of all `pointer_click` events, how many hit nothing
 * (the hit-test missed, so `mesh` is empty / no `hitMesh`). A high dead-click
 * rate is a 3D discoverability problem — users click where they expect something
 * interactive and get no response. Reuses `inputSourceShape` filters (ADR 0011).
 */
export function buildDeadClicks(
  projectId: string,
  opts: RangeOptions & SceneOptions & SourceOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS total_clicks,
        sum(CASE WHEN mesh = '' THEN 1 ELSE 0 END) AS dead_clicks
      FROM events
      WHERE project_id = ${pid} AND event_type = 'pointer_click'${range}${scene}${source}${session}
    `,
    metric: "dead_clicks",
    query_params: bag.values,
  };
}

/**
 * Rage clicks (#47): rapid repeated clicks on the same mesh — a frustration
 * signal ("I keep clicking this and nothing happens"). Derived purely from the
 * `pointer_click` stream: clicks are bucketed into fixed `interval`-second
 * windows per `(session, mesh)`, and a bucket with at least `minRepeats` clicks
 * is reported as a rage cluster, ranked by burst size. Only clicks that hit a
 * mesh count here; rapid clicks on empty space are the dead-click signal (#46).
 * Reuses `inputSourceShape` filters (ADR 0011).
 */
export function buildRageClicks(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SourceOptions &
    SessionOptions & { interval?: number; minRepeats?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const interval = bag.add("interval", "u32", opts.interval ?? 2);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const minRepeats = bag.add("minRepeats", "u32", opts.minRepeats ?? 3);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("rage_clicks"));
  return {
    query: `
      SELECT
        session_id,
        mesh,
        ${d.timeBucketMs("ts", interval)} AS bucket,
        count(*) AS clicks
      FROM events
      WHERE project_id = ${pid} AND event_type = 'pointer_click' AND mesh != ''${range}${scene}${source}${session}
      GROUP BY session_id, mesh, bucket
      HAVING count(*) >= ${minRepeats}
      ORDER BY clicks DESC
      LIMIT ${limit}
    `,
    metric: "rage_clicks",
    query_params: bag.values,
  };
}

/**
 * Hover hesitation from `hover_dwell` summaries (#48): per mesh, the total time
 * visitors lingered on an object *without clicking it*, the number of hesitation
 * episodes, and the longest single hover. High dwell with few interactions flags
 * objects that look interactive but aren't — or aren't obviously clickable. The
 * connector emits one bucketed episode per hover (its `dwellMs` is stored in the
 * shared `visible_ms` column). Reuses `inputSourceShape` filters (ADR 0011).
 */
export function buildHoverDwell(
  projectId: string,
  opts: RangeOptions & SceneOptions & SourceOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("hover_dwell"));
  return {
    query: `
      SELECT
        mesh,
        sum(visible_ms) AS dwell_ms,
        max(visible_ms) AS max_dwell_ms,
        count(*) AS episodes
      FROM events
      WHERE project_id = ${pid} AND event_type = 'hover_dwell' AND mesh != ''${range}${scene}${source}${session}
      GROUP BY mesh
      ORDER BY dwell_ms DESC
      LIMIT ${limit}
    `,
    metric: "hover_dwell",
    query_params: bag.values,
  };
}

/**
 * Shader / pipeline compile stalls (#42, design §C): per phase, the number of
 * compile hitches and their total / average / worst main-thread duration.
 * Compilation is the #1 source of first-interaction jank, so this surfaces the
 * felt cost that `frame_perf` averages away. The connector emits one
 * `compile_stall` per compile; its `durationMs` is stored in the shared
 * `visible_ms` column and its coarse `phase` label in the `name` column.
 */
export function buildCompileStalls(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("compile_stalls"));
  return {
    query: `
      SELECT
        name AS phase,
        count(*) AS stalls,
        sum(visible_ms) AS total_ms,
        avg(visible_ms) AS avg_ms,
        max(visible_ms) AS max_ms
      FROM events
      WHERE project_id = ${pid} AND event_type = 'compile_stall'${range}${scene}${session}
      GROUP BY name
      ORDER BY total_ms DESC
      LIMIT ${limit}
    `,
    metric: "compile_stalls",
    query_params: bag.values,
  };
}

/**
 * GPU / memory footprint summary from `resource_sample` samples (#44, design §C).
 * Reports the average and peak of each footprint metric over the range — the
 * actual cost the scene asked of the device (vs. `session_start.device` caps).
 * Unreported metrics are stored as `0`; `NULLIF(..., 0)` keeps those out of the
 * averages so a metric one engine omits doesn't dilute another's.
 */
export function buildResourceSummary(
  projectId: string,
  opts: RangeOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS samples,
        avg(NULLIF(js_heap_bytes, 0)) AS avg_js_heap_bytes,
        max(js_heap_bytes) AS max_js_heap_bytes,
        avg(NULLIF(triangles, 0)) AS avg_triangles,
        max(triangles) AS max_triangles,
        avg(NULLIF(vertices, 0)) AS avg_vertices,
        max(vertices) AS max_vertices,
        avg(NULLIF(texture_bytes, 0)) AS avg_texture_bytes,
        max(texture_bytes) AS max_texture_bytes,
        avg(NULLIF(geometry_bytes, 0)) AS avg_geometry_bytes,
        max(geometry_bytes) AS max_geometry_bytes
      FROM events
      WHERE project_id = ${pid} AND event_type = 'resource_sample'${range}${session}
    `,
    metric: "resource_summary",
    query_params: bag.values,
  };
}

/**
 * GPU/memory footprint **percentiles**, computed per-session then aggregated
 * (ADR 0028 §1), from `resource_sample`. Reports a typical (p50) and a peak
 * (p95) value per session for JS heap, texture bytes, and triangle count, then
 * summarizes each as the median across sessions — so a single heavy session does
 * not set the headline footprint. Unreported metrics (stored `0`) are excluded
 * via `nullIf`. Complements {@link buildResourceSummary}'s pooled avg/max with a
 * distribution-honest view.
 */
export function buildResourcePercentiles(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS sessions,
        sum(s_samples) AS samples,
        ${d.quantile("s_heap_p50", 0.5)} AS p50_js_heap_bytes,
        ${d.quantile("s_heap_p95", 0.5)} AS p95_js_heap_bytes,
        ${d.quantile("s_tex_p50", 0.5)} AS p50_texture_bytes,
        ${d.quantile("s_tex_p95", 0.5)} AS p95_texture_bytes,
        ${d.quantile("s_tri_p50", 0.5)} AS p50_triangles,
        ${d.quantile("s_tri_p95", 0.5)} AS p95_triangles
      FROM (
        SELECT
          session_id,
          count(*) AS s_samples,
          ${d.quantile("nullIf(js_heap_bytes, 0)", 0.5)} AS s_heap_p50,
          ${d.quantile("nullIf(js_heap_bytes, 0)", 0.95)} AS s_heap_p95,
          ${d.quantile("nullIf(texture_bytes, 0)", 0.5)} AS s_tex_p50,
          ${d.quantile("nullIf(texture_bytes, 0)", 0.95)} AS s_tex_p95,
          ${d.quantile("nullIf(triangles, 0)", 0.5)} AS s_tri_p50,
          ${d.quantile("nullIf(triangles, 0)", 0.95)} AS s_tri_p95
        FROM events
        WHERE project_id = ${pid} AND event_type = 'resource_sample'${range}${scene}${session}
        GROUP BY session_id
      ) per_session
    `,
    metric: "resource_percentiles",
    query_params: bag.values,
  };
}

/**
 * Stability-incident counts over the range: WebGL/WebGPU context losses
 * (`context_lost`) and shader/pipeline compile stalls (`compile_stall`), plus the
 * total incident count. These are the hard failures `frame_perf` cannot show — a
 * context loss blanks the canvas, a compile stall freezes first interaction. An
 * empty range reports `0` (not NULL) via `coalesce`.
 */
export function buildStabilityCounts(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        coalesce(sum(CASE WHEN event_type = 'context_lost' THEN 1 ELSE 0 END), 0) AS context_losses,
        coalesce(sum(CASE WHEN event_type = 'compile_stall' THEN 1 ELSE 0 END), 0) AS compile_stalls,
        count(*) AS incidents
      FROM events
      WHERE project_id = ${pid} AND event_type IN ('context_lost', 'compile_stall')${range}${scene}${session}
    `,
    metric: "stability_counts",
    query_params: bag.values,
  };
}

/**
 * Opt-in engine-diagnostic counts from `graphics_diagnostic` (ADR 0021 part 2):
 * the fully-crossed `(severity, category, backend)` group with the total incident
 * count per cell, so the dashboard can derive the by-category, by-severity, and
 * by-backend breakdowns from a single query by summing.
 *
 * The diagnostic fields ride in the `payload` JSON (they are not promoted
 * columns, per ADR 0004 — nothing is promoted unless an aggregation needs it),
 * so `severity` / `category` / `backend` are read with `jsonText` and
 * `coalesce` to `''` ("unknown"). A connector may omit `backend`; the other two are
 * only missing when ClickHouse can't parse the payload.
 *
 * **Rollup-or-marker (ADR 0021 decision 4).** Each event carries *either* one
 * discrete incident (no `count`) *or* a per-session rollup (`count = N`). The
 * incident total is `sum(coalesce(count, 1))`, so a marker folds in as 1 and a
 * rollup as N — markers and rollups land in the same counters. Capture is off by
 * default, so the common case is an empty result.
 */
export function buildGraphicsDiagnosticCounts(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const severity = d.jsonText("payload", "severity");
  const category = d.jsonText("payload", "category");
  const backend = d.jsonText("payload", "backend");
  const count = d.jsonInt("payload", "count");
  return {
    query: `
      SELECT
        coalesce(${severity}, '') AS severity,
        coalesce(${category}, '') AS category,
        coalesce(${backend}, '') AS backend,
        sum(coalesce(${count}, 1)) AS incidents
      FROM events
      WHERE project_id = ${pid} AND event_type = 'graphics_diagnostic'${range}${scene}${session}
      GROUP BY severity, category, backend
      ORDER BY incidents DESC
    `,
    metric: "graphics_diagnostics",
    query_params: bag.values,
  };
}

/**
 * Spatial error heatmap (issue #154): voxel-bin the world `position` of
 * positioned `runtime_error` and `graphics_diagnostic` events into a uniform grid
 * of `cellSize`-sized cubes, returning the busiest `limit` voxels. This reveals
 * *where* in the scene things break — errors/crashes clustering around specific
 * geometry, a shader-heavy area, or a level region — instead of only *when*.
 *
 * `position` is best-effort connector-side (the camera pose at the moment the
 * error/diagnostic fired), so only rows that carry a full 3-vector participate
 * (`arrayLength(position) = 3`); errors from pages with no 3D connector are naturally
 * excluded. Reuses the already-promoted `position` column — no migration.
 *
 * Optional {@link ErrorHeatmapOptions} filters (severity/category/errorKind) read
 * from the `payload` JSON, mirroring {@link buildGraphicsDiagnosticCounts}: a
 * severity/category filter narrows to engine diagnostics, an errorKind filter
 * narrows to JS errors. `region` drill-down and `scene`/`session` scoping compose
 * like the other spatial heatmaps.
 */
export function buildErrorHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions &
    RegionOptions &
    ErrorHeatmapOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 1);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const region = regionClause(bag, opts, POSITION_COLS);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("error_heatmap"));
  const filters: string[] = [];
  if (opts.severity != null && opts.severity.length > 0) {
    filters.push(
      `${d.jsonText("payload", "severity")} = ${bag.add("severity", "string", opts.severity)}`,
    );
  }
  if (opts.category != null && opts.category.length > 0) {
    filters.push(
      `${d.jsonText("payload", "category")} = ${bag.add("category", "string", opts.category)}`,
    );
  }
  if (opts.errorKind != null && opts.errorKind.length > 0) {
    filters.push(
      `${d.jsonText("payload", "kind")} = ${bag.add("errorKind", "string", opts.errorKind)}`,
    );
  }
  const filter = filters.length ? ` AND ${filters.join(" AND ")}` : "";
  return {
    query: `
      SELECT
        floor(position[1] / ${cellSize}) AS vx,
        floor(position[2] / ${cellSize}) AS vy,
        floor(position[3] / ${cellSize}) AS vz,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type IN ('runtime_error', 'graphics_diagnostic')
        AND ${d.arrayLength("position")} = 3${range}${scene}${session}${region}${filter}
      GROUP BY vx, vy, vz
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "error_heatmap",
    query_params: bag.values,
  };
}

/**
 * Guardian/boundary-touch heatmap (ADR 0048, #157): voxel-bin the HMD positions
 * at which room-scale VR visitors approached their play-space boundary into a
 * uniform grid of `cellSize`-sized cubes, returning the busiest `limit` voxels.
 * This is the "where in the scene did people keep bumping into their guardian"
 * map — a room-scale comfort signal game studios cannot see today.
 *
 * Reuses the same position voxel-bin path as {@link buildErrorHeatmap}: each
 * `xr_boundary_proximity` event carries the coarse `position` at closest approach
 * in the already-promoted `position` column (no migration), and the WebXR
 * bounds-check that produced it ran entirely on-device — the boundary polygon and
 * room geometry are never captured or stored (ADR 0003 / ADR 0048). Only rows
 * with a full 3-vector participate (`arrayLength(position) = 3`). `region` drill-down
 * and `scene`/`session` scoping compose like the other spatial heatmaps.
 */
export function buildBoundaryHeatmap(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions &
    RegionOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 1);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const region = regionClause(bag, opts, POSITION_COLS);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("boundary_heatmap"));
  return {
    query: `
      SELECT
        floor(position[1] / ${cellSize}) AS vx,
        floor(position[2] / ${cellSize}) AS vy,
        floor(position[3] / ${cellSize}) AS vz,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'xr_boundary_proximity'
        AND ${d.arrayLength("position")} = 3${range}${scene}${session}${region}
      GROUP BY vx, vy, vz
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "boundary_heatmap",
    query_params: bag.values,
  };
}

/**
 * Scene-wide totals for the boundary-touch heatmap (ADR 0040 §3): the true count
 * of occupied voxels and total boundary contacts, computed with no `LIMIT` so the
 * viewer can report "showing top N of M cells". Shares every filter (including
 * {@link RegionOptions.region}) with {@link buildBoundaryHeatmap}. Uses a grouped
 * sub-select so the dialect needs no `COUNT(DISTINCT tuple)`.
 */
export function buildBoundaryHeatmapStats(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & RegionOptions & { cellSize?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 1);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const region = regionClause(bag, opts, POSITION_COLS);
  return {
    query: `
      SELECT count(*) AS cells, coalesce(sum(c), 0) AS hits
      FROM (
        SELECT
          floor(position[1] / ${cellSize}) AS vx,
          floor(position[2] / ${cellSize}) AS vy,
          floor(position[3] / ${cellSize}) AS vz,
          count(*) AS c
        FROM events
        WHERE project_id = ${pid}
          AND event_type = 'xr_boundary_proximity'
          AND ${d.arrayLength("position")} = 3${range}${scene}${session}${region}
        GROUP BY vx, vy, vz
      ) t
    `,
    metric: "boundary_heatmap_stats",
    query_params: bag.values,
  };
}

/**
 * Per-session guardian/boundary-contact rollup (ADR 0048, #157): for every
 * session that touched its play-space boundary, the number of approaches and the
 * total time spent in the near-boundary zone. This is the comfort signal shown
 * alongside the VR locomotion dashboard — frequent contact means the physical
 * space didn't fit the experience.
 *
 * Each `xr_boundary_proximity` event is one approach (ADR 0048), so `contacts` is
 * a plain `count(*)` and `near_ms` sums the per-approach `durationMs` (stored in
 * the shared `visible_ms` column, reused by `mesh_visibility`/`hover_dwell`/
 * `compile_stall`). No boundary geometry participates — only the promoted position
 * + duration each event already carries.
 */
export function buildBoundaryContacts(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("xr_boundary_contacts"));
  return {
    query: `
      SELECT
        session_id,
        count(*) AS contacts,
        coalesce(sum(visible_ms), 0) AS near_ms
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'xr_boundary_proximity'${range}${scene}${session}
      GROUP BY session_id
      ORDER BY contacts DESC
      LIMIT ${limit}
    `,
    metric: "xr_boundary_contacts",
    query_params: bag.values,
  };
}

/**
 * Always-on rendering-technology mix from `session_start.graphics` (ADR 0021 part
 * 1): the fully-crossed `(api, backend, api_version, shading_language)` group with
 * one session count per cell, so the dashboard can derive the by-api, by-backend,
 * by-version, and by-shading-language breakdowns from a single query by summing.
 *
 * The graphics fields ride in the `payload` JSON (they are not promoted columns,
 * per ADR 0004 — nothing is promoted unless an aggregation needs it), so each is
 * read with `jsonText` and `coalesce`s to `''` ("unknown") when the connector
 * omitted it. Unlike the opt-in `graphics_diagnostic` counts, `session_start` is
 * always-on, so a populated result is the common case.
 */
export function buildRenderingTechnology(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const api = d.jsonText("payload", "graphics", "api");
  const backend = d.jsonText("payload", "graphics", "backend");
  const apiVersion = d.jsonText("payload", "graphics", "apiVersion");
  const shadingLanguage = d.jsonText("payload", "graphics", "shadingLanguage");
  return {
    query: `
      SELECT
        coalesce(${api}, '') AS api,
        coalesce(${backend}, '') AS backend,
        coalesce(${apiVersion}, '') AS api_version,
        coalesce(${shadingLanguage}, '') AS shading_language,
        count(*) AS sessions
      FROM events
      WHERE project_id = ${pid} AND event_type = 'session_start'${range}${scene}${session}
      GROUP BY api, backend, api_version, shading_language
      ORDER BY sessions DESC
    `,
    metric: "rendering_technology",
    query_params: bag.values,
  };
}

/**
 * Capability / fidelity transitions from `capability_change` (#49, design §E):
 * per (kind, from, to), how many times the app reported that fallback or
 * recovery. Explains perf / visual-fidelity variance across the user base (e.g.
 * how many sessions fell back WebGPU→WebGL2). `kind` is carried by the shared
 * `name` column; the capability tokens live in `cap_from` / `cap_to`.
 */
export function buildCapabilityChanges(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("capability_changes"));
  return {
    query: `
      SELECT
        name AS kind,
        cap_from AS "from",
        cap_to AS "to",
        count(*) AS changes
      FROM events
      WHERE project_id = ${pid} AND event_type = 'capability_change'${range}${scene}${session}
      GROUP BY name, cap_from, cap_to
      ORDER BY changes DESC
      LIMIT ${limit}
    `,
    metric: "capability_changes",
    query_params: bag.values,
  };
}

/**
 * Camera-navigation gesture breakdown from `camera_gesture` (ADR 0025): per
 * gesture `kind` (orbit / pan / dolly / zoom / roll / fly / navigate), how often
 * users moved the viewpoint and how long each gesture lasted. This separates
 * deliberate navigation intent from object selection (a click that doesn't move
 * the camera emits no gesture), revealing how an audience explores a scene. The
 * gesture `kind` is carried by the shared `name` column and its `durationMs` by
 * the shared `visible_ms` column.
 */
export function buildCameraGestures(
  projectId: string,
  opts: RangeOptions & SceneOptions & SourceOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("camera_gestures"));
  return {
    query: `
      SELECT
        name AS kind,
        count(*) AS gestures,
        sum(visible_ms) AS total_ms,
        avg(visible_ms) AS avg_ms,
        max(visible_ms) AS max_ms
      FROM events
      WHERE project_id = ${pid} AND event_type = 'camera_gesture'${range}${scene}${source}${session}
      GROUP BY name
      ORDER BY gestures DESC
      LIMIT ${limit}
    `,
    metric: "camera_gestures",
    query_params: bag.values,
  };
}

/** Aggregate rendering-performance summary from `frame_perf` samples. */
export function buildPerfSummary(
  projectId: string,
  opts: RangeOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS samples,
        avg(fps) AS avg_fps,
        min(fps) AS min_fps,
        ${d.quantile("fps", 0.5)} AS p50_fps
      FROM events
      WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${session}
    `,
    metric: "perf_summary",
    query_params: bag.values,
  };
}

/**
 * Render-scale truth (#71): pairs the FPS headline with the **resolution** the
 * engine actually rendered at. A scene can report a healthy frame rate only
 * because an adaptive renderer quietly dropped `render_scale` below 1 — so a
 * "good FPS" number is only honest alongside the render scale that bought it.
 *
 * From `frame_perf` samples (ADR 0021): average + median FPS, average + median
 * `render_scale` (the 0 sentinel for "not reported" is excluded via NULLIF), and
 * the counts needed to derive the *downscaled share* — the fraction of reported
 * samples that rendered below native resolution. The share is derived consumer-
 * side from `downscaled_samples / scale_samples` to keep it integer-exact across
 * engines.
 */
export function buildRenderScaleTruth(
  projectId: string,
  opts: RangeOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS samples,
        avg(fps) AS avg_fps,
        ${d.quantile("fps", 0.5)} AS p50_fps,
        avg(NULLIF(render_scale, 0)) AS avg_render_scale,
        ${d.quantile("nullIf(render_scale, 0)", 0.5)} AS p50_render_scale,
        sum(CASE WHEN render_scale > 0 AND render_scale < 1 THEN 1 ELSE 0 END) AS downscaled_samples,
        sum(CASE WHEN render_scale > 0 THEN 1 ELSE 0 END) AS scale_samples
      FROM events
      WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${session}
    `,
    metric: "render_scale_truth",
    query_params: bag.values,
  };
}

/**
 * FPS distribution, computed **per-session then aggregated** (ADR 0028 §1). Each
 * session contributes its own p05/p50/p95 FPS, so neither long sessions nor
 * high-frame-rate devices dominate the headline; the reported percentiles are
 * the median across sessions of each per-session percentile ("median-of-medians").
 * `sessions` is the number of contributing sessions and `samples` the total
 * `frame_perf` sample count.
 */
export function buildPerfDistribution(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS sessions,
        sum(s_samples) AS samples,
        ${d.quantile("s_p05", 0.5)} AS p05_fps,
        ${d.quantile("s_p50", 0.5)} AS p50_fps,
        ${d.quantile("s_p95", 0.5)} AS p95_fps
      FROM (
        SELECT
          session_id,
          count(*) AS s_samples,
          ${d.quantile("fps", 0.05)} AS s_p05,
          ${d.quantile("fps", 0.5)} AS s_p50,
          ${d.quantile("fps", 0.95)} AS s_p95
        FROM events
        WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${scene}${session}
        GROUP BY session_id
      ) per_session
    `,
    metric: "perf_distribution",
    query_params: bag.values,
  };
}

/**
 * Histogram of **per-session median FPS** (ADR 0028 §1). One session contributes
 * a single data point — its median FPS — bucketed into `bucket`-wide FPS bins
 * (default 10). `bucket` is the inclusive lower bound of each bin and `sessions`
 * the number of sessions whose median FPS falls in it. Plotting session medians
 * rather than raw samples keeps the shape honest about how many *experiences*
 * were smooth, instead of letting a few chatty sessions skew the curve.
 */
export function buildFpsHistogram(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { bucket?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const bucket = bag.add("bucket", "u32", opts.bucket ?? 10);
  return {
    query: `
      SELECT
        floor(s_p50 / ${bucket}) * ${bucket} AS bucket,
        count(*) AS sessions
      FROM (
        SELECT
          session_id,
          ${d.quantile("fps", 0.5)} AS s_p50
        FROM events
        WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${scene}${session}
        GROUP BY session_id
      ) per_session
      GROUP BY bucket
      ORDER BY bucket ASC
    `,
    metric: "fps_histogram",
    query_params: bag.values,
  };
}

/**
 * Frame-time percentiles in milliseconds, computed **per-session then
 * aggregated** (ADR 0028 §1). `p50_ms` is the median across sessions of each
 * session's median `frame_time_ms` (the typical frame cost); `p95_ms` is the
 * median across sessions of each session's worst-window `frame_time_p95_ms` —
 * the SDK already reports a per-window p95, so the tail is read from that
 * promoted column rather than re-derived from window means. Zero-valued detail
 * (unreported by older samples / non-`frame_perf` rows) is ignored via `nullIf`.
 */
export function buildFrameTimePercentiles(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS sessions,
        sum(s_samples) AS samples,
        ${d.quantile("s_p50", 0.5)} AS p50_ms,
        ${d.quantile("s_p95", 0.5)} AS p95_ms
      FROM (
        SELECT
          session_id,
          count(*) AS s_samples,
          ${d.quantile("nullIf(frame_time_ms, 0)", 0.5)} AS s_p50,
          max(nullIf(frame_time_p95_ms, 0)) AS s_p95
        FROM events
        WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${scene}${session}
        GROUP BY session_id
      ) per_session
    `,
    metric: "frame_time_percentiles",
    query_params: bag.values,
  };
}

/**
 * Jank rate, computed **per-session then aggregated** (ADR 0028 §1). Each
 * session's rate is its total `long_frames` divided by its `frame_perf` sample
 * windows; the headline is the median session rate plus the worst-decile (p90)
 * session rate, so a handful of janky sessions surface instead of being averaged
 * away. `total_long_frames` is the raw jank count and `sessions` the number of
 * contributing sessions.
 */
export function buildJankRate(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        count(*) AS sessions,
        sum(s_long) AS total_long_frames,
        ${d.quantile("s_rate", 0.5)} AS median_rate,
        ${d.quantile("s_rate", 0.9)} AS worst_decile_rate
      FROM (
        SELECT
          session_id,
          sum(long_frames) AS s_long,
          sum(long_frames) * 1.0 / count(*) AS s_rate
        FROM events
        WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${scene}${session}
        GROUP BY session_id
      ) per_session
    `,
    metric: "jank_rate",
    query_params: bag.values,
  };
}

/**
 * Perf-correlated churn (#144): does a stutter actually cost sessions? Correlates
 * perf dips against early session end. Of the sessions that ended in range
 * (`sessions`), `churn_sessions` ended within `windowMs` of an FPS dip (a
 * `frame_perf` sample below `fpsThreshold`) or a `compile_stall` of at least
 * `stallMs` — the felt hitches that plausibly drove the user away, as opposed to
 * background noise that the perf-distribution panel averages over.
 *
 * Semantics — a session churns iff it has a `session_end` **and** at least one
 * qualifying dip whose timestamp lies in `[end - windowMs, end]` (its earliest
 * `session_end` is the anchor). `fps_churn_sessions` / `stall_churn_sessions`
 * attribute the cause; a session whose window held both is counted in each cause
 * column but only once in `churn_sessions`, so the cause columns can sum to more
 * than the total.
 *
 * Implementation — an `ends` CTE (each session's first `session_end`) joined to a
 * `dips` CTE (the qualifying `frame_perf` / `compile_stall` rows) on `session_id`,
 * with the window enforced through the dialect's `epochMs` so the timestamp math
 * is engine-neutral. This uses only `JOIN` / `min` / `max` / `count` — **no window
 * or ASOF functions** — so it renders identically on DuckDB (OSS) and ClickHouse
 * (scale tier). Aggregating over the (possibly empty) `correlated` set always
 * yields one row; the `sessions` denominator is an uncorrelated scalar sub-select
 * so it stands even when nothing churned. Privacy (ADR 0003): aggregate counts
 * only, no per-session identifiers leave the query.
 */
export function buildPerfChurn(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions & {
      windowMs?: number;
      fpsThreshold?: number;
      stallMs?: number;
    },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const windowMs = bag.add("windowMs", "u32", opts.windowMs ?? 30_000);
  const fpsThreshold = bag.add("fpsThreshold", "f64", opts.fpsThreshold ?? 30);
  const stallMs = bag.add("stallMs", "f64", opts.stallMs ?? 100);
  const dipTs = d.epochMs("dips.ts");
  const endTs = d.epochMs("ends.end_ts");
  return {
    query: `
      WITH ends AS (
        SELECT session_id, min(ts) AS end_ts
        FROM events
        WHERE project_id = ${pid} AND event_type = 'session_end'${range}${scene}${session}
        GROUP BY session_id
      ),
      dips AS (
        SELECT
          session_id,
          ts,
          CASE WHEN event_type = 'frame_perf' THEN 1 ELSE 0 END AS is_fps,
          CASE WHEN event_type = 'compile_stall' THEN 1 ELSE 0 END AS is_stall
        FROM events
        WHERE project_id = ${pid}${range}${scene}${session}
          AND (
            (event_type = 'frame_perf' AND fps < ${fpsThreshold})
            OR (event_type = 'compile_stall' AND visible_ms >= ${stallMs})
          )
      ),
      correlated AS (
        SELECT
          ends.session_id AS session_id,
          max(dips.is_fps) AS had_fps,
          max(dips.is_stall) AS had_stall
        FROM ends JOIN dips ON ends.session_id = dips.session_id
        WHERE ${dipTs} <= ${endTs} AND ${dipTs} >= ${endTs} - ${windowMs}
        GROUP BY ends.session_id
      )
      SELECT
        (SELECT count(*) FROM ends) AS sessions,
        count(*) AS churn_sessions,
        sum(had_fps) AS fps_churn_sessions,
        sum(had_stall) AS stall_churn_sessions
      FROM correlated
    `,
    metric: "perf_churn",
    query_params: bag.values,
  };
}

/**
 * FPS segmented by device class, computed **per-session then aggregated** (ADR
 * 0028 §2). Each session's median FPS is attributed to the graphics backend,
 * mobile flag, and GPU `renderer` recorded in its `session_start.device` block,
 * plus the coarse `browser`/`os` families derived server-side from the
 * User-Agent at ingestion (ADR 0041) — all data already on the wire, so there is
 * no SDK or schema change. Device fields are read from the `session_start`
 * payload JSON (they are not promoted columns) and `coalesce`d to `''` when a
 * session never reported them. `p50_fps` is the median across sessions in the
 * group of each session's median FPS.
 */
export function buildPerfByDevice(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const engine = d.jsonText("payload", "device", "engine");
  const isMobile = d.jsonText("payload", "device", "isMobile");
  const renderer = d.jsonText("payload", "device", "renderer");
  const browser = d.jsonText("payload", "device", "browser");
  const os = d.jsonText("payload", "device", "os");
  return {
    query: `
      WITH session_device AS (
        SELECT
          session_id,
          ${engine} AS engine,
          ${isMobile} AS is_mobile,
          ${renderer} AS renderer,
          ${browser} AS browser,
          ${os} AS os
        FROM events
        WHERE project_id = ${pid} AND event_type = 'session_start'
      ),
      session_perf AS (
        SELECT
          session_id,
          count(*) AS s_samples,
          ${d.quantile("fps", 0.5)} AS s_p50
        FROM events
        WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${scene}${session}
        GROUP BY session_id
      )
      SELECT
        coalesce(dev.engine, '') AS engine,
        coalesce(dev.is_mobile, '') AS is_mobile,
        coalesce(dev.renderer, '') AS renderer,
        coalesce(dev.browser, '') AS browser,
        coalesce(dev.os, '') AS os,
        count(*) AS sessions,
        sum(perf.s_samples) AS samples,
        ${d.quantile("perf.s_p50", 0.5)} AS p50_fps
      FROM session_perf perf
      LEFT JOIN session_device dev ON dev.session_id = perf.session_id
      GROUP BY engine, is_mobile, renderer, browser, os
      ORDER BY sessions DESC
    `,
    metric: "perf_by_device",
    query_params: bag.values,
  };
}

/**
 * FPS segmented by scene, computed **per-session then aggregated** (ADR 0028 §1).
 * Each session's median FPS is attributed to its scene (a session renders one
 * scene); `p50_fps` is the median across the scene's sessions of each session's
 * median FPS, so neither long sessions nor a busy scene's traffic skews the
 * comparison between scenes.
 */
export function buildPerfByScene(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  return {
    query: `
      SELECT
        scene_id,
        count(*) AS sessions,
        sum(s_samples) AS samples,
        ${d.quantile("s_p50", 0.5)} AS p50_fps
      FROM (
        SELECT
          session_id,
          ${d.anyValue("scene_id")} AS scene_id,
          count(*) AS s_samples,
          ${d.quantile("fps", 0.5)} AS s_p50
        FROM events
        WHERE project_id = ${pid} AND event_type = 'frame_perf'${range}${scene}${session}
        GROUP BY session_id
      ) per_session
      GROUP BY scene_id
      ORDER BY sessions DESC
    `,
    metric: "perf_by_scene",
    query_params: bag.values,
  };
}

/**
 * Daily rendering-performance trend, read from the `perf_daily` materialized
 * view (migration 0003/0004). Aggregate states are merged with `-Merge`.
 */
export function buildPerfDaily(
  projectId: string,
  opts: RangeOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = dayRangeClause(bag, d, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("perf_daily"));
  return {
    query: `
      SELECT
        ${d.toText("day")} AS day,
        ${d.countMerge("samples_state")} AS samples,
        ${d.avgMerge("avg_fps_state")} AS avg_fps,
        min(min_fps) AS min_fps,
        ${d.quantileMerge("p50_fps_state", 0.5)} AS p50_fps
      FROM perf_daily
      WHERE project_id = ${pid}${range}
      GROUP BY day
      ORDER BY day DESC
      LIMIT ${limit}
    `,
    metric: "perf_daily",
    query_params: bag.values,
  };
}

/**
 * Daily event-count trend per event type, read from the `events_daily`
 * materialized view (migration 0005/0006). SummingMergeTree counts are summed.
 */
export function buildEventsDaily(
  projectId: string,
  opts: RangeOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = dayRangeClause(bag, d, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("events_daily"));
  return {
    query: `
      SELECT
        ${d.toText("day")} AS day,
        event_type,
        sum(events) AS events
      FROM events_daily
      WHERE project_id = ${pid}${range}
      GROUP BY day, event_type
      ORDER BY day DESC, sum(events) DESC
      LIMIT ${limit}
    `,
    metric: "events_daily",
    query_params: bag.values,
  };
}

/**
 * Distinct developer-assigned scenes for a project (ADR 0010), with an event
 * `count` and the most recent activity `last_seen`. Time-range aware.
 */
export function buildDistinctScenes(
  projectId: string,
  opts: RangeOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("list_scenes"));
  return {
    query: `
      SELECT
        scene_id,
        count(*) AS events,
        max(ts) AS last_seen
      FROM events
      WHERE project_id = ${pid}${range}
      GROUP BY scene_id
      ORDER BY events DESC
      LIMIT ${limit}
    `,
    metric: "list_scenes",
    query_params: bag.values,
  };
}

/**
 * Event-volume time-series: bucket events into fixed `interval`-second windows
 * and return the per-bucket count plus the average FPS of any `frame_perf`
 * samples in that bucket. Optionally scoped to one scene and/or event type.
 */
export function buildTimeseries(
  projectId: string,
  opts: RangeOptions & SceneOptions & TimeseriesOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const interval = bag.add("interval", "u32", opts.interval ?? 3600);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const type =
    opts.type != null && opts.type.length > 0
      ? ` AND event_type = ${bag.add("type", "string", opts.type)}`
      : "";
  return {
    query: `
      SELECT
        ${d.timeBucketMs("ts", interval)} AS bucket,
        count(*) AS events,
        ${d.avgIf("fps", "event_type = 'frame_perf'")} AS avg_fps
      FROM events
      WHERE project_id = ${pid}${range}${scene}${type}
      GROUP BY bucket
      ORDER BY bucket ASC
    `,
    metric: "timeseries",
    query_params: bag.values,
  };
}

/**
 * Per-event-type counts over the range (optionally one scene). Powers the scene
 * health panel — error rate, context-loss incidents, focus/visibility gaps, etc.
 */
export function buildEventTypeCounts(
  projectId: string,
  opts: RangeOptions & SceneOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  return {
    query: `
      SELECT event_type, count(*) AS count
      FROM events
      WHERE project_id = ${pid}${range}${scene}
      GROUP BY event_type
      ORDER BY count DESC
    `,
    metric: "event_counts",
    query_params: bag.values,
  };
}

/**
 * Scene coverage / dead zones (derived, ADR — scene-metrics §B): voxel-bin the
 * camera *position* of `camera_sample` into a uniform grid of `cellSize`-sized
 * cubes. Each row is an occupied voxel with its visit `count`. Exploration
 * completeness ("saw 40% of the scene") and never-visited regions are computed by
 * the consumer against the scene AABB voxel count — the AABB lives in the scene
 * registry, not the events table, so it is layered in at presentation time.
 */
export function buildSceneCoverage(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 1);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("scene_coverage"));
  return {
    query: `
      SELECT
        floor(position[1] / ${cellSize}) AS vx,
        floor(position[2] / ${cellSize}) AS vy,
        floor(position[3] / ${cellSize}) AS vz,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'camera_sample'
        AND ${d.arrayLength("position")} = 3${range}${scene}${session}
      GROUP BY vx, vy, vz
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "scene_coverage",
    query_params: bag.values,
  };
}

/**
 * Spatial FPS heatmap (#145): voxel-bin `frame_perf` samples by their captured
 * camera `position` into a uniform grid of `cellSize`-sized cubes, reporting each
 * occupied cell's sample count, mean FPS, and worst single FPS. This answers
 * *where* performance degrades ("FPS is bad in the boss room"), the spatial
 * complement to the time-bucketed {@link buildPerfDistribution}/{@link buildFpsHistogram}.
 *
 * It reads the same promoted `position` column the camera-position heatmaps use —
 * `frame_perf` now carries an optional camera position, filled by the connector at
 * sample time — so no join against the separately-sampled `camera_sample` stream is
 * needed. Rows are ordered worst-FPS-first so the capped top-`limit` slice surfaces
 * the jankiest cells rather than an arbitrary corner of the scene.
 */
export function buildPerfHeatmap(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 1);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("perf_heatmap"));
  return {
    query: `
      SELECT
        floor(position[1] / ${cellSize}) AS vx,
        floor(position[2] / ${cellSize}) AS vy,
        floor(position[3] / ${cellSize}) AS vz,
        count(*) AS samples,
        avg(fps) AS avg_fps,
        min(fps) AS min_fps
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'frame_perf'
        AND ${d.arrayLength("position")} = 3${range}${scene}${session}
      GROUP BY vx, vy, vz
      ORDER BY avg_fps ASC
      LIMIT ${limit}
    `,
    metric: "perf_heatmap",
    query_params: bag.values,
  };
}

/**
 * Camera distance / zoom distribution (derived, scene-metrics §B): histogram the
 * distance from the camera *position* of each `camera_sample` to a reference
 * `center` (the scene-AABB center, passed in world units; defaults to the
 * origin), bucketed into `bucketSize`-wide bins. A proxy for engagement intensity
 * — how close visitors get to the subject.
 */
export function buildCameraDistance(
  projectId: string,
  opts: RangeOptions &
    SceneOptions &
    SessionOptions & {
      center?: readonly [number, number, number];
      bucketSize?: number;
      limit?: number;
    },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const [cx0, cy0, cz0] = opts.center ?? [0, 0, 0];
  const cx = bag.add("centerX", "f64", cx0);
  const cy = bag.add("centerY", "f64", cy0);
  const cz = bag.add("centerZ", "f64", cz0);
  const bucketSize = bag.add("bucketSize", "f64", opts.bucketSize ?? 1);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("camera_distance"));
  return {
    query: `
      SELECT
        floor(sqrt(
          (position[1] - ${cx}) * (position[1] - ${cx}) +
          (position[2] - ${cy}) * (position[2] - ${cy}) +
          (position[3] - ${cz}) * (position[3] - ${cz})
        ) / ${bucketSize}) AS bucket,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid}
        AND event_type = 'camera_sample'
        AND ${d.arrayLength("position")} = 3${range}${scene}${session}
      GROUP BY bucket
      ORDER BY bucket ASC
      LIMIT ${limit}
    `,
    metric: "camera_distance",
    query_params: bag.values,
  };
}

/**
 * Navigation effort / friction (derived, scene-metrics §B): per session, ASOF
 * self-join each `camera_sample` to the immediately preceding one and accumulate
 * the inter-sample travel distance. `total_distance` is the path length; segments
 * whose distance clears `moveThreshold` count as *active* (the rest are idle
 * dwell), so a high segment count with low active distance flags a "stuck" / lost
 * visitor. World units throughout.
 */
export function buildNavigationStats(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { moveThreshold?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const moveThreshold = bag.add("moveThreshold", "f64", opts.moveThreshold ?? 0.05);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("navigation_stats"));
  const sampleSelect = `
        SELECT session_id, ts, position[1] AS px, position[2] AS py, position[3] AS pz
        FROM events
        WHERE project_id = ${pid}
          AND event_type = 'camera_sample'
          AND ${d.arrayLength("position")} = 3${range}${scene}${session}`;
  return {
    query: `
      SELECT
        session_id,
        count(*) AS segments,
        sum(dist) AS total_distance,
        sum(CASE WHEN dist >= ${moveThreshold} THEN 1 ELSE 0 END) AS active_segments,
        sum(CASE WHEN dist >= ${moveThreshold} THEN dist ELSE 0 END) AS active_distance
      FROM (
        SELECT
          c.session_id AS session_id,
          sqrt(
            (c.px - m.px) * (c.px - m.px) +
            (c.py - m.py) * (c.py - m.py) +
            (c.pz - m.pz) * (c.pz - m.pz)
          ) AS dist
        FROM (${sampleSelect}
        ) AS c
        ${d.asofJoin({
          kind: "inner",
          right: `(${sampleSelect}
        )`,
          alias: "m",
          keys: [["c.session_id", "session_id"]],
          leftTs: "c.ts",
          op: ">",
          rightTs: "ts",
        })}
      ) AS seg
      GROUP BY session_id
      ORDER BY total_distance DESC
      LIMIT ${limit}
    `,
    metric: "navigation_stats",
    query_params: bag.values,
  };
}

/**
 * Path-retrace / backtracking ratio (#153): a confusion signal derived from the
 * same `camera_sample` position stream that feeds desire lines, surfaced as a
 * per-scene leaderboard. It answers "which areas do visitors keep re-walking?" —
 * a high backtrack ratio flags a dead end, a missed cue, or a puzzle that isn't
 * reading clearly.
 *
 * Algorithm — the coarse-grid revisit proxy (the cheap first cut, not true
 * reverse-segment retracing): bin each session's positions onto a `cellSize`
 * X/Z grid, then collapse consecutive samples in the same cell into ordered cell
 * *entries* (so standing still / dwelling never counts) via an ASOF self-join to
 * the immediately preceding sample. A row is an entry when it has no predecessor
 * (the session's first sample) or its cell differs from the predecessor's. The
 * `present` sentinel makes the unmatched-predecessor test engine-agnostic:
 * DuckDB null-fills a LEFT-join miss while ClickHouse zero-fills it, so `present`
 * (`1` only on a real match) is the portable "has a predecessor" flag.
 *
 * Per (session, scene): `revisits = entries − distinct_cells` — every entry into
 * a cell beyond its first is a re-entry. Pooled per scene, the leaderboard
 * reports `backtrack_ratio = Σ revisits / Σ entries` alongside the raw counts.
 * Only plain `count(*)` and a dedup subquery are used (no multi-column
 * `COUNT(DISTINCT …)`), so DuckDB and ClickHouse agree.
 */
export function buildBacktrackRatio(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { cellSize?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const cellSize = bag.add("cellSize", "f64", opts.cellSize ?? 2);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("backtrack_ratio"));
  const sampleSelect = `
        SELECT session_id, scene_id AS scene, ts,
          floor(position[1] / ${cellSize}) AS gx,
          floor(position[3] / ${cellSize}) AS gz
        FROM events
        WHERE project_id = ${pid}
          AND event_type = 'camera_sample'
          AND ${d.arrayLength("position")} = 3${range}${scene}${session}`;
  // Ordered cell entries (consecutive same-cell samples collapsed): a sample is
  // an entry when it has no predecessor or its cell changed vs. the predecessor.
  const entries = `
      SELECT c.session_id AS session_id, c.scene AS scene, c.gx AS gx, c.gz AS gz
      FROM (${sampleSelect}
      ) AS c
      ${d.asofJoin({
        kind: "left",
        right: `(
        SELECT session_id, ts, 1 AS present, gx, gz FROM (${sampleSelect}
        ) AS s
      )`,
        alias: "m",
        keys: [["c.session_id", "session_id"]],
        leftTs: "c.ts",
        op: ">",
        rightTs: "ts",
      })}
      WHERE m.present IS NULL OR m.present = 0 OR c.gx <> m.gx OR c.gz <> m.gz`;
  return {
    query: `
      SELECT
        scene,
        count(*) AS sessions,
        sum(total_entries) AS entries,
        sum(revisits) AS revisits,
        CASE WHEN sum(total_entries) > 0
             THEN sum(revisits) * 1.0 / sum(total_entries) ELSE 0 END AS backtrack_ratio
      FROM (
        SELECT
          e.session_id AS session_id,
          e.scene AS scene,
          count(*) AS total_entries,
          count(*) - dc.distinct_cells AS revisits
        FROM (${entries}
        ) AS e
        JOIN (
          SELECT session_id, scene, count(*) AS distinct_cells
          FROM (
            SELECT DISTINCT session_id, scene, gx, gz FROM (${entries}
            ) AS de
          ) AS ded
          GROUP BY session_id, scene
        ) AS dc ON e.session_id = dc.session_id AND e.scene = dc.scene
        GROUP BY e.session_id, e.scene, dc.distinct_cells
      ) AS per_session
      GROUP BY scene
      ORDER BY backtrack_ratio DESC, entries DESC
      LIMIT ${limit}
    `,
    metric: "backtrack_ratio",
    query_params: bag.values,
  };
}

/** XR input sources that distinguish hand-tracking, controllers and gaze. */
const XR_SOURCES = "('xr-controller', 'hand', 'gaze', 'transient')";

/**
 * Event types that carry the shared input-source vocabulary (ADR 0011) — i.e.
 * the interactions actually *triggered by* an input source. Restricting to these
 * keeps non-interaction events (`camera_sample`, `frame_perf`, …), whose `source`
 * column is the realized `'mouse'` default, out of the source breakdown.
 */
const INPUT_SOURCE_EVENT_TYPES =
  "('pointer_move', 'pointer_click', 'pointer_down', 'pointer_up', " +
  "'mesh_interaction', 'hover_dwell', 'camera_gesture', 'input_action')";

/**
 * Input-source breakdown (ADR 0011): for every interaction event that carries an
 * input source, how many fired per `(event_type, source)`, and how many distinct
 * sessions used that pairing. This turns `source` from a filter-only dimension
 * into an actual insight — e.g. how many `mesh_interaction`s came from an
 * `xr-controller` vs a `mouse`, or whether `pointer_click`s skew to `touch`.
 * Honors the same scene/source/session filters as the rest of the surface.
 */
export function buildInteractionsBySource(
  projectId: string,
  opts: RangeOptions & SceneOptions & SourceOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("interaction_sources"));
  return {
    query: `
      SELECT
        event_type,
        source,
        count(*) AS count,
        count(DISTINCT session_id) AS sessions
      FROM events
      WHERE project_id = ${pid}
        AND event_type IN ${INPUT_SOURCE_EVENT_TYPES}${range}${scene}${source}${session}
      GROUP BY event_type, source
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "interaction_sources",
    query_params: bag.values,
  };
}

/**
 * Most-used shortcuts / actions (#75, ADR 0023): rank the discrete `input_action`
 * events (keyboard chords, gamepad buttons) by their app-level `action` label,
 * split by `source` (keyboard / gamepad / …). The action label is carried in the
 * engine-neutral `name` column (events.ts maps `input_action.action` → `name`),
 * so a connector's semantic binding — `"rotate-left"`, `"next-camera"` — surfaces
 * as a leaderboard. Pairs with {@link buildInteractionsBySource} (the modality
 * share) to answer "which keys/buttons do people actually press". Ranked by count.
 */
export function buildTopInputActions(
  projectId: string,
  opts: RangeOptions & SceneOptions & SourceOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const source = sourceClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("top_input_actions"));
  return {
    query: `
      SELECT
        name AS action,
        source,
        count(*) AS count
      FROM events
      WHERE project_id = ${pid} AND event_type = 'input_action' AND name != ''${range}${scene}${source}${session}
      GROUP BY name, source
      ORDER BY count DESC
      LIMIT ${limit}
    `,
    metric: "top_input_actions",
    query_params: bag.values,
  };
}

/**
 * XR motion-sickness proxy (derived, scene-metrics §F): per session, the
 * head/view rotation *rate* over the `camera_sample` pose stream. Each sample is
 * ASOF self-joined to its immediate predecessor and the angle between the two
 * (normalized) view directions is accumulated — `total_turn_rad` is the angular
 * path, `max_turn_rad` the worst single jerk, and `rapid_segments` counts steps
 * whose turn clears `rapidTurn` (rad). The pose cadence is fixed by the sampling
 * profile, so the per-sample angular delta is a discomfort proxy: rapid view
 * rotation correlates with simulator sickness, most acutely in a headset.
 */
export function buildXrRotationRate(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { rapidTurn?: number; limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const rapidTurn = bag.add("rapidTurn", "f64", opts.rapidTurn ?? 0.5);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("xr_rotation"));
  const sampleSelect = `
        SELECT session_id, ts, direction[1] AS dx, direction[2] AS dy, direction[3] AS dz
        FROM events
        WHERE project_id = ${pid}
          AND event_type = 'camera_sample'
          AND ${d.arrayLength("direction")} = 3${range}${scene}${session}`;
  return {
    query: `
      SELECT
        session_id,
        count(*) AS samples,
        avg(turn) AS avg_turn_rad,
        max(turn) AS max_turn_rad,
        sum(turn) AS total_turn_rad,
        sum(CASE WHEN turn >= ${rapidTurn} THEN 1 ELSE 0 END) AS rapid_segments
      FROM (
        SELECT
          c.session_id AS session_id,
          acos(least(1, greatest(-1,
            (c.dx * m.dx + c.dy * m.dy + c.dz * m.dz) /
            (sqrt(c.dx * c.dx + c.dy * c.dy + c.dz * c.dz) *
             sqrt(m.dx * m.dx + m.dy * m.dy + m.dz * m.dz))
          ))) AS turn
        FROM (${sampleSelect}
        ) AS c
        ${d.asofJoin({
          kind: "inner",
          right: `(${sampleSelect}
        )`,
          alias: "m",
          keys: [["c.session_id", "session_id"]],
          leftTs: "c.ts",
          op: ">",
          rightTs: "ts",
        })}
      ) AS seg
      GROUP BY session_id
      ORDER BY total_turn_rad DESC
      LIMIT ${limit}
    `,
    metric: "xr_rotation",
    query_params: bag.values,
  };
}

/**
 * XR input-source usage (derived, scene-metrics §F): hand vs. controller (vs.
 * gaze / transient) split, read from `source` on the existing interaction events.
 * One row per XR `source` with its interaction `count` and the number of
 * `sessions` that used it — flat-screen sources (`mouse`, `touch`, …) are
 * excluded so the breakdown is purely the immersive input mix.
 */
export function buildXrSourceUsage(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("xr_sources"));
  return {
    query: `
      SELECT
        source,
        count(*) AS interactions,
        count(DISTINCT session_id) AS sessions
      FROM events
      WHERE project_id = ${pid}
        AND source IN ${XR_SOURCES}${range}${scene}${session}
      GROUP BY source
      ORDER BY interactions DESC
      LIMIT ${limit}
    `,
    metric: "xr_sources",
    query_params: bag.values,
  };
}

/**
 * XR session abandonment (derived, scene-metrics §F): for every session that
 * used an XR input source, its first/last timestamps and event/interaction
 * counts. Comfort drop-off is read by the consumer as a short
 * `ended_at - started_at` span (a headset session cut short) — the wall-clock
 * bounds are engine-specific and excluded from parity, while the counts are
 * compared. Sessions with no XR input are omitted entirely.
 */
export function buildXrAbandonment(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("xr_abandonment"));
  return {
    query: `
      SELECT
        session_id,
        count(*) AS events,
        sum(CASE WHEN source IN ${XR_SOURCES} THEN 1 ELSE 0 END) AS xr_interactions,
        min(ts) AS started_at,
        max(ts) AS ended_at
      FROM events
      WHERE project_id = ${pid}${range}${scene}${session}
        AND session_id IN (
          SELECT session_id
          FROM events
          WHERE project_id = ${pid}
            AND source IN ${XR_SOURCES}
        )
      GROUP BY session_id
      ORDER BY started_at DESC
      LIMIT ${limit}
    `,
    metric: "xr_abandonment",
    query_params: bag.values,
  };
}

/**
 * XR locomotion & comfort (#148): per session that used an XR input source, its
 * locomotion-style breakdown and wall-clock span. This turns the existing
 * `camera_gesture` / `mesh_interaction` streams into a comfort signal for VR
 * developers — constant smooth `fly` locomotion (a motion-sickness risk) vs.
 * teleport-dominant sessions — and lets the consumer correlate heavy locomotion
 * with early exits (a short span, a discomfort / "rage-quit" proxy).
 *
 * A teleport emits **both** a `camera_gesture { kind: "fly" }` and a
 * `mesh_interaction { kind: "teleport" }` (ADR 0025), so `fly_gestures` counts
 * every fly (smooth + teleport) while `teleports` isolates the discrete jumps;
 * the consumer derives smooth locomotion as `fly_gestures - teleports`. Sessions
 * with no XR input are omitted entirely (same XR-session gate as
 * {@link buildXrAbandonment}). Wall-clock bounds are engine-specific and excluded
 * from parity; the counts are compared.
 */
export function buildXrLocomotionComfort(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("xr_locomotion"));
  return {
    query: `
      SELECT
        session_id,
        sum(CASE WHEN event_type = 'camera_gesture' AND name = 'fly' THEN 1 ELSE 0 END) AS fly_gestures,
        sum(CASE WHEN event_type = 'camera_gesture' AND name = 'navigate' THEN 1 ELSE 0 END) AS navigate_gestures,
        sum(CASE WHEN event_type = 'mesh_interaction' AND name = 'teleport' THEN 1 ELSE 0 END) AS teleports,
        sum(CASE WHEN event_type = 'camera_gesture' AND name IN ('fly', 'navigate') THEN visible_ms ELSE 0 END) AS locomotion_ms,
        min(ts) AS started_at,
        max(ts) AS ended_at
      FROM events
      WHERE project_id = ${pid}${range}${scene}${session}
        AND session_id IN (
          SELECT session_id
          FROM events
          WHERE project_id = ${pid}
            AND source IN ${XR_SOURCES}
        )
      GROUP BY session_id
      ORDER BY locomotion_ms DESC
      LIMIT ${limit}
    `,
    metric: "xr_locomotion",
    query_params: bag.values,
  };
}

/**
 * XR tracking-quality timeline (#155, ADR 0048): per session that reported a
 * tracking transition, how much of the session ran with degraded / lost spatial
 * tracking, split by hand vs. controller. Turns the `capability_change
 * { kind: "tracking" }` transitions into the tracking-quality timeline (% of a
 * session spent degraded) that XR/AR developers otherwise can't see — a session
 * that looked fine in FPS metrics can still have been unusable because the user's
 * hands kept disappearing.
 *
 * A tracking `capability_change` carries the completed degraded-episode length in
 * the shared `visible_ms` column (from the event's `durationMs` — no migration,
 * same reuse as `hover_dwell` / `compile_stall`) and the `source` that degraded
 * (ADR 0011). `degraded_ms` therefore sums plain durations (parity-comparable),
 * while `started_at` / `ended_at` bound the **whole** session (every event, not
 * just the tracking ones — same XR-session gate as {@link buildXrLocomotionComfort})
 * so the consumer derives the degraded share as `degraded_ms / (ended_at −
 * started_at)`. The wall-clock bounds are engine-specific and excluded from parity;
 * the durations/counts are compared. Sessions with no tracking transition are
 * omitted entirely.
 */
export function buildTrackingQuality(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { limit?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("xr_tracking_quality"));
  return {
    query: `
      SELECT
        session_id,
        sum(CASE WHEN event_type = 'capability_change' AND name = 'tracking' THEN visible_ms ELSE 0 END) AS degraded_ms,
        sum(CASE WHEN event_type = 'capability_change' AND name = 'tracking' AND source = 'hand' THEN visible_ms ELSE 0 END) AS hand_degraded_ms,
        sum(CASE WHEN event_type = 'capability_change' AND name = 'tracking' AND source = 'xr-controller' THEN visible_ms ELSE 0 END) AS controller_degraded_ms,
        sum(CASE WHEN event_type = 'capability_change' AND name = 'tracking' THEN 1 ELSE 0 END) AS degraded_episodes,
        min(ts) AS started_at,
        max(ts) AS ended_at
      FROM events
      WHERE project_id = ${pid}${range}${scene}${session}
        AND session_id IN (
          SELECT session_id
          FROM events
          WHERE project_id = ${pid}
            AND event_type = 'capability_change'
            AND name = 'tracking'
        )
      GROUP BY session_id
      ORDER BY degraded_ms DESC
      LIMIT ${limit}
    `,
    metric: "xr_tracking_quality",
    query_params: bag.values,
  };
}

/**
 * Render one funnel step's predicate against the wide `events` columns (ADR
 * 0038). Every field compiles to plain equality on a promoted column, so the
 * predicate is engine-agnostic and parameter-bound (injection-safe): `type` →
 * `event_type`; `name` → the `name` column (which already carries the
 * `camera_gesture` / `mesh_interaction` kind and the `custom` event name); and
 * `mesh` → the `mesh` column. Columns are unqualified — they resolve to `events`
 * even inside the joined CTEs because the joined funnel CTEs expose only
 * `session_id` and `t`.
 */
function funnelStepPredicate(bag: ParamBag, step: FunnelStepInput, i: number): string {
  const parts = [`event_type = ${bag.add(`fType${i}`, "string", step.type)}`];
  if (step.name != null && step.name.length > 0) {
    parts.push(`name = ${bag.add(`fName${i}`, "string", step.name)}`);
  }
  if (step.mesh != null && step.mesh.length > 0) {
    parts.push(`mesh = ${bag.add(`fMesh${i}`, "string", step.mesh)}`);
  }
  return parts.join(" AND ");
}

/**
 * Single-project configurator funnel (#78, ADR 0038): ordered, per-session
 * step-reach with the drop-off between consecutive steps.
 *
 * Semantics — a session **reaches step N** iff there is an event matching step
 * N's predicate at a timestamp **≥ the first time it reached step N−1**, within
 * the same `session_id` (step 0 is reached on its first matching event). This is
 * an ordered, first-touch, monotonic funnel: steps must occur in order, only the
 * first qualifying occurrence per step counts, and a row's `sessions` is the
 * number of sessions reaching that step.
 *
 * Implementation — a CTE chain, one level per step. Level 0 takes each session's
 * first matching timestamp; level K joins the prior level on `session_id` and
 * takes the first matching timestamp `≥` the prior level's. This uses only
 * `JOIN` / `min` / `GROUP BY` — **no window or ASOF functions** — so it renders
 * identically on DuckDB (OSS) and ClickHouse (scale tier) and is covered by a
 * hand-verified parity golden (ADR 0020). The final `UNION ALL` counts the
 * sessions surviving each level; the consumer derives the conversion rates.
 *
 * The `steps` come from the caller (request input / CLI / hosted), not a stored
 * config — OSS has no authoring surface (ADR 0038).
 */
/**
 * AR placement time-to-place distribution (#156, ADR 0048 §1). Histograms each
 * `ar_placement` settle's `timeToPlaceMs` (payload) into `bucketMs`-wide bins
 * (default 2000 ms), one settle contributing one data point. The felt cost of
 * getting a "view in your room" model onto a surface — a right shift means
 * visitors struggled to place, the AR analogue of a slow add-to-cart.
 *
 * `timeToPlaceMs` rides in the JSON `payload` (no promoted column, ADR 0048), so
 * it is read via the dialect's nullable JSON accessor. It may have a fraction, on
 * which the engines' integer casts disagree, so not `jsonInt`. An absent value and
 * one below 1 ms go into the first bin without a division: Postgres raises an
 * underflow error when it divides the smallest numbers a client can send.
 */
export function buildArPlacementTimeToPlace(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions & { bucketMs?: number },
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const bucket = bag.add("bucketMs", "u32", opts.bucketMs ?? 2000);
  const timeToPlace = d.jsonFloat("payload", "timeToPlaceMs");
  return {
    query: `
      SELECT
        CASE WHEN ${timeToPlace} >= 1
          THEN floor(${timeToPlace} / ${bucket}) * ${bucket} ELSE 0 END AS bucket,
        count(*) AS placements
      FROM events
      WHERE project_id = ${pid} AND event_type = 'ar_placement'${range}${scene}${session}
      GROUP BY bucket
      ORDER BY bucket ASC
    `,
    metric: "ar_placement_time_to_place",
    query_params: bag.values,
  };
}

/**
 * AR re-placement (attempts) distribution (#156, ADR 0048 §1). Counts settles by
 * their `attempts` (payload) — how many place/re-place actions the visitor made
 * before committing. `attempts = 1` is a clean first-try placement; a long right
 * tail is placement friction (fighting to position/scale the model).
 *
 * `attempts` rides in the JSON `payload` (no promoted column, ADR 0048); read via
 * the nullable-int JSON accessor and `coalesce`d to 1 (a settle is at least one
 * attempt) so a settle with an absent count still bins sensibly.
 */
export function buildArPlacementAttempts(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const attempts = d.jsonInt("payload", "attempts");
  return {
    query: `
      SELECT
        coalesce(${attempts}, 1) AS attempts,
        count(*) AS placements
      FROM events
      WHERE project_id = ${pid} AND event_type = 'ar_placement'${range}${scene}${session}
      GROUP BY attempts
      ORDER BY attempts ASC
    `,
    metric: "ar_placement_attempts",
    query_params: bag.values,
  };
}

/**
 * AR placement surface breakdown (#156, ADR 0048 §1). Per coarse surface bucket
 * (`floor`/`wall`/`table`/`ceiling`/`unknown`), the number of settles and their
 * average committed `scale`. Shows *where* visitors place models and how far off
 * the authored real-world size they settle — the retail signal of whether the
 * model's default scale matches how people actually use it.
 *
 * `surface` and `scale` ride in the JSON `payload` (no promoted columns, ADR
 * 0048); `surface` is `coalesce`d to `'unknown'` so unclassified settles still
 * group. An average of 0, which no real `scale` gives, means that ClickHouse could
 * parse none of the group's payloads.
 */
export function buildArPlacementSurfaces(
  projectId: string,
  opts: RangeOptions & SceneOptions & SessionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const session = sessionClause(bag, opts);
  const surface = d.jsonText("payload", "surface");
  const scale = d.jsonFloat("payload", "scale");
  return {
    query: `
      SELECT
        coalesce(${surface}, 'unknown') AS surface,
        count(*) AS placements,
        coalesce(avg(${scale}), 0) AS avg_scale
      FROM events
      WHERE project_id = ${pid} AND event_type = 'ar_placement'${range}${scene}${session}
      GROUP BY surface
      ORDER BY placements DESC
    `,
    metric: "ar_placement_surfaces",
    query_params: bag.values,
  };
}

export function buildFunnel(projectId: string, opts: FunnelOptions, d: Dialect): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const steps = opts.steps;

  const ctes = steps.map((step, i) => {
    const pred = funnelStepPredicate(bag, step, i);
    if (i === 0) {
      // Level 0: each session's first event matching step 0. Session-level
      // filters (range / scene / camera-mode) apply here and the subset
      // propagates through the joins below.
      return `s0 AS (
        SELECT session_id, min(ts) AS t
        FROM events
        WHERE project_id = ${pid} AND ${pred}${range}${scene}${cameraMode}
        GROUP BY session_id
      )`;
    }
    // Level i: the first matching event at or after the prior step's reach time.
    // `events.session_id` is qualified (ambiguous with the joined CTE); the
    // unqualified predicate / range / scene columns resolve to `events`.
    return `s${i} AS (
        SELECT events.session_id AS session_id, min(events.ts) AS t
        FROM events JOIN s${i - 1} ON events.session_id = s${i - 1}.session_id
        WHERE project_id = ${pid} AND ${pred} AND ts >= s${i - 1}.t${range}${scene}
        GROUP BY events.session_id
      )`;
  });

  const counts = steps
    .map((_step, i) => `SELECT ${i} AS step, count(*) AS sessions FROM s${i}`)
    .join("\n      UNION ALL ");

  return {
    query: `
      WITH ${ctes.join(",\n      ")}
      ${counts}
      ORDER BY step ASC
    `,
    metric: "funnel",
    query_params: bag.values,
  };
}

/**
 * Canned scene/level retention funnel (#147): session counts flowing scene →
 * scene in the order they were observed, built directly from `scene_change`
 * markers with **no caller-authored steps** (the zero-config complement to the
 * ADR 0038 funnel). Each `scene_change` envelope carries the scene now active in
 * `scene_id`, so a session's ordered `scene_change` targets are the levels it
 * moved through; every **consecutive pair** is a directed link.
 *
 * Semantics — for one session, order its `scene_change` events by `ts`; the link
 * `A → B` exists whenever `B`'s marker is the *next* `scene_change` after an `A`
 * marker. A link's weight is the number of **distinct sessions** that made that
 * consecutive transition, so it reads as level-to-level retention. Sessions with
 * a single `scene_change` contribute no link (there is no "from").
 *
 * Implementation — `sc` is the per-session ordered `scene_change` stream, and an
 * `ASOF INNER JOIN` matches each marker `a` to the single nearest later marker
 * `b` in the same session (`a.ts < b.ts`): exactly the "next event" shape, so the
 * link is `(a.scene_id → b.scene_id)`. ASOF renders through the {@link Dialect}
 * contract and needs only equality plus one inequality, so it runs on stock
 * ClickHouse with **no** `allow_experimental_join_condition` flag (the plain
 * self-join it replaces mixed left/right columns in an inequality `ON`, which
 * ClickHouse rejects without that experimental setting). Both engines resolve the
 * same nearest match, so the golden holds by transitivity. The final `GROUP BY`
 * counts distinct sessions per `(from_scene, to_scene)` pair; the last marker of
 * each session has no later match and is dropped by the inner join (no "to").
 */
export function buildSceneRetention(
  projectId: string,
  opts: SceneRetentionOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("scene_retention"));

  return {
    query: `
      WITH sc AS (
        SELECT session_id, ts, scene_id
        FROM events
        WHERE project_id = ${pid} AND event_type = 'scene_change'${range}
      )
      SELECT a.scene_id AS from_scene, b.scene_id AS to_scene,
             count(DISTINCT a.session_id) AS sessions
      FROM sc AS a
      ${d.asofJoin({
        kind: "inner",
        right: "sc",
        alias: "b",
        keys: [["a.session_id", "session_id"]],
        leftTs: "a.ts",
        op: "<",
        rightTs: "ts",
      })}
      GROUP BY from_scene, to_scene
      ORDER BY sessions DESC, from_scene ASC, to_scene ASC
      LIMIT ${limit}
    `,
    metric: "scene_retention",
    query_params: bag.values,
  };
}

/** Default load-time band boundaries (ms) for the load→bounce funnel (#152). */
const DEFAULT_LOAD_BANDS = [1000, 3000, 5000] as const;

/**
 * Interaction event types that count as post-load engagement (#152). A session
 * that produces none of these at/after its initial load is a "bounce". Mirrors
 * the issue's `pointer_*` / `mesh_interaction` / `camera_gesture` set.
 */
const INTERACTION_EVENT_TYPES =
  "('pointer_move', 'pointer_down', 'pointer_up', 'pointer_click', 'mesh_interaction', 'camera_gesture')";

/**
 * Load → bounce/abandon funnel (#152): bucket sessions by their initial load
 * time and report how many **bounced** per band — a bounce being a session that
 * produced no interaction event (`pointer_*` / `mesh_interaction` /
 * `camera_gesture`) at or after its first `asset_load`. Turns "slow load costs
 * you customers" into a concrete per-band number.
 *
 * Semantics — a session's load time is the `loadMs` of its **earliest**
 * `asset_load` (the initial scene load). Engagement is any interaction event in
 * the same session at a timestamp `>=` that load event's timestamp, across
 * scenes — bounce is a session-level signal, so the engagement check is not
 * re-bounded by the range's `until` (a load near the window's end is not counted
 * as a false bounce). Sessions with no `asset_load` in scope are excluded.
 * `loadMs` lives in the `payload` JSON (it is not a promoted column), so it is
 * read with `jsonFloat` (it may have a fraction, on which integer casts disagree).
 *
 * Bands come from `opts.bands` (ascending exclusive upper bounds in ms), or the
 * `[1000, 3000, 5000]` default → four bands. The builder emits a plain `CASE`
 * over the bound band values plus `JOIN` / `min` / `count` / `sum` — **no window
 * or ASOF functions** — so it renders identically on DuckDB (OSS) and ClickHouse
 * (scale tier). Band labels are the caller's concern.
 */
export function buildLoadBounceFunnel(
  projectId: string,
  opts: LoadBounceFunnelOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const loadMs = d.jsonFloat("payload", "loadMs");

  const bands = opts.bands != null && opts.bands.length > 0 ? opts.bands : DEFAULT_LOAD_BANDS;
  const bandCase = `CASE\n${bands
    .map((upper, i) => `          WHEN load_ms < ${bag.add(`band${i}`, "f64", upper)} THEN ${i}`)
    .join("\n")}\n          ELSE ${bands.length}\n        END`;

  return {
    query: `
      WITH first_load AS (
        SELECT session_id, min(ts) AS load_ts
        FROM events
        WHERE project_id = ${pid} AND event_type = 'asset_load'${range}${scene}
        GROUP BY session_id
      ),
      load_ms AS (
        SELECT fl.session_id AS session_id, fl.load_ts AS load_ts,
               min(${loadMs}) AS load_ms
        FROM events AS e JOIN first_load AS fl
          ON e.session_id = fl.session_id AND e.ts = fl.load_ts
        WHERE e.project_id = ${pid} AND e.event_type = 'asset_load'
        GROUP BY fl.session_id, fl.load_ts
      ),
      engaged AS (
        SELECT lm.session_id AS session_id, count(*) AS interactions
        FROM events AS e JOIN load_ms AS lm
          ON e.session_id = lm.session_id
        WHERE e.project_id = ${pid}
          AND e.event_type IN ${INTERACTION_EVENT_TYPES}
          AND e.ts >= lm.load_ts
        GROUP BY lm.session_id
      )
      SELECT
        ${bandCase} AS band,
        count(*) AS sessions,
        sum(CASE WHEN coalesce(eng.interactions, 0) = 0 THEN 1 ELSE 0 END) AS bounced
      FROM load_ms AS lm LEFT JOIN engaged AS eng ON lm.session_id = eng.session_id
      WHERE lm.load_ms IS NOT NULL
      GROUP BY band
      ORDER BY band ASC
    `,
    metric: "load_bounce_funnel",
    query_params: bag.values,
  };
}

function leaderboardPredicate(bag: ParamBag, step: FunnelStepInput, prefix: string): string {
  const parts = [`event_type = ${bag.add(`${prefix}Type`, "string", step.type)}`];
  if (step.name != null && step.name.length > 0) {
    parts.push(`name = ${bag.add(`${prefix}Name`, "string", step.name)}`);
  }
  if (step.mesh != null && step.mesh.length > 0) {
    parts.push(`mesh = ${bag.add(`${prefix}Mesh`, "string", step.mesh)}`);
  }
  return parts.join(" AND ");
}

/**
 * The two sides of the test of each named variant against the others (#365).
 *
 * Each session belongs to the variant it **started with**: the first *named* one it
 * saw. That is settled before the session can convert on a variant, so nothing that
 * happens later moves it. Being a viewer is not settled then. Someone who buys early
 * never sees the other variants, so comparing viewers with non-viewers makes every
 * variant look bad once buyers leave.
 *
 * The caller has to name the variants, because the data doesn't show which custom
 * events are variants. A receipt sent along with each purchase would otherwise start
 * sessions too, with a conversion rate of 100%.
 *
 * Two kinds of session are on neither side:
 *
 * - one that converted **before** its first named variant. No variant led to that
 *   conversion. In the same millisecond it counts as after: someone who buys what
 *   they are shown at once sends both events together.
 * - one that saw two named variants first in the same millisecond. It has no first
 *   one, and any tie-break would favour a name.
 *
 * The starts are read from `events` and not from the ranked rows, so a named variant
 * that `variant.name` or `limit` keeps out of the result still counts in the others'
 * rest.
 *
 * Written for SQL Server, which runs a CTE again for every reference and plans a
 * project it has no statistics for as if it had one row. So each step is read once,
 * nothing is joined, and the steps carry a variant's position in `names`: a sort over
 * the `nvarchar(max)` name asks for more memory than a small server has.
 */
function variantTest(
  bag: ParamBag,
  variant: FunnelStepInput,
  names: readonly string[],
  scope: string,
): { ctes: string[]; columns: string; join: string } {
  const params = names.map((name, i) => bag.add(`testVariant${i}`, "string", name));
  const named = params.join(", ");
  const position = (column: string): string =>
    `CASE ${column} ${params.map((param, i) => `WHEN ${param} THEN ${i}`).join(" ")} END`;
  const shown = leaderboardPredicate(bag, { ...variant, name: undefined }, "t");
  const forNamed = (expression: string): string =>
    `CASE WHEN vc.variant IN (${named}) THEN ${expression} ELSE NULL END`;

  return {
    ctes: [
      // Each named variant shown (its position) and each conversion (no position). Two
      // branches and not one `OR`, which makes DuckDB compare every row to every name.
      `marks AS (
        SELECT session_id, ts, ${position("name")} AS variant
        FROM events
        WHERE ${scope} AND ${shown} AND name IN (${named})
        UNION ALL
        SELECT session_id, ts, NULL AS variant
        FROM conversions
      )`,
      // The first time each session saw each of them, and one row for its conversions.
      `session_marks AS (
        SELECT session_id, variant, min(ts) AS t0
        FROM marks
        GROUP BY session_id, variant
      )`,
      // Beside each: when the session started, when it first converted, and how many
      // variants it saw at that same time.
      `session_starts AS (
        SELECT variant, t0,
               min(CASE WHEN variant IS NOT NULL THEN t0 END) OVER (PARTITION BY session_id) AS start_ts,
               min(CASE WHEN variant IS NULL THEN t0 END) OVER (PARTITION BY session_id) AS first_conversion,
               count(variant) OVER (PARTITION BY session_id, t0) AS tied
        FROM session_marks
      )`,
      // A variant that no session started with keeps its row, with 0. A conversion that
      // isn't before the start is after it.
      `variant_starts AS (
        SELECT variant,
               sum(CASE WHEN t0 = start_ts AND tied = 1
                         AND (first_conversion IS NULL OR first_conversion >= start_ts)
                        THEN 1 ELSE 0 END) AS started,
               sum(CASE WHEN t0 = start_ts AND tied = 1 AND first_conversion >= start_ts
                        THEN 1 ELSE 0 END) AS converted
        FROM session_starts
        WHERE variant IS NOT NULL
        GROUP BY variant
      )`,
      `variant_test AS (
        SELECT variant, started, converted,
               sum(started) OVER () AS all_started,
               sum(converted) OVER () AS all_converted
        FROM variant_starts
      )`,
    ],
    // A named variant in the result was shown, so it always has a row to join.
    columns: `${forNamed("vt.started")} AS started_sessions,
        ${forNamed("vt.converted")} AS started_conversions,
        ${forNamed("vt.all_started - vt.started")} AS rest_sessions,
        ${forNamed("vt.all_converted - vt.converted")} AS rest_conversions`,
    join: `LEFT JOIN variant_test vt ON vt.variant = ${position("vc.variant")}`,
  };
}

/**
 * Variant → conversion leaderboard for product configurators (#150).
 *
 * A **variant** is an event matching the `variant` predicate (default: every
 * `custom` event), grouped by its promoted `name` column — the color / material /
 * SKU discriminator configurators emit as custom-event names (payload `props` are
 * not portably queryable, so `name` is the grouping key; ADR 0038). Per variant
 * the leaderboard reports:
 *
 * - **views** — how many matching events fired, and over how many distinct
 *   **sessions**;
 * - **conversions** — distinct sessions that fired the optional `conversion`
 *   event at or after their first view of that variant (ordered, first-touch);
 *   `0` when no `conversion` predicate is supplied. The consumer derives the rate
 *   as `conversions / sessions`;
 * - **avg_dwell_ms** — the mean gap from each view to the next *boundary* in the
 *   same session: a later view of a **different** variant (a switch) or a later
 *   conversion event. A re-view of the *same* variant is not a boundary. Views
 *   with no later boundary are excluded from the average;
 * - **started_sessions / started_conversions** and **rest_sessions /
 *   rest_conversions** — for a variant named in `testVariants`, the sessions that
 *   started with it and those that started with another named one, and how many of
 *   each converted ({@link variantTest}). {@link foldVariantLeaderboard} tests one
 *   pair against the other. `null` for every other row, and without `testVariants`
 *   or `conversion`, when the query does none of that work.
 *
 * Implementation — a CTE chain using only `JOIN` / `min` / `avg` / `count` /
 * `UNION ALL` (no window or ASOF functions). Every join keys on `session_id`
 * alone and keeps its ordered / relative guards (`c.ts >= fv.t0`, the boundary
 * rule) in `WHERE`, so no `ON` mixes left/right columns in an inequality — it
 * renders identically on DuckDB (OSS) and ClickHouse (scale tier) and runs on
 * stock ClickHouse without the `allow_experimental_join_condition` flag
 * (ADR 0020). Injection-safe. Session scope (range / scene / camera-mode) applies
 * to both the variant and conversion event sets. Ranked by views, capped to
 * `limit`.
 *
 * The predicates come from the caller (request input / CLI / hosted) — OSS has no
 * authoring surface (ADR 0038).
 */
export function buildVariantLeaderboard(
  projectId: string,
  opts: VariantLeaderboardOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const cameraMode = cameraModeClause(bag, d, projectId, opts);
  const limit = bag.add("limit", "u32", opts.limit ?? defaultLimit("variant_leaderboard"));

  const variantPred = leaderboardPredicate(bag, opts.variant ?? { type: "custom" }, "v");
  const hasConversion = opts.conversion != null;
  const conversionPred = hasConversion
    ? leaderboardPredicate(bag, opts.conversion as FunnelStepInput, "c")
    : "";

  // Every variant event: (session, variant name, ts). `name` is the discriminator.
  const ctes: string[] = [
    `variant_views AS (
        SELECT session_id, name AS variant, ts
        FROM events
        WHERE project_id = ${pid} AND ${variantPred}${range}${scene}${cameraMode}
      )`,
  ];

  // Conversion events (optional): (session, ts), same session scope.
  if (hasConversion) {
    ctes.push(`conversions AS (
        SELECT session_id, ts
        FROM events
        WHERE project_id = ${pid} AND ${conversionPred}${range}${scene}${cameraMode}
      )`);
  }

  // Per-view aggregates: total views and distinct sessions per variant.
  ctes.push(`view_counts AS (
        SELECT variant, count(*) AS views, count(DISTINCT session_id) AS sessions
        FROM variant_views
        GROUP BY variant
      )`);

  // First time each session saw each variant — the ordered anchor for conversion.
  ctes.push(`first_view AS (
        SELECT session_id, variant, min(ts) AS t0
        FROM variant_views
        GROUP BY session_id, variant
      )`);

  // Distinct sessions that converted at/after first seeing the variant (ordered).
  // The join keys on `session_id` only and moves the ordered `c.ts >= fv.t0`
  // guard to WHERE, so the emitted `ON` carries no mixed left/right inequality —
  // it runs on stock ClickHouse without `allow_experimental_join_condition`.
  if (hasConversion) {
    ctes.push(`converted AS (
        SELECT fv.variant AS variant, count(DISTINCT fv.session_id) AS conversions
        FROM first_view fv
        JOIN conversions c ON c.session_id = fv.session_id
        WHERE c.ts >= fv.t0
        GROUP BY fv.variant
      )`);
  }

  // Boundaries for dwell: every variant view (carrying its variant, is_conv = 0)
  // plus every conversion event (is_conv = 1). A view's next boundary is the
  // earliest later boundary that is a conversion OR a different variant.
  const boundaryParts = [
    `SELECT session_id, ts, variant AS b_variant, 0 AS is_conv FROM variant_views`,
  ];
  if (hasConversion) {
    boundaryParts.push(`SELECT session_id, ts, '' AS b_variant, 1 AS is_conv FROM conversions`);
  }
  ctes.push(`boundaries AS (
        ${boundaryParts.join("\n        UNION ALL ")}
      )`);

  // Per view: gap to its next boundary. The boundary rule mixes the view's own
  // `variant` with the candidate row, so it stays a plain equi-join on
  // `session_id` with the ordered / relative predicates in WHERE (an ASOF join
  // takes only one inequality and can't express the "different variant" guard).
  // Keeping the inequality out of `ON` lets stock ClickHouse plan it with no
  // `allow_experimental_join_condition`. The WHERE drops views with no boundary,
  // so they are excluded from the average (as specified).
  ctes.push(`view_dwell AS (
        SELECT v.variant AS variant,
               ${d.epochMs("min(b.ts)")} - ${d.epochMs("v.ts")} AS dwell_ms
        FROM variant_views v
        JOIN boundaries b
          ON b.session_id = v.session_id
        WHERE b.ts > v.ts
          AND NOT (b.is_conv = 0 AND b.b_variant = v.variant)
        GROUP BY v.session_id, v.variant, v.ts
      )`);

  ctes.push(`dwell AS (
        SELECT variant, avg(dwell_ms) AS avg_dwell_ms
        FROM view_dwell
        GROUP BY variant
      )`);

  // The test of the named variants. All of it is skipped when there is none.
  const names = opts.testVariants ?? [];
  const test =
    hasConversion && names.length > 0
      ? variantTest(
          bag,
          opts.variant ?? { type: "custom" },
          names,
          `project_id = ${pid}${range}${scene}${cameraMode}`,
        )
      : null;
  if (test != null) ctes.push(...test.ctes);

  const testColumns =
    test?.columns ??
    `NULL AS started_sessions,
        NULL AS started_conversions,
        NULL AS rest_sessions,
        NULL AS rest_conversions`;
  const testJoin = test != null ? `\n      ${test.join}` : "";
  const conversionsSelect = hasConversion ? `coalesce(cv.conversions, 0)` : `0`;
  const convJoin = hasConversion ? `\n      LEFT JOIN converted cv ON cv.variant = vc.variant` : "";

  return {
    query: `
      WITH ${ctes.join(",\n      ")}
      SELECT
        vc.variant AS variant,
        vc.views AS views,
        vc.sessions AS sessions,
        ${conversionsSelect} AS conversions,
        coalesce(dw.avg_dwell_ms, 0) AS avg_dwell_ms,
        ${testColumns}
      FROM view_counts vc
      LEFT JOIN dwell dw ON dw.variant = vc.variant${convJoin}${testJoin}
      ORDER BY vc.views DESC, vc.variant ASC
      LIMIT ${limit}
    `,
    metric: "variant_leaderboard",
    query_params: bag.values,
  };
}

/**
 * Default number of distinct custom-event names returned by
 * {@link buildCustomEventVocabulary}, ranked by event count.
 */
export const CUSTOM_EVENT_VOCABULARY_LIMIT = defaultLimit("custom_event_vocabulary");
/** Hard cap on the distinct names the vocabulary returns. */
export const CUSTOM_EVENT_VOCABULARY_MAX_LIMIT = 200;
/**
 * Default number of **most recent** payloads sampled per name for prop-key
 * discovery. Bounded on purpose (ADR 0051 §5): the union of prop keys is a
 * vocabulary hint for an agent, not an exhaustive schema, and scanning every
 * historical `custom` row to prove a key never appears again is not worth the
 * I/O. Twenty recent rows per name catch what a live integration emits today; a
 * key that stopped being sent long ago correctly ages out of the vocabulary.
 */
export const CUSTOM_EVENT_VOCABULARY_SAMPLE_ROWS = 20;
/** Hard cap on the payloads sampled per name. */
export const CUSTOM_EVENT_VOCABULARY_MAX_SAMPLE_ROWS = 100;

/**
 * Discovered **custom-event vocabulary** (ADR 0051 §5, design sketch §E.1):
 * which developer-defined `custom` event names a project actually emits, how
 * often, over how many distinct sessions, and which `props` keys ride along.
 * Agents start blind about an application's own event names — this is the read
 * that tells them `add_to_cart` exists and carries `sku` and `qty`.
 *
 * The result is two things at once, and the SQL says so:
 *
 * - **totals** per `name` (`count`, `sessions`) over the whole range; and
 * - up to `sampleRows` of that name's **most recent** raw `payload` documents,
 *   from which `foldCustomEventVocabulary` derives the prop keys and their
 *   coarse types in TypeScript.
 *
 * Prop keys are discovered in TypeScript rather than in SQL deliberately. Key
 * *enumeration* over an open JSON object is the one JSON operation the four
 * supported engines have no portable spelling for (`json_keys` /
 * `JSONExtractKeys` / `jsonb_object_keys` / `OPENJSON`), and `Dialect.jsonText`
 * cannot express it — reading a value at a *known* path is precisely what it
 * does. Sampling the documents and folding them leaves the dialect surface
 * untouched and keeps the discovery logic pure and unit-testable. The raw
 * payload never leaves the store layer: the collector serves the folded rows.
 *
 * Cost is bounded on both axes — at most `limit` names (one grouped pass) and at
 * most `limit × sampleRows` payload documents.
 */
export function buildCustomEventVocabulary(
  projectId: string,
  opts: CustomEventVocabularyOptions,
  d: Dialect,
): QuerySpec {
  const bag = new ParamBag(d);
  const pid = bag.add("projectId", "string", projectId);
  const range = rangeClause(bag, opts);
  const scene = sceneClause(bag, opts);
  const limit = bag.add(
    "limit",
    "u32",
    Math.min(opts.limit ?? CUSTOM_EVENT_VOCABULARY_LIMIT, CUSTOM_EVENT_VOCABULARY_MAX_LIMIT),
  );
  const sampleRows = bag.add(
    "sampleRows",
    "u32",
    Math.min(
      opts.sampleRows ?? CUSTOM_EVENT_VOCABULARY_SAMPLE_ROWS,
      CUSTOM_EVENT_VOCABULARY_MAX_SAMPLE_ROWS,
    ),
  );

  return {
    query: `
      WITH custom_events AS (
        SELECT name, session_id, ts, payload
        FROM events
        WHERE project_id = ${pid} AND event_type = 'custom' AND name != ''${range}${scene}
      ),
      totals AS (
        SELECT name, count(*) AS count, count(DISTINCT session_id) AS sessions
        FROM custom_events
        GROUP BY name
        ORDER BY count DESC, name ASC
        LIMIT ${limit}
      ),
      ranked AS (
        SELECT
          name,
          payload,
          row_number() OVER (PARTITION BY name ORDER BY ts DESC) AS sample_rank
        FROM custom_events
      )
      SELECT
        t.name AS name,
        t.count AS count,
        t.sessions AS sessions,
        r.payload AS sample_payload
      FROM totals t
      JOIN ranked r ON r.name = t.name
      WHERE r.sample_rank <= ${sampleRows}
      ORDER BY t.count DESC, t.name ASC, r.sample_rank ASC
    `,
    metric: "custom_event_vocabulary",
    query_params: bag.values,
  };
}
