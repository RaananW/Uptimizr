import { describe, expect, it, vi } from "vitest";
import type { PanelContext, PanelDataContext } from "@uptimizr/react";
import { builtinPanels } from "../registry";

const { signal } = new AbortController();
/** The read options every panel load passes, so the host can cancel it. */
const withSignal = expect.objectContaining({ signal });

/** Minimal context stub for exercising a panel's `enabled` predicate. */
function ctxWithCameraMode(cameraMode: "viewer" | "first-person" | undefined): PanelContext {
  return { filters: { window: "24h", cameraMode } } as unknown as PanelContext;
}

describe("builtinPanels — floor-plan panel", () => {
  const panel = builtinPanels.find((p) => p.id === "floor-plan");

  it("is registered with the expected metadata", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBe(true);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("is hidden in the orbit/viewer camera mode and shown otherwise", () => {
    expect(panel?.enabled?.(ctxWithCameraMode("viewer"))).toBe(false);
    expect(panel?.enabled?.(ctxWithCameraMode("first-person"))).toBe(true);
    expect(panel?.enabled?.(ctxWithCameraMode(undefined))).toBe(true);
  });

  it("exposes a clamped cellSize setting (ADR 0039)", () => {
    const cellSize = panel?.settings?.cellSize;
    expect(cellSize).toMatchObject({ type: "number", default: 1, min: 0.25, max: 5, step: 0.25 });
  });

  it("loads the floor plan at the resolved cellSize setting", async () => {
    const cameraPositionHeatmap = vi.fn().mockResolvedValue([{ gx: 0, gz: 0, count: 1 }]);
    const ctx = {
      surface: "overview",
      params: { scene: "scene-a" },
      settings: { cellSize: 0.5 },
      signal,
      api: { cameraPositionHeatmap },
    } as unknown as PanelDataContext;
    await panel?.load?.(ctx);
    expect(cameraPositionHeatmap).toHaveBeenCalledWith(
      expect.objectContaining({ cellSize: 0.5 }),
      withSignal,
    );
  });
});

/** Build a load-context stub with stubbed collector methods for the world panel. */
function loadCtx(opts: {
  scene?: string;
  voxels?: unknown[];
  scenes?: { scene_id: string }[];
  proxyMeshes?: { name: string }[];
  /** The selected scene's named regions, read for the panel's hover labels. */
  regions?: { regionId: string; label: string; bounds: number[] }[];
}): {
  ctx: PanelDataContext;
  worldHeatmap: ReturnType<typeof vi.fn>;
  worldHeatmapStats: ReturnType<typeof vi.fn>;
  scenes: ReturnType<typeof vi.fn>;
  sceneRepresentation: ReturnType<typeof vi.fn>;
  sceneRegions: ReturnType<typeof vi.fn>;
} {
  const worldHeatmap = vi.fn().mockResolvedValue(opts.voxels ?? []);
  const worldHeatmapStats = vi.fn().mockResolvedValue({ cellSize: 0.5, cells: 0, hits: 0 });
  const scenes = vi.fn().mockResolvedValue(opts.scenes ?? []);
  const sceneRepresentation = vi
    .fn()
    .mockResolvedValue({ proxy: { meshes: opts.proxyMeshes ?? [] } });
  const sceneRegions = vi.fn().mockResolvedValue(opts.regions ?? []);
  const ctx = {
    surface: "overview",
    params: opts.scene ? { scene: opts.scene } : {},
    settings: { cellSize: 0.5 },
    signal,
    api: { worldHeatmap, worldHeatmapStats, scenes, sceneRepresentation, sceneRegions },
  } as unknown as PanelDataContext;
  return { ctx, worldHeatmap, worldHeatmapStats, scenes, sceneRepresentation, sceneRegions };
}

describe("builtinPanels — world-heatmap panel", () => {
  const panel = builtinPanels.find((p) => p.id === "world-heatmap-3d");

  it("is registered as a full-width, client-only panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(2);
    expect(panel?.clientOnly).toBe(true);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
    // Always visible — no camera-mode gate, unlike the floor plan.
    expect(panel?.enabled).toBeUndefined();
  });

  it("loads voxels and resolves the proxy backdrop from the selected scene", async () => {
    const { ctx, sceneRepresentation, scenes } = loadCtx({
      scene: "scene-a",
      voxels: [{ vx: 0, vy: 0, vz: 0, count: 3 }],
      proxyMeshes: [{ name: "Floor" }],
    });
    const data = (await panel?.load?.(ctx)) as { voxels: unknown[]; proxyMeshes: unknown[] };
    expect(data.voxels).toHaveLength(1);
    expect(data.proxyMeshes).toEqual([{ name: "Floor" }]);
    expect(sceneRepresentation).toHaveBeenCalledWith("scene-a", withSignal);
    // A selected scene short-circuits the whole-building scene-list lookup.
    expect(scenes).not.toHaveBeenCalled();
  });

  it("reads the selected scene's regions for the hover labels, and skips them otherwise", async () => {
    // Regions are keyed per scene (ADR 0051 §2), so they are only meaningful
    // when one is selected — "All scenes" has no single vocabulary to label with.
    const selected = loadCtx({ scene: "scene-a", regions: [] });
    await panel?.load?.(selected.ctx);
    expect(selected.sceneRegions).toHaveBeenCalledWith("scene-a", withSignal);

    const allScenes = loadCtx({ scenes: [{ scene_id: "a" }] });
    await panel?.load?.(allScenes.ctx);
    expect(allScenes.sceneRegions).not.toHaveBeenCalled();
  });

  it("merges every active scene's proxy when none is selected (ADR 0040)", async () => {
    const { ctx, scenes, sceneRepresentation } = loadCtx({
      scenes: [{ scene_id: "a" }, { scene_id: "b" }],
    });
    sceneRepresentation.mockImplementation((id: string) =>
      Promise.resolve({
        proxy: { meshes: id === "a" ? [{ name: "Floor" }] : [{ name: "TowerL2" }] },
      }),
    );
    const data = (await panel?.load?.(ctx)) as { proxyMeshes: unknown[] };
    expect(scenes).toHaveBeenCalled();
    expect(sceneRepresentation).toHaveBeenCalledWith("a", withSignal);
    expect(sceneRepresentation).toHaveBeenCalledWith("b", withSignal);
    expect(data.proxyMeshes).toEqual([{ name: "Floor" }, { name: "TowerL2" }]);
  });

  it("de-dupes a mesh shared by two areas (a bridging ramp)", async () => {
    const { ctx } = loadCtx({
      scenes: [{ scene_id: "tower-l1" }, { scene_id: "tower-l2" }],
      // Both areas register the ramp that bridges them — it must appear once.
      proxyMeshes: [{ name: "Ramp" }],
    });
    const data = (await panel?.load?.(ctx)) as { proxyMeshes: unknown[] };
    expect(data.proxyMeshes).toEqual([{ name: "Ramp" }]);
  });

  it("draws no backdrop when no scene is registered", async () => {
    const { ctx, sceneRepresentation } = loadCtx({ scenes: [] });
    const data = (await panel?.load?.(ctx)) as { proxyMeshes: unknown[] };
    expect(sceneRepresentation).not.toHaveBeenCalled();
    expect(data.proxyMeshes).toEqual([]);
  });
});

