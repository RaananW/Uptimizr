/**
 * Events that repeat on purpose: the same mesh with two input sources, the same GPU on two
 * systems, two camera samples in one millisecond, and so on. For tests that ask whether a result
 * tells its rows apart, which needs rows that agree in all but one column.
 *
 * Not a test file — the filename has no `.test.` segment, so Vitest does not collect it.
 */

import type { AnyEvent } from "@uptimizr/schema";

export const VARIED_PROJECT_ID = "varied";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DAYS = 21;
const T0 = Date.UTC(2026, 0, 1);

/** Whole days, so that the insights can bucket them. */
export const VARIED_RANGE = { since: T0, until: T0 + DAYS * DAY } as const;

/** A session every request that needs one can name: the first of the first day. */
export const VARIED_SESSION_ID = "d0-0";

const DEVICES = [
  { engine: "webgl2", isMobile: false, renderer: "Apple GPU", browser: "Safari", os: "macOS" },
  { engine: "webgl2", isMobile: true, renderer: "Apple GPU", browser: "Safari", os: "iOS" },
  { engine: "webgl2", isMobile: false, renderer: "Apple GPU", browser: "Chrome", os: "macOS" },
  { engine: "webgpu", isMobile: false, renderer: "Apple GPU", browser: "Chrome", os: "macOS" },
  // An iPad that asks for desktop pages reports macOS, so only the mobile flag gives it away.
  { engine: "webgl2", isMobile: true, renderer: "Apple GPU", browser: "Safari", os: "macOS" },
  { engine: "webgl2", isMobile: true, renderer: "Adreno 750", browser: "Chrome", os: "Android" },
  {},
];
const GRAPHICS = [
  { api: "webgpu", backend: "metal", apiVersion: "1.0", shadingLanguage: "wgsl" },
  { api: "webgpu", backend: "vulkan", apiVersion: "1.0", shadingLanguage: "wgsl" },
  { api: "webgl2", backend: "opengl", apiVersion: "3.0", shadingLanguage: "glsl-es" },
  { api: "webgl2", backend: "opengl", apiVersion: "3.0", shadingLanguage: "wgsl" },
  { api: "webgl2", backend: "opengl", apiVersion: "2.0", shadingLanguage: "glsl-es" },
  undefined,
];
const SCENES = ["lobby", "arena", "attic"];
const MESHES = ["door", "lamp", "statue", "lever"];
const SOURCES = ["mouse", "touch", "xr-controller", "hand"];
const KINDS = ["pick", "hover", "select"];

/** Sessions on a day: two, but more on day 9, and more for good from day 15. */
function sessionsOn(day: number): number {
  return day === 9 ? 12 : day >= 15 ? 7 : 2 + (day % 2);
}

