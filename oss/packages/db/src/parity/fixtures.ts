/**
 * Shared cross-engine parity fixtures (Phase C, ADR 0020).
 *
 * A single deterministic event set that exercises every analytics aggregation —
 * 2D/3D heatmaps, the camera-direction (gaze) heatmap, the ASOF click↔gaze ray
 * and flow joins, quantile-based perf, the daily rollups, and the scene/session
 * dimensions. The same fixtures and golden outputs are reused by:
 *
 * - the OSS DuckDB-vs-golden suite (`src/__tests__/duckdbParity.test.ts`), and
 * - the DuckDB-vs-ClickHouse cross-engine suite (per ADR 0020, the
 *   cross-engine half lives in the separately-licensed scale tier).
 *
 * Values are chosen so each aggregation produces more than one group and the
 * arithmetic is hand-verifiable (see the golden in `cases.ts`).
 */

import type { AnyEvent } from "@uptimizr/schema";

/** Project all parity fixtures belong to, but for the few of {@link PARITY_VARIANT_PROJECT_ID}. */
export const PARITY_PROJECT_ID = "parity-project";

/**
 * A second, tiny project for the variant leaderboard's comparison (#365), which
 * needs more sessions than the two above. No other case reads it.
 */
export const PARITY_VARIANT_PROJECT_ID = "parity-variants";

/** Base timestamp: a whole-minute boundary so the 60 s time bucket is exact. */
export const PARITY_T0 = Date.UTC(2024, 5, 16, 10, 0, 0);

/** Tight window covering every fixture event (spans T0 .. T0 + 14 s). */
export const PARITY_RANGE = {
  since: PARITY_T0 - 60_000,
  until: PARITY_T0 + 60_000,
};

/**
 * Day-granular window for the daily rollups. The upper bound is exclusive at
 * date granularity in both engines, so span a full day on either side.
 */
export const PARITY_DAY_RANGE = {
  since: PARITY_T0 - 86_400_000,
  until: PARITY_T0 + 86_400_000,
};

/** The calendar day every fixture event lands on (UTC). */
export const PARITY_DAY = "2024-06-16";

function ev(type: string, ts: number, extra: Record<string, unknown> = {}): AnyEvent {
  return {
    type,
    projectId: PARITY_PROJECT_ID,
    sessionId: "s1",
    ts,
    sdkVersion: "0.1.0",
    sceneId: "lobby",
    ...extra,
  } as AnyEvent;
}

/**
 * What each session of {@link PARITY_VARIANT_PROJECT_ID} did, one step a second
 * from T0. `order` is the conversion. `v3` orders *before* it looks at green,
 * `v6` before it looks at anything, `v7` sees two variants at once, and `v8` orders
 * what it is shown in the same millisecond.
 */
const VARIANT_SESSIONS: Readonly<Record<string, readonly (string | readonly string[])[]>> = {
  v1: ["red", "order"],
  v2: ["red", "blue", "order"],
  v3: ["blue", "order", "green"],
  v4: ["green", "green", "green", "green"],
  v5: ["blue"],
  v6: ["order", "red"],
  v7: [["blue", "red"], "order"],
  v8: [["blue", "order"]],
};

/**
 * Two sessions across two scenes.
 *
 * Session `s1` (scene `lobby`): two camera samples and two clicks that ASOF-join
 * to distinct preceding samples, plus two perf samples.
 * Session `s2` (scene `arena`): one camera sample, a move + click on the same
 * mesh, and one perf sample.
 */
