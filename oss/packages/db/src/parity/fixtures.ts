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

/** The main fixture project. Suites outside this package count its events, so add to it with care. */
export const PARITY_PROJECT_ID = "parity-project";

/**
 * A second project with every event channel {@link PARITY_PROJECT_ID} leaves empty
 * (#321). It is separate so that a new channel changes the goldens of this project
 * only, and none of the many tests that read the first one.
 */
export const PARITY_CHANNELS_PROJECT_ID = "parity-channels";

/**
 * A third, tiny project for the variant leaderboard's comparison (#365), which
 * needs more sessions than the others have. No other case reads it.
 */
export const PARITY_VARIANT_PROJECT_ID = "parity-variants";

/**
 * A fourth project with one session that walks back to where it started. The camera
 * stands on the ground axis in the main project, so its `y` and `z` are 0 there, and a
 * swapped or dropped axis would not show. Here all three differ and some are negative.
 */
export const PARITY_WALK_PROJECT_ID = "parity-walk";

/** Base timestamp: a whole-minute boundary so the 60 s time bucket is exact. */
export const PARITY_T0 = Date.UTC(2024, 5, 16, 10, 0, 0);

/** Tight window covering every fixture event (spans T0 .. T0 + 22 s). */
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

/** An event of {@link PARITY_CHANNELS_PROJECT_ID}, `seconds` after T0, in scene `hall`. */
function ch(
  sessionId: string,
  type: string,
  seconds: number,
  extra: Record<string, unknown> = {},
): AnyEvent {
  return ev(type, PARITY_T0 + seconds * 1_000, {
    projectId: PARITY_CHANNELS_PROJECT_ID,
    sessionId,
    sceneId: "hall",
    ...extra,
  });
}

/**
 * The sessions of {@link PARITY_CHANNELS_PROJECT_ID}. Some values are there to catch
 * an engine that differs: durations with a fraction just below a band's edge, and
 * optional fields that are left out.
 */