function sessionEvents(day: number, index: number, seed: number): AnyEvent[] {
  const start = T0 + day * DAY + 9 * HOUR + index * 600_000;
  const pick = <T>(values: readonly T[], shift = 0): T => values[(seed + shift) % values.length]!;
  const scene = pick(SCENES);
  const event = (type: string, ms: number, fields: Record<string, unknown> = {}) =>
    ({
      type,
      projectId: VARIED_PROJECT_ID,
      sessionId: `d${day}-${index}`,
      sceneId: scene,
      ts: start + ms,
      sdkVersion: "0.1.0",
      ...fields,
    }) as AnyEvent;
  const repeat = <T>(count: number, make: (step: number) => T): T[] =>
    Array.from({ length: count }, (_, step) => make(step));

  return [
    event("session_start", 0, {
      scene: { cameraName: "cam", meshCount: 4, cameraType: pick(["arc-rotate", "free"]) },
      user: { id: `u-${seed % 9}` },
      device: pick(DEVICES),
      ...(pick(GRAPHICS) && { graphics: pick(GRAPHICS) }),
    }),
    event("asset_load", 500, { name: "hall.glb", loadMs: 900 * (1 + (seed % 5)) }),
    // Two samples in one millisecond, two cells apart.
    ...repeat(3, (step) =>
      event("camera_sample", 1_000 + Math.floor(step / 2) * 1_000, {
        position: [step * 2 + 0.5, 1.6, (seed % 5) - 1.5],
        direction: [1, 0.2, (seed % 3) - 1],
      }),
    ),
    // Two bursts on one mesh, in windows of their own.
    ...repeat(3 + (seed % 3), (step) =>
      event("pointer_click", 4_000 + step * 100, {
        screen: [0.5, 0.5],
        hitPoint: [1, 1, 1],
        hitMesh: pick(MESHES),
        button: 0,
        source: pick(SOURCES),
      }),
    ),
    ...repeat(3 + (seed % 2), (step) =>
      event("pointer_click", 20_000 + step * 100, {
        screen: [0.4, 0.6],
        hitPoint: [1, 1, 1],
        hitMesh: pick(MESHES),
        button: 0,
        source: pick(SOURCES, 1),
      }),
    ),
    event("pointer_click", 22_000, { screen: [0.1, 0.1], button: 0, source: pick(SOURCES) }),
    ...repeat(1 + (seed % 4), (step) =>
      event("mesh_interaction", 30_000 + step * 500, {
        mesh: pick(MESHES, step),
        kind: pick(KINDS, step * 2),
        point: [step * 3, 1, 2],
        source: pick(SOURCES, step),
      }),
    ),
    event("hover_dwell", 33_000, { mesh: pick(MESHES), dwellMs: 100 + seed, source: "mouse" }),
    event("mesh_visibility", 34_000, {
      mesh: pick(MESHES, 1),
      visibleMs: 1_000 + seed * 10,
      centeredMs: 500,
      maxScreenFraction: 0.4,
    }),
    ...repeat(1 + (seed % 3), (step) =>
      event("input_action", 35_000 + step * 200, {
        action: pick(["rotate-left", "reset"], step),
        source: pick(["keyboard", "gamepad"], seed % 5),
      }),
    ),
    event("camera_gesture", 36_000, {
      kind: pick(["orbit", "fly", "navigate"]),
      durationMs: 100 + seed,
      source: pick(SOURCES),
    }),
    event("compile_stall", 37_000, { phase: pick(["shader", "pipeline"]), durationMs: 50 + seed }),
    event("capability_change", 38_000, {
      kind: pick(["quality", "graphics-backend"]),
      ...(seed % 3 > 0 && { from: pick(["high", "webgpu", "medium"]) }),
      ...(seed % 5 > 0 && { to: pick(["low", "webgl2"], seed % 3) }),
      source: pick(SOURCES),
      durationMs: 100 + seed,
    }),
    event("capability_change", 38_500, {
      kind: "tracking",
      from: "tracked",
      to: "degraded",
      source: "hand",
      durationMs: 200 + seed,
    }),
    event("graphics_diagnostic", 39_000, {
      severity: pick(["error", "warning"]),
      category: pick(["shader-compile", "validation"], seed % 3),
      ...(seed % 4 > 0 && { backend: pick(["webgl2", "webgpu"], seed % 5) }),
    }),
    event("ar_placement", 40_000, {
      mesh: "chair",
      position: [0, 0, 1],
      surface: pick(["floor", "wall", "table"]),
      attempts: 1 + (seed % 3),
      timeToPlaceMs: 500 * (1 + (seed % 6)),
      scale: 1,
      final: true,
    }),
    event("xr_boundary_proximity", 41_000, { position: [1, 0, seed % 4], durationMs: 100 + seed }),
    event("custom", 42_000, {
      name: pick(["add_to_cart", "level_complete", "share"]),
      props: { step: seed },
    }),
    ...repeat(2 + (seed % 3), (step) =>
      event("scene_change", 43_000 + step * 1_000, {
        sceneId: pick(SCENES, step * (1 + (day % 2))),
      }),
    ),
    event("frame_perf", 50_000, { fps: 30 + (seed % 31), frameTimeMs: 16, position: [1, 1, 1] }),
    event("runtime_error", 51_000, { kind: "error", message: "boom", position: [1, 1, 1] }),
    event("session_end", 60_000, { durationMs: 60_000, reason: "unload" }),
  ];
}

export const VARIED_EVENTS: readonly AnyEvent[] = (() => {
  let seed = 0;
  return Array.from({ length: DAYS }, (_, day) =>
    Array.from({ length: sessionsOn(day) }, (_, index) => sessionEvents(day, index, seed++)).flat(),
  ).flat();
})();