/** A load-context stub exposing a single stubbed collector method. */
function apiCtx(method: string, result: unknown, params: Record<string, unknown> = {}) {
  const fn = vi.fn().mockResolvedValue(result);
  const ctx = {
    surface: "overview",
    params,
    signal,
    api: { [method]: fn },
  } as unknown as PanelDataContext;
  return { ctx, fn };
}

/** Generic load-context stub: an api bag + params, for the remaining panels. */
function makeCtx(opts: {
  surface?: "overview" | "session";
  sessionId?: string;
  params?: Record<string, unknown>;
  api: Record<string, unknown>;
  capabilities?: { hasFirstPerson: boolean };
  settings?: Record<string, unknown>;
}): PanelDataContext {
  return {
    surface: opts.surface ?? "overview",
    sessionId: opts.sessionId,
    params: opts.params ?? {},
    signal,
    api: opts.api,
    capabilities: opts.capabilities ?? { hasFirstPerson: false },
    settings: opts.settings ?? {},
    baseUrl: "http://collector",
    apiKey: "test-key",
  } as unknown as PanelDataContext;
}

describe("builtinPanels — render-scale-truth panel (#71)", () => {
  const panel = builtinPanels.find((p) => p.id === "render-scale-truth");

  it("is registered as a half-width panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBeUndefined();
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("loads the render-scale summary via the collector", async () => {
    const summary = { samples: 3, p50_fps: 60, downscaled_share: 0.5 };
    const { ctx, fn } = apiCtx("renderScale", summary);
    const data = await panel?.load?.(ctx);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(data).toEqual(summary);
  });
});

describe("builtinPanels — mesh-interaction-kinds panel (#72)", () => {
  const panel = builtinPanels.find((p) => p.id === "mesh-interaction-kinds");

  it("is registered as a half-width panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("loads the per-mesh kind breakdown with a row cap", async () => {
    const rows = [{ mesh: "door", kind: "hover", count: 2 }];
    const { ctx, fn } = apiCtx("meshKinds", rows);
    const data = await panel?.load?.(ctx);
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ limit: 200 }), withSignal);
    expect(data).toEqual(rows);
  });
});