const CHANNEL_EVENTS: readonly AnyEvent[] = [
  // --- d1: a desktop visit that runs into trouble, and ends 2 s after an FPS dip ---
  ch("d1", "session_start", 0, {
    device: {
      engine: "webgpu",
      isMobile: false,
      renderer: "Apple M3",
      browser: "Chrome",
      os: "macOS",
    },
  }),
  ch("d1", "asset_load", 0.5, { name: "hall.glb", loadMs: 999.5 }),
  ch("d1", "scene_change", 1),
  ch("d1", "camera_sample", 1.5, { position: [0, 0, 0], direction: [1, 0.2, 0.1] }),
  // The door is 2.5 units from where the camera stands, the lamp 1.5 from its next position.
  ch("d1", "mesh_interaction", 2, {
    mesh: "door",
    kind: "hover",
    point: [1.5, 0, 2],
    source: "mouse",
  }),
  ch("d1", "mesh_interaction", 2.5, {
    mesh: "door",
    kind: "pick",
    point: [1.5, 0, 2],
    source: "mouse",
  }),
  ch("d1", "mesh_interaction", 2.7, {
    mesh: "door",
    kind: "pick",
    point: [1.5, 0, 2],
    source: "mouse",
  }),
  ch("d1", "hover_dwell", 3, { mesh: "door", dwellMs: 900, source: "mouse" }),
  ch("d1", "hover_dwell", 3.5, { mesh: "door", dwellMs: 300, source: "mouse" }),
  ch("d1", "hover_dwell", 3.7, { mesh: "lamp", dwellMs: 250, source: "mouse" }),
  ch("d1", "camera_sample", 4, { position: [3, 0, 0], direction: [0.1, 0.2, 1] }),
  ch("d1", "mesh_interaction", 4.5, {
    mesh: "lamp",
    kind: "drag",
    point: [3, 0, 1.5],
    source: "touch",
  }),
  ch("d1", "mesh_visibility", 5, {
    mesh: "door",
    visibleMs: 5000,
    centeredMs: 2000,
    maxScreenFraction: 0.5,
  }),
  ch("d1", "mesh_visibility", 5.2, {
    mesh: "sign",
    visibleMs: 3000,
    centeredMs: 1000,
    maxScreenFraction: 0.2,
  }),
  // Three clicks on the door in one 2 s window, then one that hits nothing.
  ch("d1", "pointer_down", 6, { screen: [0.5, 0.5], hitMesh: "door", button: 0, source: "mouse" }),
  ch("d1", "pointer_up", 6.1, { screen: [0.5, 0.5], hitMesh: "door", button: 0, source: "mouse" }),
  ...[6.2, 6.5, 6.9].map((seconds) =>
    ch("d1", "pointer_click", seconds, {
      screen: [0.5, 0.5],
      hitMesh: "door",
      button: 0,
      source: "mouse",
    }),
  ),
  ch("d1", "pointer_click", 7.5, { screen: [0.1, 0.1], button: 0, source: "mouse" }),
  ch("d1", "input_action", 8, { action: "rotate-left", code: "KeyA", source: "keyboard" }),
  ch("d1", "input_action", 8.5, { action: "rotate-left", code: "KeyA", source: "keyboard" }),
  ch("d1", "input_action", 9, { action: "reset", button: 1, source: "gamepad" }),
  ch("d1", "camera_gesture", 9.5, { kind: "orbit", durationMs: 500, orbitDeg: 40 }),
  ch("d1", "camera_gesture", 10, { kind: "orbit", durationMs: 300, orbitDeg: 20 }),
  ch("d1", "camera_gesture", 10.5, { kind: "zoom", durationMs: 200, zoomRatio: 1.5 }),
  ch("d1", "compile_stall", 11, { phase: "shader", durationMs: 120 }),
  ch("d1", "compile_stall", 11.5, { phase: "shader", durationMs: 40 }),
  ch("d1", "compile_stall", 12, { durationMs: 10 }),
  ch("d1", "resource_sample", 12.5, {
    jsHeapBytes: 100,
    textureBytes: 1000,
    geometryBytes: 10,
    triangles: 200,
    vertices: 300,
  }),
  // Without geometryBytes and vertices, which must not count as 0.
  ch("d1", "resource_sample", 13, { jsHeapBytes: 300, textureBytes: 3000, triangles: 400 }),
  ch("d1", "capability_change", 13.5, { kind: "graphics-backend", from: "webgpu", to: "webgl2" }),
  ch("d1", "capability_change", 14, { kind: "quality" }),
  ch("d1", "context_lost", 14.5, { reason: "gpu-reset" }),
  ch("d1", "context_restored", 14.8),
  ch("d1", "viewport_resize", 15, { width: 1280, height: 720, dpr: 1.5 }),
  ch("d1", "visibility_change", 15.5, { state: "hidden" }),
  ch("d1", "focus_change", 16, { focused: false }),
  ch("d1", "node_transform", 16.5, {
    nodeId: "guard",
    position: [1, 0, 3],
    rotation: [0, 0.6, 0, 0.8],
  }),
  ch("d1", "node_transform", 16.6, {
    nodeId: "guard",
    boneId: "hand",
    childPath: "Body/Hand",
    position: [0, 0.25, 0],
    rotation: [0, 0, 0, 1],
    scale: [1, 2, 1],
  }),
  ch("d1", "scene_change", 17, { sceneId: "attic" }),
  ch("d1", "frame_perf", 18, { sceneId: "attic", fps: 20, frameTimeMs: 50 }),
  ch("d1", "session_end", 20, { sceneId: "attic", durationMs: 20_000, reason: "unload" }),

  // --- d2: a phone that loads for long, never interacts, and ends after a stall ---
  ch("d2", "session_start", 0, {
    device: {
      engine: "webgl2",
      isMobile: true,
      renderer: "Adreno 750",
      browser: "Firefox",
      os: "Android",
    },
  }),
  ch("d2", "asset_load", 0.5, { name: "hall.glb", loadMs: 2999.5 }),
  // Only a session's first load counts for its band.
  ch("d2", "asset_load", 0.8, { name: "attic.glb", loadMs: 9000 }),
  ch("d2", "scene_change", 1),
  ch("d2", "scene_change", 2, { sceneId: "attic" }),
  ch("d2", "scene_change", 3),
  ch("d2", "resource_sample", 4, {
    jsHeapBytes: 500,
    textureBytes: 5000,
    geometryBytes: 30,
    triangles: 600,
    vertices: 700,
  }),
  ch("d2", "frame_perf", 5, { fps: 60, frameTimeMs: 16 }),
  ch("d2", "compile_stall", 5.5, { phase: "pipeline", durationMs: 150 }),
  ch("d2", "session_end", 6),

  // --- x1: a headset, with controllers and hands ---
  ch("x1", "session_start", 0, { device: { engine: "webgpu" } }),
  ch("x1", "asset_load", 0.5, { name: "hall.glb", loadMs: 3500 }),
  ch("x1", "camera_sample", 1, { position: [0, 0, 0], direction: [-1, 0.2, 0.1] }),
  ch("x1", "mesh_interaction", 2, {
    mesh: "lever",
    kind: "select",
    point: [0, 1.5, 2],
    source: "xr-controller",
    handedness: "right",
  }),
  // A teleport sends both of these (ADR 0025). It has no point, so no distance either.
  ch("x1", "mesh_interaction", 3, { mesh: "floor", kind: "teleport", source: "xr-controller" }),
  ch("x1", "camera_gesture", 3.1, { kind: "fly", durationMs: 100, source: "xr-controller" }),
  ch("x1", "camera_gesture", 4, { kind: "fly", durationMs: 1200, source: "xr-controller" }),
  ch("x1", "camera_gesture", 5, { kind: "navigate", durationMs: 800, source: "hand" }),
  ch("x1", "capability_change", 6, {
    kind: "tracking",
    from: "tracked",
    to: "degraded",
    source: "hand",
    durationMs: 400,
  }),
  ch("x1", "capability_change", 7, {
    kind: "tracking",
    from: "tracked",
    to: "degraded",
    source: "xr-controller",
    durationMs: 250,
  }),
  ch("x1", "ar_placement", 8, {
    mesh: "chair",
    position: [1, 0, 1],
    surface: "floor",
    attempts: 1,
    timeToPlaceMs: 1999.5,
    scale: 1,
    final: true,
  }),

  // --- a1: AR on a phone, which only places things ---
  ch("a1", "session_start", 0, { device: { engine: "webgl2" } }),
  ch("a1", "asset_load", 0.5, { name: "chair.glb", loadMs: 6000 }),
  ch("a1", "ar_placement", 1, {
    mesh: "chair",
    position: [0, 0, 1],
    surface: "floor",
    attempts: 1,
    timeToPlaceMs: 500,
    scale: 0.5,
    final: false,
  }),
  ch("a1", "ar_placement", 2, {
    mesh: "chair",
    position: [0, 1, 2],
    surface: "wall",
    attempts: 3,
    timeToPlaceMs: 4500,
    scale: 2,
    final: false,
  }),
  ch("a1", "ar_placement", 3, {
    mesh: "chair",
    position: [1, 0, 2],
    attempts: 2,
    timeToPlaceMs: 4100.5,
    scale: 1.25,
    final: true,
  }),
  ch("a1", "session_end", 4),
];