export const PARITY_EVENTS: AnyEvent[] = [
  // --- session s1 / scene lobby ---
  ev("session_start", PARITY_T0, {
    scene: { cameraType: "arc-rotate", cameraName: "cam", meshCount: 3 },
    user: { id: "anon-1" },
    device: { engine: "webgpu" },
    graphics: { api: "webgpu", backend: "metal", apiVersion: "1.0", shadingLanguage: "wgsl" },
  }),
  ev("camera_sample", PARITY_T0 + 1_000, {
    position: [0, 0, 0],
    direction: [2, 1, 2],
    // Projection intrinsics (#22): the box click below ASOF-joins to this sample,
    // so its flat-pointer ray origin is unprojected onto the near plane. fov=π/2
    // (so tan(fov/2)=1), aspect=2, near=0.1. The other two camera samples omit
    // intrinsics, so the sphere/floor clicks stay on the camera-position fallback.
    fov: Math.PI / 2,
    aspect: 2,
    near: 0.1,
    hitPoint: [0.2, 0.2, 0.2],
  }),
  ev("pointer_click", PARITY_T0 + 2_000, {
    screen: [0.15, 0.15],
    hitPoint: [0.2, 0.2, 0.2],
    hitMesh: "box",
    uv: [0.15, 0.25],
    button: 0,
    source: "mouse",
  }),
  ev("camera_sample", PARITY_T0 + 3_000, {
    position: [10, 0, 0],
    direction: [1, 3, -2],
    hitPoint: [5, 5, 5],
  }),
  ev("pointer_click", PARITY_T0 + 4_000, {
    screen: [0.95, 0.95],
    hitPoint: [5, 5, 5],
    hitMesh: "sphere",
    uv: [0.95, 0.85],
    button: 0,
    source: "mouse",
  }),
  ev("frame_perf", PARITY_T0 + 5_000, {
    fps: 60,
    frameTimeMs: 16,
    frameTimeP95Ms: 20,
    longFrames: 1,
    dpr: 2,
    renderScale: 1,
    // Spatial FPS (#145): perf samples carry the camera position. Both s1 samples
    // sit in voxel (0,0,0) at cellSize 1, so that cell averages 60/30 → 45 fps.
    position: [0, 0, 0],
  }),
  ev("frame_perf", PARITY_T0 + 6_000, {
    fps: 30,
    frameTimeMs: 33,
    frameTimeP95Ms: 40,
    longFrames: 5,
    dpr: 2,
    renderScale: 0.8,
    position: [0, 0, 0],
  }),
  // Two bucketed mesh_visibility summaries (#37): dwell on "box" and "sphere".
  ev("mesh_visibility", PARITY_T0 + 7_000, {
    mesh: "box",
    visibleMs: 4000,
    centeredMs: 1500,
    maxScreenFraction: 0.4,
  }),
  ev("mesh_visibility", PARITY_T0 + 8_000, {
    mesh: "sphere",
    visibleMs: 2000,
    centeredMs: 800,
    maxScreenFraction: 0.7,
  }),

  // --- session s2 / scene arena ---
  ev("session_start", PARITY_T0 + 10_000, {
    sessionId: "s2",
    sceneId: "arena",
    scene: { cameraType: "free", cameraName: "cam2", meshCount: 5 },
    user: { id: "anon-2" },
    device: { engine: "webgl2" },
    graphics: { api: "webgl2", backend: "opengl", apiVersion: "3.0", shadingLanguage: "glsl-es" },
  }),
  ev("camera_sample", PARITY_T0 + 11_000, {
    sessionId: "s2",
    sceneId: "arena",
    position: [0, 0, 0],
    direction: [-2, -1, 1],
    hitPoint: [1, 1, 1],
  }),
  ev("pointer_move", PARITY_T0 + 12_000, {
    sessionId: "s2",
    sceneId: "arena",
    screen: [0.55, 0.55],
    hitPoint: [1, 1, 1],
    hitMesh: "floor",
    source: "mouse",
  }),
  ev("pointer_click", PARITY_T0 + 13_000, {
    sessionId: "s2",
    sceneId: "arena",
    screen: [0.55, 0.55],
    hitPoint: [1, 1, 1],
    hitMesh: "floor",
    uv: [0.55, 0.45],
    button: 2,
    source: "mouse",
  }),
  ev("frame_perf", PARITY_T0 + 14_000, {
    sessionId: "s2",
    sceneId: "arena",
    fps: 45,
    frameTimeMs: 22,
    frameTimeP95Ms: 28,
    longFrames: 2,
    dpr: 1,
    renderScale: 1,
    // s2's lone perf sample sits in voxel (10,0,0) — a distinct cell from s1's.
    position: [10, 0, 0],
  }),
  // Positioned error + engine diagnostic (#154): both carry the best-effort camera
  // `position` at the moment they fired, so the spatial error heatmap can bin them.
  // Placed in the same voxel (2,0,3) at cellSize 1 to prove both event types
  // aggregate together, and both scoped to s2/arena.
  ev("graphics_diagnostic", PARITY_T0 + 15_000, {
    sessionId: "s2",
    sceneId: "arena",
    severity: "error",
    category: "shader-compile",
    backend: "webgl2",
    position: [2, 0, 3],
  }),
  ev("runtime_error", PARITY_T0 + 16_000, {
    sessionId: "s2",
    sceneId: "arena",
    kind: "error",
    message: "boom",
    position: [2.5, 0.4, 3.2],
  }),
  // xr_boundary_proximity (#157, ADR 0048): one approach in s1/lobby and two in
  // s2/arena. The two s2 approaches bin to the same voxel (4,0,1) at cellSize 1
  // ([4.2,0,1.1] and [4.6,0.3,1.8]), proving the per-approach position voxel-bins
  // and rolls up. durationMs lands in the shared `visible_ms` column, so
  // `near_ms` sums 500+300=800 for s2 and 100 for s1. Only a coarse position +
  // duration — never boundary geometry.
  ev("xr_boundary_proximity", PARITY_T0 + 9_000, {
    position: [0, 0, 0],
    durationMs: 100,
  }),
  ev("xr_boundary_proximity", PARITY_T0 + 17_000, {
    sessionId: "s2",
    sceneId: "arena",
    position: [4.2, 0, 1.1],
    durationMs: 500,
  }),
  ev("xr_boundary_proximity", PARITY_T0 + 18_000, {
    sessionId: "s2",
    sceneId: "arena",
    position: [4.6, 0.3, 1.8],
    durationMs: 300,
  }),
  // custom (ADR 0051 §5): the discovered custom-event vocabulary. Three
  // `add_to_cart` events across both sessions and one `level_complete`, with
  // deliberately uneven props — `gift` appears on only one payload and `sku`
  // arrives once as an explicit null, so the fold proves the union of keys and
  // that an optional null does not turn a known kind into `mixed`.
  ev("custom", PARITY_T0 + 19_000, {
    name: "add_to_cart",
    props: { sku: "box-1", qty: 2 },
  }),
  ev("custom", PARITY_T0 + 20_000, {
    sessionId: "s2",
    sceneId: "arena",
    name: "add_to_cart",
    props: { sku: "box-2", qty: 1, gift: true },
  }),
  ev("custom", PARITY_T0 + 21_000, {
    sessionId: "s2",
    sceneId: "arena",
    name: "add_to_cart",
    props: { sku: null, qty: 3 },
  }),
  ev("custom", PARITY_T0 + 22_000, {
    name: "level_complete",
    props: { level: 3 },
  }),
  ...Object.entries(VARIANT_SESSIONS).flatMap(([sessionId, steps]) =>
    steps.flatMap((step, second) =>
      [step].flat().map((name) =>
        ev("custom", PARITY_T0 + second * 1_000, {
          projectId: PARITY_VARIANT_PROJECT_ID,
          sessionId,
          name,
        }),
      ),
    ),
  ),
];