describe("builtinPanels — desire-lines panel (#73)", () => {
  const panel = builtinPanels.find((p) => p.id === "desire-lines");

  it("is a client-only, overview-only panel gated to walkable sessions", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBe(true);
    expect(panel?.surfaces).toEqual(["overview"]);
    expect(panel?.enabled?.(ctxWithCameraMode("viewer"))).toBe(false);
    expect(panel?.enabled?.(ctxWithCameraMode("first-person"))).toBe(true);
  });

  it("loads aggregate paths binned on the ground plane", async () => {
    const points = [{ session_id: "s1", ts: 1, gx: 0, gz: 0 }];
    const { ctx, fn } = apiCtx("aggregatePaths", points);
    const data = await panel?.load?.(ctx);
    expect(fn).toHaveBeenCalledWith(
      expect.objectContaining({ cellSize: expect.any(Number) }),
      withSignal,
    );
    expect(data).toEqual(points);
  });
});

describe("builtinPanels — walked-path panel (#92)", () => {
  const panel = builtinPanels.find((p) => p.id === "walked-path");

  function sessionCtx(cameraType: string | undefined, surface = "session"): PanelContext {
    return {
      surface,
      sessionId: "s1",
      filters: { window: "24h", scene: "from-filters" },
      session: cameraType ? { sessionId: "s1", scene: { sceneId: "lobby", cameraType } } : null,
      settings: { colorByHeight: true },
    } as unknown as PanelContext;
  }

  it("is a client-only, session-only panel with a color-by-height toggle", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBe(true);
    expect(panel?.surfaces).toEqual(["session"]);
    expect(panel?.settings?.colorByHeight).toMatchObject({ type: "boolean", default: true });
  });

  it("shows only for sessions recorded with a first-person camera", () => {
    expect(panel?.enabled?.(sessionCtx("free"))).toBe(true);
    expect(panel?.enabled?.(sessionCtx("arc-rotate"))).toBe(false);
    expect(panel?.enabled?.(sessionCtx(undefined))).toBe(false);
    expect(panel?.enabled?.(sessionCtx("free", "overview"))).toBe(false);
  });

  it("loads the session trajectory scoped to the session's recorded scene", async () => {
    const rows = [{ ts: 1, x: 0, y: 1.6, z: 0 }];
    const sessionTrajectory = vi.fn().mockResolvedValue(rows);
    const ctx = {
      ...sessionCtx("free"),
      signal,
      api: { sessionTrajectory },
    } as unknown as PanelDataContext;
    const data = await panel?.load?.(ctx);
    expect(sessionTrajectory).toHaveBeenCalledWith(
      "s1",
      { scene: "lobby", limit: 5000 },
      withSignal,
    );
    expect(data).toEqual(rows);
  });
});