/** An event of {@link PARITY_WALK_PROJECT_ID}, `seconds` after T0, in scene `court`. */
function walk(type: string, seconds: number, extra: Record<string, unknown> = {}): AnyEvent {
  return ev(type, PARITY_T0 + seconds * 1_000, {
    projectId: PARITY_WALK_PROJECT_ID,
    sessionId: "w1",
    visitorId: "visitor-w1",
    sceneId: "court",
    ...extra,
  });
}

/**
 * The session of {@link PARITY_WALK_PROJECT_ID}. Two durations are extreme: a load
 * over 2^63, which no signed 64-bit integer holds, and the smallest number there is. The
 * load stays below 2^64, because ClickHouse can't read any field of a payload that has a
 * larger integer in it.
 */
const WALK_EVENTS: readonly AnyEvent[] = [
  walk("session_start", 0, { device: { engine: "webgpu" } }),
  walk("asset_load", 0.5, { name: "court.glb", loadMs: 1e19 }),
  walk("camera_sample", 1, { position: [1.5, 1.75, -3.25], direction: [1, 2, 2] }),
  walk("frame_perf", 2, { fps: 50, frameTimeMs: 20, position: [-2.5, -0.5, 5.25] }),
  walk("camera_sample", 3, { position: [-2.5, -0.5, 5.25], direction: [-1, -2, -2] }),
  // Seen from the second position, as it says nothing about its own ray.
  walk("pointer_click", 4, {
    screen: [0.5, 0.5],
    hitPoint: [-4.5, -1.5, 2.25],
    hitMesh: "gate",
    button: 0,
    source: "mouse",
  }),
  // Back in the first cell, where the last sample stays.
  walk("camera_sample", 5, { position: [1.25, 2.25, -3.75], direction: [1, 2, 2] }),
  walk("camera_sample", 6, { position: [1.75, 2, -3.5], direction: [2, 2, -1] }),
  walk("frame_perf", 6.2, { fps: 40, frameTimeMs: 25, position: [1.25, 2.25, -3.75] }),
  walk("frame_perf", 6.4, { fps: 30, frameTimeMs: 33, position: [1.75, 2, -3.5] }),
  walk("pointer_click", 7, {
    ray: { origin: [2.5, 1.25, -1.5], direction: [2, 2, -1] },
    hitPoint: [6.5, -0.75, -2.25],
    hitMesh: "bell",
    source: "xr-controller",
  }),
  walk("xr_boundary_proximity", 8, { position: [-2.25, -1.5, 3.5], durationMs: 200 }),
  walk("runtime_error", 9, { kind: "error", message: "boom", position: [2.5, -1.25, -4.5] }),
  walk("ar_placement", 10, {
    mesh: "statue",
    position: [1, 0, 1],
    surface: "floor",
    attempts: 1,
    timeToPlaceMs: Number.MIN_VALUE,
    scale: 1,
    final: true,
  }),
];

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
 * Two sessions across two scenes, followed by the sessions of the other projects.
 * Together they hold every event type, which `parityCoverage.test.ts` checks.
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
  ...CHANNEL_EVENTS,
  ...WALK_EVENTS,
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