describe("builtinPanels — shell panels ported to the catalog (ADR 0036 completion)", () => {
  const ids = [
    "event-volume",
    "scene-health",
    "engine-diagnostics",
    "rendering-technology",
    "scene-traversal",
    "perf-summary",
    "frame-time",
    "jank",
    "perf-by-device",
    "perf-by-scene",
    "stability",
    "resource-footprint",
    "input-sources",
    "view-direction-heatmap",
    "gaze-heatmap-3d",
    "click-rays-3d",
    "sessions",
  ];

  it("registers every formerly hand-mounted dashboard panel", () => {
    for (const id of ids) {
      expect(
        builtinPanels.find((p) => p.id === id),
        id,
      ).toBeDefined();
    }
  });

  it("keeps the shell-order: health & volume first, sessions last", () => {
    const order = builtinPanels.map((p) => p.id);
    expect(order.indexOf("event-volume")).toBeLessThan(order.indexOf("top-meshes"));
    expect(order.indexOf("perf-summary")).toBeLessThan(order.indexOf("top-meshes"));
    expect(order[order.length - 1]).toBe("sessions");
  });

  it("the event-volume panel bounds an all-time window by the earliest session", async () => {
    const panel = builtinPanels.find((p) => p.id === "event-volume");
    const sessions = vi
      .fn()
      .mockResolvedValue([
        { started_at: "2026-01-01T00:00:00Z" },
        { started_at: "2026-02-01T00:00:00Z" },
      ]);
    const timeseries = vi.fn().mockResolvedValue([{ bucket: 0, events: 1, avg_fps: 60 }]);
    const ctx = {
      surface: "overview",
      params: { scene: "lobby" },
      filters: { window: "all" },
      signal,
      api: { sessions, timeseries },
    } as unknown as PanelDataContext;
    const data = (await panel?.load?.(ctx)) as { buckets: unknown[]; intervalMs: number };
    expect(sessions).toHaveBeenCalledWith(expect.objectContaining({ limit: 100 }), withSignal);
    expect(timeseries).toHaveBeenCalledWith(
      expect.objectContaining({ scene: "lobby", interval: expect.any(Number) }),
      withSignal,
    );
    expect(data.buckets).toHaveLength(1);
    expect(data.intervalMs).toBeGreaterThan(0);
  });

  it("the sessions panel lists sessions unscoped on both surfaces and highlights the open one", async () => {
    const panel = builtinPanels.find((p) => p.id === "sessions");
    expect(panel?.span).toBe(2);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
    const sessionsFn = vi.fn().mockResolvedValue([]);
    const ctx = {
      surface: "session",
      sessionId: "s1",
      params: { scene: "lobby", source: "mouse" },
      signal,
      api: { sessions: sessionsFn },
    } as unknown as PanelDataContext;
    await panel?.load?.(ctx);
    // Not scoped to the open session (it's the list to pick another from) and
    // never filtered by input source.
    expect(sessionsFn).toHaveBeenCalledWith(
      { scene: "lobby", source: undefined, limit: 100 },
      withSignal,
    );
  });

  it("the perf summary scopes to the open session on the session surface", async () => {
    const panel = builtinPanels.find((p) => p.id === "perf-summary");
    const perf = vi.fn().mockResolvedValue(null);
    const ctx = {
      surface: "session",
      sessionId: "s1",
      params: { scene: "lobby", source: "touch" },
      signal,
      api: { perf },
    } as unknown as PanelDataContext;
    await panel?.load?.(ctx);
    expect(perf).toHaveBeenCalledWith(
      { scene: "lobby", source: undefined, session: "s1" },
      withSignal,
    );
  });

  it("the 3D gaze and click-ray panels are client-only, overview-only, with a voxel-size setting", () => {
    for (const id of ["gaze-heatmap-3d", "click-rays-3d"]) {
      const panel = builtinPanels.find((p) => p.id === id);
      expect(panel?.clientOnly, id).toBe(true);
      expect(panel?.surfaces, id).toEqual(["overview"]);
      expect(panel?.settings?.cellSize, id).toMatchObject({ type: "number", default: 0.5 });
    }
  });

  it("scene traversal starts collapsed", () => {
    const panel = builtinPanels.find((p) => p.id === "scene-traversal");
    expect(panel?.collapsible).toBe(true);
    expect(panel?.defaultCollapsed).toBe(true);
  });
});

describe("builtinPanels — navigation-mix panel", () => {
  const panel = builtinPanels.find((p) => p.id === "navigation-mix");

  it("is registered as a half-width panel on both surfaces with no gate", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBeUndefined();
    expect(panel?.surfaces).toEqual(["overview", "session"]);
    expect(panel?.enabled).toBeUndefined();
  });

  it("loads per-kind gestures and drops the source filter", async () => {
    const cameraGestures = vi
      .fn()
      .mockResolvedValue([{ kind: "orbit", gestures: 5, total_ms: 100, avg_ms: 20, max_ms: 40 }]);
    const ctx = makeCtx({ params: { scene: "s", source: "mouse" }, api: { cameraGestures } });
    const data = (await panel?.load?.(ctx)) as unknown[];
    expect(data).toHaveLength(1);
    expect(cameraGestures).toHaveBeenCalledWith(
      expect.objectContaining({ scene: "s", source: undefined }),
      withSignal,
    );
  });
});

describe("builtinPanels — tracking-quality panel (#155)", () => {
  const panel = builtinPanels.find((p) => p.id === "tracking-quality");

  it("is registered as a half-width panel on both surfaces with no gate", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBeUndefined();
    expect(panel?.surfaces).toEqual(["overview", "session"]);
    expect(panel?.enabled).toBeUndefined();
  });

  it("loads per-session degraded-tracking rows and drops the source filter", async () => {
    const trackingQuality = vi.fn().mockResolvedValue([
      {
        session_id: "s1",
        degraded_ms: 1500,
        hand_degraded_ms: 1500,
        controller_degraded_ms: 0,
        degraded_episodes: 2,
        started_at: "2024-06-16 10:00:00.000",
        ended_at: "2024-06-16 10:00:25.000",
      },
    ]);
    const ctx = makeCtx({ params: { scene: "s", source: "hand" }, api: { trackingQuality } });
    const data = (await panel?.load?.(ctx)) as unknown[];
    expect(data).toHaveLength(1);
    expect(trackingQuality).toHaveBeenCalledWith(
      expect.objectContaining({ scene: "s", source: undefined }),
      withSignal,
    );
  });
});

describe("builtinPanels — flow-sankey panel", () => {
  const panel = builtinPanels.find((p) => p.id === "flow-sankey-3d");

  it("is registered as a full-width, client-only panel with help, on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(2);
    expect(panel?.clientOnly).toBe(true);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
    expect(panel?.help).toBeDefined();
  });

  it("loads position-aware links and strips the camera-mode filter (panel owns it)", async () => {
    const flowHeatmap = vi
      .fn()
      .mockResolvedValue([{ azimuth_bin: 0, elevation_bin: 0, mesh: "M", count: 2 }]);
    const scenes = vi.fn().mockResolvedValue([]);
    const sceneRepresentation = vi
      .fn()
      .mockResolvedValue({ proxy: { meshes: [{ name: "Floor" }] } });
    const ctx = makeCtx({
      params: { scene: "scene-a", cameraMode: "first-person" },
      api: { flowHeatmap, scenes, sceneRepresentation },
    });
    const data = (await panel?.load?.(ctx)) as {
      links: unknown[];
      proxyMeshes: unknown[];
      flowQuery: Record<string, unknown>;
    };
    expect(data.links).toHaveLength(1);
    expect(data.proxyMeshes).toEqual([{ name: "Floor" }]);
    // The panel's own walk/orbit/all toggle owns camera mode, so the base query drops it.
    expect(data.flowQuery.cameraMode).toBeUndefined();
    expect(data.flowQuery.scene).toBe("scene-a");
    expect(flowHeatmap).toHaveBeenCalledWith(
      expect.objectContaining({ groupByOrigin: true, cameraMode: undefined, scene: "scene-a" }),
      withSignal,
    );
  });
});

describe("builtinPanels — gaze-click divergence panel", () => {
  const panel = builtinPanels.find((p) => p.id === "gaze-click-divergence-3d");

  it("is registered as a full-width, client-only panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(2);
    expect(panel?.clientOnly).toBe(true);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("loads gaze + click grids at the same cell size so the voxels align", async () => {
    const gazeHeatmap = vi.fn().mockResolvedValue([{ vx: 0, vy: 0, vz: 0, count: 1 }]);
    const worldHeatmap = vi.fn().mockResolvedValue([{ vx: 0, vy: 0, vz: 0, count: 2 }]);
    const scenes = vi.fn().mockResolvedValue([]);
    const sceneRepresentation = vi.fn().mockResolvedValue({ proxy: { meshes: [] } });
    const ctx = makeCtx({
      params: { scene: "scene-a" },
      settings: { cellSize: 0.75 },
      api: { gazeHeatmap, worldHeatmap, scenes, sceneRepresentation },
    });
    const data = (await panel?.load?.(ctx)) as { gaze: unknown[]; click: unknown[] };
    expect(data.gaze).toHaveLength(1);
    expect(data.click).toHaveLength(1);
    const gazeCell = (gazeHeatmap.mock.calls[0]?.[0] as { cellSize: number }).cellSize;
    const clickCell = (worldHeatmap.mock.calls[0]?.[0] as { cellSize: number }).cellSize;
    expect(gazeCell).toBe(clickCell);
    // Both grids honor the panel's resolved voxel-size setting (ADR 0039).
    expect(gazeCell).toBe(0.75);
  });

  it("exposes a clamped voxel-size setting (ADR 0039)", () => {
    expect(panel?.settings?.cellSize).toMatchObject({ type: "number", default: 0.5 });
  });
});

describe("builtinPanels — part-popularity leaderboard panel (#74)", () => {
  const panel = builtinPanels.find((p) => p.id === "mesh-leaderboard");

  it("is registered as a half-width panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBeUndefined();
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("loads the per-mesh source split and trend, deriving a bucket interval from the range", async () => {
    const sources = [{ mesh: "box", source: "mouse", count: 4 }];
    const trend = [{ mesh: "box", bucket: 0, count: 2 }];
    const topMeshesBySource = vi.fn().mockResolvedValue(sources);
    const topMeshesTrend = vi.fn().mockResolvedValue(trend);
    const ctx = makeCtx({
      params: { since: 0, until: 24 * 3600 * 1000 },
      api: { topMeshesBySource, topMeshesTrend },
    });
    const data = (await panel?.load?.(ctx)) as {
      sources: unknown[];
      trend: unknown[];
    };
    expect(data.sources).toEqual(sources);
    expect(data.trend).toEqual(trend);
    const interval = (topMeshesTrend.mock.calls[0]?.[0] as { interval: number }).interval;
    expect(interval).toBeGreaterThan(0);
  });
});

describe("builtinPanels — input-modality split panel (#75)", () => {
  const panel = builtinPanels.find((p) => p.id === "input-modality-split");

  it("is registered as a half-width panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("loads the source breakdown and the most-used shortcuts together", async () => {
    const sources = [{ event_type: "mesh_interaction", source: "mouse", count: 3 }];
    const actions = [{ action: "undo", source: "keyboard", count: 5 }];
    const interactionsBySource = vi.fn().mockResolvedValue(sources);
    const topInputActions = vi.fn().mockResolvedValue(actions);
    const ctx = makeCtx({ api: { interactionsBySource, topInputActions } });
    const data = (await panel?.load?.(ctx)) as { sources: unknown[]; actions: unknown[] };
    expect(data.sources).toEqual(sources);
    expect(data.actions).toEqual(actions);
    expect(topInputActions).toHaveBeenCalledTimes(1);
  });
});

describe("builtinPanels — dead-zone report panel (#76)", () => {
  const panel = builtinPanels.find((p) => p.id === "dead-zone-report");

  it("is registered as a half-width panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("loads coverage at the floor cell size alongside the registered proxy", async () => {
    const coverage = vi.fn().mockResolvedValue([{ vx: 0, vy: 0, vz: 0, count: 1 }]);
    const scenes = vi.fn().mockResolvedValue([]);
    const sceneRepresentation = vi.fn().mockResolvedValue({ proxy: { meshes: [] } });
    const ctx = makeCtx({
      params: { scene: "scene-a" },
      api: { coverage, scenes, sceneRepresentation },
    });
    const data = (await panel?.load?.(ctx)) as { coverage: unknown[]; proxyMeshes: unknown[] };
    expect(data.coverage).toHaveLength(1);
    expect((coverage.mock.calls[0]?.[0] as { cellSize: number }).cellSize).toBe(1);
  });
});

describe("builtinPanels — data-resolution settings (ADR 0039, #79)", () => {
  it("top-meshes exposes a Top N limit setting and loads at the resolved value", async () => {
    const panel = builtinPanels.find((p) => p.id === "top-meshes");
    expect(panel?.settings?.limit).toMatchObject({ type: "number", default: 25, min: 5, max: 100 });
    const topMeshes = vi.fn().mockResolvedValue([]);
    const ctx = makeCtx({ params: {}, settings: { limit: 40 }, api: { topMeshes } });
    await panel?.load?.(ctx);
    expect(topMeshes).toHaveBeenCalledWith(expect.objectContaining({ limit: 40 }), withSignal);
  });

  it("pointer-heatmap exposes a grid-resolution setting and loads at the resolved bins", async () => {
    const panel = builtinPanels.find((p) => p.id === "pointer-heatmap");
    expect(panel?.settings?.bins).toMatchObject({ type: "number", default: 50 });
    const pointerHeatmap = vi.fn().mockResolvedValue([]);
    const ctx = makeCtx({ params: {}, settings: { bins: 80 }, api: { pointerHeatmap } });
    await panel?.load?.(ctx);
    expect(pointerHeatmap).toHaveBeenCalledWith(expect.objectContaining({ bins: 80 }), withSignal);
  });

  it("mesh-uv-heatmap loads the mesh list and its view self-fetches at the resolved bins (#149)", async () => {
    const panel = builtinPanels.find((p) => p.id === "mesh-uv-heatmap");
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.clientOnly).toBe(true);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
    expect(panel?.settings?.bins).toMatchObject({ type: "number", default: 50 });

    // `load` fetches the top meshes to populate the picker.
    const topMeshes = vi.fn().mockResolvedValue([{ mesh: "Box", count: 9 }]);
    const meshUvHeatmap = vi.fn().mockResolvedValue([{ gx: 1, gy: 1, count: 3 }]);
    const ctx = makeCtx({ params: {}, settings: { bins: 60 }, api: { topMeshes, meshUvHeatmap } });
    const meshes = await panel?.load?.(ctx);
    expect(topMeshes).toHaveBeenCalled();
    expect(meshes).toEqual([{ mesh: "Box", count: 9 }]);

    // The rendered view threads a `fetchHeatmap(mesh)` that hits the UV endpoint
    // with the required `mesh` + resolved `bins`.
    const el = panel?.render?.({ data: meshes, ctx } as never) as {
      props: { fetchHeatmap: (mesh: string, signal: AbortSignal) => Promise<unknown> };
    };
    await el.props.fetchHeatmap("Box", signal);
    expect(meshUvHeatmap).toHaveBeenCalledWith(
      expect.objectContaining({ mesh: "Box", bins: 60 }),
      withSignal,
    );
  });

  it("camera-dome exposes a direction-resolution setting and loads at the resolved bins", async () => {
    const panel = builtinPanels.find((p) => p.id === "camera-dome-3d");
    expect(panel?.settings?.bins).toMatchObject({ type: "number", default: 36, step: 6 });
    const cameraHeatmap = vi.fn().mockResolvedValue([]);
    const ctx = makeCtx({ params: {}, settings: { bins: 48 }, api: { cameraHeatmap } });
    await panel?.load?.(ctx);
    expect(cameraHeatmap).toHaveBeenCalledWith(expect.objectContaining({ bins: 48 }), withSignal);
  });

  it("world-heatmap exposes a voxel-size setting and loads at the resolved cellSize", async () => {
    const panel = builtinPanels.find((p) => p.id === "world-heatmap-3d");
    expect(panel?.settings?.cellSize).toMatchObject({ type: "number", default: 0.5, unit: "m" });
    const { ctx, worldHeatmap } = loadCtx({ scene: "scene-a" });
    await panel?.load?.(ctx);
    expect(worldHeatmap).toHaveBeenCalledWith(
      expect.objectContaining({ cellSize: 0.5 }),
      withSignal,
    );
  });

  it("flow-sankey exposes a max-links setting", () => {
    const panel = builtinPanels.find((p) => p.id === "flow-sankey-3d");
    expect(panel?.settings?.maxLinks).toMatchObject({ type: "number", default: 80, max: 200 });
  });
});

describe("builtinPanels — performance distribution panel (#77)", () => {
  const panel = builtinPanels.find((p) => p.id === "perf-distribution");

  it("is registered as a half-width panel on both surfaces", () => {
    expect(panel).toBeDefined();
    expect(panel?.span).toBe(1);
    expect(panel?.surfaces).toEqual(["overview", "session"]);
  });

  it("loads the percentile bands and the per-session FPS histogram together", async () => {
    const distribution = { samples: 4, sessions: 4, p05_fps: 30, p50_fps: 60, p95_fps: 72 };
    const histogram = [{ bucket: 50, sessions: 3 }];
    const perfDistribution = vi.fn().mockResolvedValue(distribution);
    const fpsHistogram = vi.fn().mockResolvedValue(histogram);
    const ctx = makeCtx({ api: { perfDistribution, fpsHistogram } });
    const data = (await panel?.load?.(ctx)) as { distribution: unknown; histogram: unknown[] };
    expect(data.distribution).toEqual(distribution);
    expect(data.histogram).toEqual(histogram);
  });
});
