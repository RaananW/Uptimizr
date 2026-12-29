import { describe, expect, it, vi } from "vitest";
import { LIMITS } from "@uptimizr/schema";
import type { AnyEvent } from "@uptimizr/schema";
import type { AgentAuditEntry, ResolvedApiKey } from "@uptimizr/db";
import { buildApp } from "../app.js";
import type { CollectorConfig } from "../config.js";
import type { CollectorStore } from "../store.js";

const config: CollectorConfig = {
  host: "127.0.0.1",
  port: 0,
  corsOrigins: [],
  visitorHashSecret: "test-secret",
  enableRawSessionRetention: false,
  liveWindowMs: 30_000,
  liveTokenSecret: "test-live-secret",
  liveTokenSecretIsDedicated: true,
  liveTokenTtlMs: 900_000,
  liveMaxConnections: 200,
  livePresenceIntervalMs: 2_000,
  rateLimitMax: 1000,
  rateLimitWindowMs: 60_000,
  ingestRateLimitMax: 1000,
  ingestRateLimitWindowMs: 60_000,
  trustProxy: false,
  bodyLimit: 1_048_576,
  cspMode: "strict",
  auditRetentionDays: 30,
  eventRetentionDays: 0,
  auditDashboardRequests: false,
  mcpHttpEnabled: false,
  mcpMaxSessions: 50,
  mcpSessionTtlMs: 1_800_000,
  subscriptions: false,
  subscriptionsMaxConcurrent: 4,
  webhookAllowedHosts: [],
};

/**
 * Keys the fake store resolves. `raw-key` additionally holds `query:raw`
 * (#309), `limited-key` carries its own per-key rate limit, and `ingest-key`
 * cannot read at all.
 */
const KEYS: Record<string, ResolvedApiKey> = {
  "valid-key": {
    projectId: "p1",
    keyId: "k-query",
    capabilities: ["query"],
    label: null,
    rateLimit: null,
  },
  "raw-key": {
    projectId: "p1",
    keyId: "k-raw",
    capabilities: ["query", "query:raw"],
    label: "replay-agent",
    rateLimit: null,
  },
  "annotate-key": {
    projectId: "p1",
    keyId: "k-annotate",
    capabilities: ["query", "annotate"],
    label: null,
    rateLimit: null,
  },
  "limited-key": {
    projectId: "p1",
    keyId: "k-limited",
    capabilities: ["query"],
    label: "throttled-agent",
    rateLimit: { max: 2, windowMs: 60_000 },
  },
  "ingest-key": {
    projectId: "p1",
    keyId: "k-ingest",
    capabilities: ["ingest"],
    label: null,
    rateLimit: null,
  },
};

/** Stands in for a store method no test here reaches, and fails loudly if one does. */
const notFaked = (): never => {
  throw new Error("makeStore() does not fake this store method; pass it as an override");
};

function makeStore(overrides: Partial<CollectorStore> = {}): CollectorStore & {
  inserted: AnyEvent[];
  audit: AgentAuditEntry[];
} {
  const inserted: AnyEvent[] = [];
  const audit: AgentAuditEntry[] = [];
  return {
    engine: "duckdb",
    inserted,
    audit,
    resolveApiKey: async (key) => KEYS[key] ?? null,
    recordAudit: async (entry) => {
      audit.push({
        id: `a${audit.length}`,
        projectId: entry.projectId,
        keyId: entry.keyId,
        at: entry.at ?? new Date(),
        surface: entry.surface,
        toolOrPath: entry.toolOrPath,
        params: entry.params,
        rowCount: entry.rowCount ?? null,
        durationMs: entry.durationMs,
        status: entry.status,
      });
    },
    listAudit: async (projectId, opts = {}) =>
      audit
        .filter((row) => row.projectId === projectId)
        .slice(0, opts.limit ?? 100)
        .reverse(),
    pruneAudit: async (cutoffMs) => {
      for (let i = audit.length - 1; i >= 0; i -= 1) {
        if (audit[i]!.at.getTime() < cutoffMs) audit.splice(i, 1);
      }
    },
    projectExists: async (id) => id === "p1",
    insertEvents: async (events) => {
      inserted.push(...events);
    },
    listSessions: async () => [
      {
        session_id: "s1",
        visitor_id: "v1",
        events: 3,
        started_at: "2024-06-16 10:00:00.000",
        ended_at: "2024-06-16 10:05:00.000",
      },
    ],
    pointerHeatmap: async () => [{ gx: 1, gy: 2, count: 5 }],
    meshUvHeatmap: async () => [{ gx: 1, gy: 2, count: 5 }],
    worldHeatmap: async () => [{ vx: 1, vy: 0, vz: -2, count: 7 }],
    worldHeatmapStats: async () => ({ cells: 12, hits: 34 }),
    gazeHeatmap: async () => [{ vx: 3, vy: 1, vz: -1, count: 6 }],
    gazeHeatmapStats: async () => ({ cells: 5, hits: 9 }),
    cameraHeatmap: async () => [],
    clickGazeRays: async () => [
      {
        cam_vx: 0,
        cam_vy: 1,
        cam_vz: 0,
        origin_x: 0.1,
        origin_y: 1.6,
        origin_z: 0.2,
        hit_vx: 2,
        hit_vy: 0,
        hit_vz: -4,
        hit_x: 1.05,
        hit_y: 0.2,
        hit_z: -2.1,
        mesh: "Cube",
        count: 4,
      },
    ],
    flowHeatmap: async () => [{ azimuth_bin: 8, elevation_bin: 15, mesh: "Cube", count: 11 }],
    topMeshes: async () => [{ mesh: "Cube", count: 9 }],
    meshDwell: async () => [
      { mesh: "Cube", visible_ms: 5000, centered_ms: 2000, max_screen_fraction: 0.51, samples: 2 },
    ],
    meshBlindSpots: async () => [
      {
        mesh: "Engraving",
        visible_ms: 12000,
        vis_samples: 3,
        interactions: 0,
        hover_ms: 0,
        hover_episodes: 0,
      },
    ],
    deadClicks: async () => [{ total_clicks: 10, dead_clicks: 3 }],
    rageClicks: async () => [
      { session_id: "s1", mesh: "Button", bucket: 1718532000000, clicks: 4 },
    ],
    hoverDwell: async () => [{ mesh: "Button", dwell_ms: 4200, max_dwell_ms: 1800, episodes: 5 }],
    compileStalls: async () => [
      { phase: "shader", stalls: 7, total_ms: 210, avg_ms: 30, max_ms: 64 },
    ],
    arPlacementTimeToPlace: async () => [{ bucket: 0, placements: 3 }],
    arPlacementAttempts: async () => [{ attempts: 1, placements: 5 }],
    arPlacementSurfaces: async () => [{ surface: "floor", placements: 4, avg_scale: 1 }],
    resourceSummary: async () => [
      {
        samples: 4,
        avg_js_heap_bytes: 50_000_000,
        max_js_heap_bytes: 80_000_000,
        avg_triangles: 150_000,
        max_triangles: 240_000,
        avg_vertices: 110_000,
        max_vertices: 130_000,
        avg_texture_bytes: 2_000_000,
        max_texture_bytes: 3_000_000,
        avg_geometry_bytes: 600_000,
        max_geometry_bytes: 700_000,
      },
    ],
    capabilityChanges: async () => [
      { kind: "graphics-backend", from: "webgpu", to: "webgl2", changes: 12 },
    ],
    cameraGestures: async () => [
      { kind: "orbit", gestures: 9, total_ms: 4500, avg_ms: 500, max_ms: 1200 },
    ],
    perfSummary: async () => [{ samples: 1, avg_fps: 60, min_fps: 55, p50_fps: 60 }],
    perfDistribution: async () => [
      { sessions: 3, samples: 120, p05_fps: 28, p50_fps: 58, p95_fps: 60 },
    ],
    fpsHistogram: async () => [
      { bucket: 50, sessions: 2 },
      { bucket: 60, sessions: 1 },
    ],
    frameTimePercentiles: async () => [{ sessions: 3, samples: 120, p50_ms: 16, p95_ms: 33 }],
    jankRate: async () => [
      { sessions: 3, total_long_frames: 14, median_rate: 2, worst_decile_rate: 5 },
    ],
    perfChurn: async () => [
      { sessions: 10, churn_sessions: 3, fps_churn_sessions: 2, stall_churn_sessions: 1 },
    ],
    perfByDevice: async () => [
      {
        engine: "webgpu",
        is_mobile: "false",
        renderer: "M3",
        // `browser`/`os` are part of the `perf_by_device` row (ADR 0042) and so
        // part of its response schema — a fixture that omits a declared column
        // now fails serialisation rather than silently under-reporting.
        browser: "chrome",
        os: "macos",
        sessions: 2,
        samples: 80,
        p50_fps: 60,
      },
    ],
    perfByScene: async () => [{ scene_id: "lobby", sessions: 2, samples: 80, p50_fps: 58 }],
    resourcePercentiles: async () => [
      {
        sessions: 3,
        samples: 60,
        p50_js_heap_bytes: 50_000_000,
        p95_js_heap_bytes: 80_000_000,
        p50_texture_bytes: 2_000_000,
        p95_texture_bytes: 3_000_000,
        p50_triangles: 150_000,
        p95_triangles: 240_000,
      },
    ],
    stabilityCounts: async () => [{ context_losses: 1, compile_stalls: 2, incidents: 3 }],
    graphicsDiagnosticCounts: async () => [
      { severity: "fatal", category: "device-lost", backend: "webgpu", incidents: 2 },
      { severity: "warning", category: "validation", backend: "webgl2", incidents: 5 },
    ],
    errorHeatmap: async () => [{ vx: 2, vy: 0, vz: 3, count: 4 }],
    boundaryHeatmap: async () => [{ vx: 4, vy: 0, vz: 1, count: 3 }],
    boundaryHeatmapStats: async () => ({ cells: 6, hits: 11 }),
    renderingTechnology: async () => [
      {
        api: "webgpu",
        backend: "metal",
        api_version: "1.0",
        shading_language: "wgsl",
        sessions: 7,
      },
      {
        api: "webgl2",
        backend: "opengl",
        api_version: "3.0",
        shading_language: "glsl-es",
        sessions: 3,
      },
    ],
    sceneCoverage: async () => [{ vx: 0, vy: 0, vz: 0, count: 3 }],
    perfHeatmap: async () => [{ vx: 0, vy: 0, vz: 0, samples: 3, avg_fps: 45, min_fps: 30 }],
    cameraDistance: async () => [{ bucket: 2, count: 4 }],
    navigationStats: async () => [
      {
        session_id: "s1",
        segments: 5,
        total_distance: 12.5,
        active_segments: 3,
        active_distance: 11,
      },
    ],
    backtrackRatio: async () => [
      { scene: "hall", sessions: 2, entries: 8, revisits: 2, backtrack_ratio: 0.25 },
    ],
    xrRotationRate: async () => [
      {
        session_id: "s1",
        samples: 8,
        avg_turn_rad: 0.3,
        max_turn_rad: 1.2,
        total_turn_rad: 2.4,
        rapid_segments: 2,
      },
    ],
    xrSourceUsage: async () => [
      { source: "hand", interactions: 9, sessions: 2 },
      { source: "xr-controller", interactions: 4, sessions: 1 },
    ],
    xrAbandonment: async () => [
      {
        session_id: "s1",
        events: 30,
        xr_interactions: 6,
        started_at: "2024-06-16 10:00:00.000",
        ended_at: "2024-06-16 10:00:08.000",
      },
    ],
    xrLocomotion: async () => [
      {
        session_id: "s1",
        fly_gestures: 12,
        navigate_gestures: 2,
        teleports: 3,
        locomotion_ms: 4200,
        started_at: "2024-06-16 10:00:00.000",
        ended_at: "2024-06-16 10:00:25.000",
      },
    ],
    boundaryContacts: async () => [{ session_id: "s1", contacts: 4, near_ms: 900 }],
    trackingQuality: async () => [
      {
        session_id: "s1",
        degraded_ms: 1500,
        hand_degraded_ms: 1500,
        controller_degraded_ms: 0,
        degraded_episodes: 2,
        started_at: "2024-06-16 10:00:00.000",
        ended_at: "2024-06-16 10:00:25.000",
      },
    ],
    interactionsBySource: async () => [
      { event_type: "pointer_click", source: "mouse", count: 18, sessions: 3 },
      { event_type: "mesh_interaction", source: "xr-controller", count: 5, sessions: 2 },
    ],
    scenes: async () => [{ scene_id: "lobby", events: 42, last_seen: "2024-06-16 10:05:00.000" }],
    timeseries: async () => [{ bucket: 1718532000000, events: 12, avg_fps: 59.5 }],
    eventTypeCounts: async () => [{ event_type: "pointer_move", count: 30 }],
    funnel: async () => [
      { step: 0, sessions: 10 },
      { step: 1, sessions: 4 },
    ],
    loadBounceFunnel: async () => [
      { band: 0, sessions: 20, bounced: 3 },
      { band: 3, sessions: 8, bounced: 6 },
    ],
    variantLeaderboard: async () => [
      {
        variant: "red",
        views: 12,
        sessions: 8,
        conversions: 3,
        avg_dwell_ms: 4200,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
        p: null,
        ci95: [null, null],
      },
      {
        variant: "blue",
        views: 7,
        sessions: 5,
        conversions: 1,
        avg_dwell_ms: 3100,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
        p: null,
        ci95: [null, null],
      },
    ],
    getSessionEvents: async () => [],
    streamSessionEvents: async function* () {},
    getSessionMeta: async () => ({
      sessionId: "s1",
      startedAt: "2024-06-16 10:00:00.000",
      device: { engine: "webgl2" },
      scene: { cameraType: "arc-rotate", cameraName: "camera", meshCount: 6 },
      user: { id: "anon_abc" },
    }),
    putSceneProxy: async (projectId, proxy, label) => ({
      projectId,
      sceneId: proxy.sceneId,
      label: label ?? null,
      kind: "proxy" as const,
      upAxis: proxy.upAxis,
      unitScale: proxy.unitScale,
      bounds: proxy.bounds,
      proxy,
      assetUrl: null,
      contentHash: proxy.contentHash,
      proxyVersion: proxy.version,
      capturedAt: new Date(proxy.capturedAt),
      updatedAt: new Date(0),
    }),
    getSceneRepresentation: async () => null,
    listSceneRepresentations: async () => [],
    putSceneRegions: async (projectId, sceneId, regions) =>
      regions.map((region) => ({
        projectId,
        sceneId,
        regionId: region.id,
        label: region.label,
        description: region.description ?? null,
        bounds: region.bounds,
        updatedAt: new Date(0),
      })),
    getSceneRegions: async () => [],
    listSceneRegions: async () => [],
    close: async () => {},
    runMetric: notFaked,
    describeMetric: notFaked,
    pruneEvents: notFaked,
    viewCoverageHistogram: notFaked,
    cameraPositionHeatmap: notFaked,
    sessionTrajectory: notFaked,
    aggregateTrajectories: notFaked,
    topMeshesBySource: notFaked,
    topMeshesTrend: notFaked,
    meshInteractionKinds: notFaked,
    reachability: notFaked,
    renderScaleTruth: notFaked,
    topInputActions: notFaked,
    customEventVocabulary: notFaked,
    metricBuckets: notFaked,
    sceneRetention: notFaked,
    createAnnotation: notFaked,
    listAnnotations: notFaked,
    deleteAnnotation: notFaked,
    putGlossaryEntry: notFaked,
    listGlossary: notFaked,
    deleteGlossaryEntry: notFaked,
    createSavedAnalysis: notFaked,
    listSavedAnalyses: notFaked,
    deleteSavedAnalysis: notFaked,
    createPanelSpec: notFaked,
    listPanelSpecs: notFaked,
    updatePanelSpec: notFaked,
    deletePanelSpec: notFaked,
    listSubscriptions: notFaked,
    listEnabledSubscriptions: notFaked,
    getSubscription: notFaked,
    createSubscription: notFaked,
    setSubscriptionEnabled: notFaked,
    deleteSubscription: notFaked,
    recordSubscriptionOutcome: notFaked,
    getWebhookSecret: notFaked,
    recordSubscriptionEvent: notFaked,
    listSubscriptionEvents: notFaked,
    ...overrides,
  };
}

function sessionStart(): AnyEvent {
  return {
    type: "session_start",
    projectId: "p1",
    sessionId: "s1",
    ts: Date.now(),
    sdkVersion: "0.1.0",
  } as AnyEvent;
}

describe("collector app", () => {
  it("responds to health checks", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("accepts a valid batch and enriches the visitor id", async () => {
    const store = makeStore();
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      payload: { schemaVersion: "1.0", events: [sessionStart()] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ accepted: 1, rejected: 0 });
    expect(store.inserted).toHaveLength(1);
    expect(store.inserted[0]!.visitorId).toMatch(/^[a-f0-9]{32}$/);
    await app.close();
  });

  it("derives a coarse browser/os onto session_start.device from the User-Agent", async () => {
    const store = makeStore();
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      headers: {
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15",
      },
      payload: { schemaVersion: "1.0", events: [sessionStart()] },
    });
    expect(res.statusCode).toBe(200);
    const inserted = store.inserted[0]! as AnyEvent & {
      device?: { browser?: string; os?: string };
    };
    expect(inserted.device?.browser).toBe("Safari");
    expect(inserted.device?.os).toBe("macOS");
    await app.close();
  });

  it("rejects a batch for an unknown project with 401", async () => {
    const store = makeStore({ projectExists: async () => false });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      payload: { schemaVersion: "1.0", events: [sessionStart()] },
    });
    expect(res.statusCode).toBe(401);
    expect(store.inserted).toHaveLength(0);
    await app.close();
  });

  it("rejects a batch that mixes project ids with 400", async () => {
    const store = makeStore();
    const app = await buildApp({ store, config });
    const other = { ...sessionStart(), projectId: "p2" } as AnyEvent;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      payload: { schemaVersion: "1.0", events: [sessionStart(), other] },
    });
    expect(res.statusCode).toBe(400);
    expect(store.inserted).toHaveLength(0);
    await app.close();
  });

  it("rejects an empty batch with 400", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/collect",
      payload: { schemaVersion: "1.0", events: [] },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("requires an API key for query routes", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({ method: "GET", url: "/api/v1/sessions" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns sessions for a valid API key", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(1);
    await app.close();
  });

  it("forbids an ingest-only key from reading the query API", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions",
      headers: { "x-api-key": "ingest-key" },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("returns the world-space heatmap for a valid API key", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?cellSize=0.25",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ vx: 1, vy: 0, vz: -2, count: 7 }]);
    await app.close();
  });

  it("forwards a scene filter to the world heatmap store call", async () => {
    let received: unknown;
    const store = makeStore({
      worldHeatmap: async (_projectId, opts) => {
        received = opts;
        return [{ vx: 1, vy: 0, vz: -2, count: 7 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?scene=lobby",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby" });
    await app.close();
  });

  it("returns the funnel for a valid API key (#78)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const steps = JSON.stringify([{ type: "camera_sample" }, { type: "pointer_click" }]);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/funnel?steps=${encodeURIComponent(steps)}`,
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { step: 0, sessions: 10 },
      { step: 1, sessions: 4 },
    ]);
    await app.close();
  });

  it("forwards parsed funnel steps + filters to the store call (#78)", async () => {
    let received: unknown;
    const store = makeStore({
      funnel: async (_projectId, opts) => {
        received = opts;
        return [{ step: 0, sessions: 1 }];
      },
    });
    const app = await buildApp({ store, config });
    const steps = JSON.stringify([
      { type: "camera_gesture", name: "orbit" },
      { type: "mesh_interaction", name: "pick", mesh: "box" },
    ]);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/funnel?scene=lobby&cameraMode=viewer&steps=${encodeURIComponent(steps)}`,
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({
      scene: "lobby",
      cameraType: "arc-rotate",
      steps: [
        { type: "camera_gesture", name: "orbit" },
        { type: "mesh_interaction", name: "pick", mesh: "box" },
      ],
    });
    await app.close();
  });

  it("rejects funnel steps that are not valid JSON with 400 (#78)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/funnel?steps=not-json",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("rejects a funnel with fewer than two steps with 400 (#78)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const steps = JSON.stringify([{ type: "camera_sample" }]);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/funnel?steps=${encodeURIComponent(steps)}`,
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("returns the load-bounce funnel for a valid API key (#152)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/load-bounce",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { band: 0, sessions: 20, bounced: 3 },
      { band: 3, sessions: 8, bounced: 6 },
    ]);
    await app.close();
  });

  it("forwards parsed load-bounce bands + filters to the store call (#152)", async () => {
    let received: unknown;
    const store = makeStore({
      loadBounceFunnel: async (_projectId, opts) => {
        received = opts;
        return [{ band: 0, sessions: 1, bounced: 0 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/load-bounce?scene=lobby&bands=1000,3000,5000",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", bands: [1000, 3000, 5000] });
    await app.close();
  });

  it("rejects non-ascending load-bounce bands with 400 (#152)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/load-bounce?bands=3000,1000",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("returns the variant leaderboard for a valid API key (#150)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/variant-leaderboard",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        variant: "red",
        views: 12,
        sessions: 8,
        conversions: 3,
        avg_dwell_ms: 4200,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
        p: null,
        ci95: [null, null],
      },
      {
        variant: "blue",
        views: 7,
        sessions: 5,
        conversions: 1,
        avg_dwell_ms: 3100,
        started_sessions: null,
        started_conversions: null,
        rest_sessions: null,
        rest_conversions: null,
        p: null,
        ci95: [null, null],
      },
    ]);
    await app.close();
  });

  it("forwards parsed variant/conversion predicates + filters to the store (#150)", async () => {
    let received: unknown;
    const store = makeStore({
      variantLeaderboard: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const variant = JSON.stringify({ type: "custom", name: "swatch" });
    const conversion = JSON.stringify({ type: "custom", name: "add_to_cart" });
    const res = await app.inject({
      method: "GET",
      url:
        `/api/v1/variant-leaderboard?scene=lobby&cameraMode=viewer&limit=10` +
        `&variant=${encodeURIComponent(variant)}&conversion=${encodeURIComponent(conversion)}`,
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({
      scene: "lobby",
      cameraType: "arc-rotate",
      limit: 10,
      variant: { type: "custom", name: "swatch" },
      conversion: { type: "custom", name: "add_to_cart" },
    });
    await app.close();
  });

  it("forwards testVariants, and refuses a list that can't be tested (#365)", async () => {
    const received: unknown[] = [];
    const store = makeStore({
      variantLeaderboard: async (_projectId, opts) => {
        received.push(opts.testVariants);
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const get = (testVariants: string, conversion?: object, format = "full") =>
      app.inject({
        method: "GET",
        url:
          `/api/v1/variant-leaderboard?format=${format}&testVariants=${encodeURIComponent(testVariants)}` +
          (conversion ? `&conversion=${encodeURIComponent(JSON.stringify(conversion))}` : ""),
        headers: { "x-api-key": "valid-key" },
      });
    const order = { type: "custom", name: "order" };
    expect((await get('["red","blue, dark"]', order)).statusCode).toBe(200);
    expect(received).toEqual([["red", "blue, dark"]]);

    const many = JSON.stringify(Array.from({ length: 51 }, (_, i) => `v${i}`));
    const refused: [string, object | undefined, string][] = [
      ["red,blue", order, "must be a JSON array"],
      ['["red"]', order, "2 to 50 different"],
      ['["red","red"]', order, "2 to 50 different"],
      [many, order, "2 to 50 different"],
      ['{"red":1}', order, "2 to 50 different"],
      ['["red","blue"]', undefined, "needs a `conversion`"],
      ['["red","order"]', order, 'names "order"'],
      ['["red","blue"]', { type: "custom" }, "also matches events"],
    ];
    for (const [list, conversion, message] of refused) {
      const res = await get(list, conversion);
      expect(res.statusCode, list).toBe(400);
      expect((res.json() as { error: string }).error, list).toContain(message);
    }
    const summary = await get('["red","blue"]', order, "summary");
    expect(summary.statusCode).toBe(400);
    expect(summary.body).toContain("leaves out the test");
    expect(received).toHaveLength(1);
    await app.close();
  });

  it("rejects a variant-leaderboard conversion that is not valid JSON with 400 (#150)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/variant-leaderboard?conversion=not-json",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("rejects a variant-leaderboard predicate with an invalid event type with 400 (#150)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const conversion = JSON.stringify({ type: "not_an_event" });
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/variant-leaderboard?conversion=${encodeURIComponent(conversion)}`,
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("returns the world-space gaze heatmap for a valid API key", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/gaze?cellSize=0.5",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ vx: 3, vy: 1, vz: -1, count: 6 }]);
    await app.close();
  });

  it("forwards a scene filter to the gaze heatmap store call", async () => {
    let received: unknown;
    const store = makeStore({
      gazeHeatmap: async (_projectId, opts) => {
        received = opts;
        return [{ vx: 3, vy: 1, vz: -1, count: 6 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/gaze?scene=lobby",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby" });
    await app.close();
  });

  it("returns world heatmap totals with the effective cellSize (ADR 0040 §3)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world/stats?cellSize=0.25",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cellSize: 0.25, cells: 12, hits: 34 });
    await app.close();
  });

  it("returns gaze heatmap totals (ADR 0040 §3)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/gaze/stats?cellSize=0.5",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cellSize: 0.5, cells: 5, hits: 9 });
    await app.close();
  });

  it("parses a region filter and forwards it as an AABB to the world heatmap (ADR 0040 §4)", async () => {
    let received: { region?: unknown } | undefined;
    const store = makeStore({
      worldHeatmap: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?region=0,0,0,10,5,10",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received?.region).toEqual([0, 0, 0, 10, 5, 10]);
    await app.close();
  });

  it("rejects a malformed region filter with 400 (ADR 0040 §4)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?region=0,0,0,10",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("derives the world heatmap cellSize from scene bounds when omitted (ADR 0040 §1)", async () => {
    let received: { cellSize?: number } | undefined;
    const store = makeStore({
      getSceneRepresentation: async () =>
        ({ bounds: [0, 0, 0, 128, 4, 8] }) as unknown as Awaited<
          ReturnType<CollectorStore["getSceneRepresentation"]>
        >,
      worldHeatmap: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?scene=lobby",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    // Longest axis is 128; 128 / 64 = 2 world units per voxel.
    expect(received?.cellSize).toBe(2);
    await app.close();
  });

  it("derives the world heatmap cellSize from a region when omitted (ADR 0040 §1/§4)", async () => {
    let received: { cellSize?: number } | undefined;
    const store = makeStore({
      worldHeatmap: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?region=0,0,0,64,2,2",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    // The region's longest axis is 64; 64 / 64 = 1 world unit per voxel.
    expect(received?.cellSize).toBe(1);
    await app.close();
  });

  it("returns view-gated click rays for a valid API key", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/click-rays?cellSize=0.5",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        cam_vx: 0,
        cam_vy: 1,
        cam_vz: 0,
        origin_x: 0.1,
        origin_y: 1.6,
        origin_z: 0.2,
        hit_vx: 2,
        hit_vy: 0,
        hit_vz: -4,
        hit_x: 1.05,
        hit_y: 0.2,
        hit_z: -2.1,
        mesh: "Cube",
        count: 4,
      },
    ]);
    await app.close();
  });

  it("forwards scene/source/session filters to the click-rays store call", async () => {
    let received: unknown;
    const store = makeStore({
      clickGazeRays: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/click-rays?scene=lobby&source=hand&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", source: "hand", session: "s1" });
    await app.close();
  });

  it("requires an API key for the click-rays route", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({ method: "GET", url: "/api/v1/heatmaps/click-rays" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns aggregate flow links for a valid API key", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/flow?bins=24",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ azimuth_bin: 8, elevation_bin: 15, mesh: "Cube", count: 11 }]);
    await app.close();
  });

  it("forwards scene/session/bins filters to the flow store call", async () => {
    let received: unknown;
    const store = makeStore({
      flowHeatmap: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/flow?scene=lobby&session=s1&bins=30",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1", bins: 30 });
    await app.close();
  });

  it("forwards position-aware flow params to the store (§7.8)", async () => {
    let received: Record<string, unknown> | undefined;
    const store = makeStore({
      flowHeatmap: async (_projectId, opts) => {
        received = opts as Record<string, unknown>;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/flow?cellSize=2&groupByOrigin=true&originVoxel=3,0,-4&cameraMode=first-person",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({
      cellSize: 2,
      groupByOrigin: true,
      originVoxel: [3, 0, -4],
      cameraType: "free",
    });
    await app.close();
  });

  it("returns object dwell rankings for a valid API key (#37)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/meshes/dwell",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { mesh: "Cube", visible_ms: 5000, centered_ms: 2000, max_screen_fraction: 0.51, samples: 2 },
    ]);
    await app.close();
  });

  it("forwards scene/session filters to the mesh-dwell store call (#37)", async () => {
    let received: unknown;
    const store = makeStore({
      meshDwell: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/meshes/dwell?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1" });
    await app.close();
  });

  it("returns blind-spot / never-noticed meshes for a valid API key (#143)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/meshes/blind-spots",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        mesh: "Engraving",
        visible_ms: 12000,
        vis_samples: 3,
        interactions: 0,
        hover_ms: 0,
        hover_episodes: 0,
      },
    ]);
    await app.close();
  });

  it("forwards scene/session/limit filters to the blind-spots store call (#143)", async () => {
    let received: unknown;
    const store = makeStore({
      meshBlindSpots: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/meshes/blind-spots?scene=lobby&session=s1&limit=5",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1", limit: 5 });
    await app.close();
  });

  it("returns dead-click counts for a valid API key (#46)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/clicks/dead",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ total_clicks: 10, dead_clicks: 3 }]);
    await app.close();
  });

  it("forwards scene/session/source filters to the dead-clicks store call (#46)", async () => {
    let received: unknown;
    const store = makeStore({
      deadClicks: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/clicks/dead?scene=lobby&session=s1&source=mouse",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1", source: "mouse" });
    await app.close();
  });

  it("returns rage-click clusters for a valid API key (#47)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/clicks/rage",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { session_id: "s1", mesh: "Button", bucket: 1718532000000, clicks: 4 },
    ]);
    await app.close();
  });

  it("forwards burst window/threshold to the rage-clicks store call (#47)", async () => {
    let received: unknown;
    const store = makeStore({
      rageClicks: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/clicks/rage?scene=lobby&session=s1&source=mouse&interval=3&minRepeats=4",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({
      scene: "lobby",
      session: "s1",
      source: "mouse",
      interval: 3,
      minRepeats: 4,
    });
    await app.close();
  });

  it("returns hover-dwell hesitation rows for a valid API key (#48)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/hover/dwell",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { mesh: "Button", dwell_ms: 4200, max_dwell_ms: 1800, episodes: 5 },
    ]);
    await app.close();
  });

  it("forwards scene/session/source filters to the hover-dwell store call (#48)", async () => {
    let received: unknown;
    const store = makeStore({
      hoverDwell: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/hover/dwell?scene=lobby&session=s1&source=mouse",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1", source: "mouse" });
    await app.close();
  });

  it("returns per-phase compile-stall rows for a valid API key (#42)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/compile-stalls",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { phase: "shader", stalls: 7, total_ms: 210, avg_ms: 30, max_ms: 64 },
    ]);
    await app.close();
  });

  it("forwards scene/session filters to the compile-stalls store call (#42)", async () => {
    let received: unknown;
    const store = makeStore({
      compileStalls: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/compile-stalls?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1" });
    await app.close();
  });

  it("returns AR placement time-to-place buckets for a valid API key (#156)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/ar/placement/time-to-place",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ bucket: 0, placements: 3 }]);
    await app.close();
  });

  it("forwards the bucket width to the AR time-to-place store call (#156)", async () => {
    let received: unknown;
    const store = makeStore({
      arPlacementTimeToPlace: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/ar/placement/time-to-place?bucketMs=1000&scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ bucketMs: 1000, scene: "lobby", session: "s1" });
    await app.close();
  });

  it("returns AR re-placement attempt distribution for a valid API key (#156)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/ar/placement/attempts",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ attempts: 1, placements: 5 }]);
    await app.close();
  });

  it("returns AR surface-type breakdown for a valid API key (#156)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/ar/placement/surfaces",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ surface: "floor", placements: 4, avg_scale: 1 }]);
    await app.close();
  });

  it("forwards scene/session filters to the AR surfaces store call (#156)", async () => {
    let received: unknown;
    const store = makeStore({
      arPlacementSurfaces: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/ar/placement/surfaces?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1" });
    await app.close();
  });

  it("returns a resource-footprint summary for a valid API key (#44)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/resources",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        samples: 4,
        avg_js_heap_bytes: 50_000_000,
        max_js_heap_bytes: 80_000_000,
        avg_triangles: 150_000,
        max_triangles: 240_000,
        avg_vertices: 110_000,
        max_vertices: 130_000,
        avg_texture_bytes: 2_000_000,
        max_texture_bytes: 3_000_000,
        avg_geometry_bytes: 600_000,
        max_geometry_bytes: 700_000,
      },
    ]);
    await app.close();
  });

  it("forwards the session filter to the resource-summary store call (#44)", async () => {
    let received: unknown;
    const store = makeStore({
      resourceSummary: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/resources?session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ session: "s1" });
    await app.close();
  });

  it("returns per-session FPS distribution for a valid API key (#81)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/distribution",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { sessions: 3, samples: 120, p05_fps: 28, p50_fps: 58, p95_fps: 60 },
    ]);
    await app.close();
  });

  it("forwards the bucket width to the fps-histogram store call (#81)", async () => {
    let received: unknown;
    const store = makeStore({
      fpsHistogram: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/fps-histogram?bucket=15&scene=lobby",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ bucket: 15, scene: "lobby" });
    await app.close();
  });

  it("returns frame-time percentiles and jank rate for a valid API key (#81)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const frameTime = await app.inject({
      method: "GET",
      url: "/api/v1/perf/frame-time",
      headers: { "x-api-key": "valid-key" },
    });
    expect(frameTime.statusCode).toBe(200);
    expect(frameTime.json()).toEqual([{ sessions: 3, samples: 120, p50_ms: 16, p95_ms: 33 }]);

    const jank = await app.inject({
      method: "GET",
      url: "/api/v1/perf/jank",
      headers: { "x-api-key": "valid-key" },
    });
    expect(jank.statusCode).toBe(200);
    expect(jank.json()).toEqual([
      { sessions: 3, total_long_frames: 14, median_rate: 2, worst_decile_rate: 5 },
    ]);
    await app.close();
  });

  it("returns perf-correlated churn for a valid API key (#144)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/churn",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { sessions: 10, churn_sessions: 3, fps_churn_sessions: 2, stall_churn_sessions: 1 },
    ]);
    await app.close();
  });

  it("forwards the churn thresholds to the perf-churn store call (#144)", async () => {
    let received: unknown;
    const store = makeStore({
      perfChurn: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/perf/churn?windowMs=60000&fpsThreshold=24&stallMs=150&scene=lobby",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({
      windowMs: 60000,
      fpsThreshold: 24,
      stallMs: 150,
      scene: "lobby",
    });
    await app.close();
  });

  it("returns FPS by device and by scene for a valid API key (#82)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const byDevice = await app.inject({
      method: "GET",
      url: "/api/v1/perf/by-device",
      headers: { "x-api-key": "valid-key" },
    });
    expect(byDevice.statusCode).toBe(200);
    expect(byDevice.json()).toEqual([
      {
        engine: "webgpu",
        is_mobile: "false",
        renderer: "M3",
        browser: "chrome",
        os: "macos",
        sessions: 2,
        samples: 80,
        p50_fps: 60,
      },
    ]);

    const byScene = await app.inject({
      method: "GET",
      url: "/api/v1/perf/by-scene",
      headers: { "x-api-key": "valid-key" },
    });
    expect(byScene.statusCode).toBe(200);
    expect(byScene.json()).toEqual([{ scene_id: "lobby", sessions: 2, samples: 80, p50_fps: 58 }]);
    await app.close();
  });

  it("returns resource percentiles and stability counts for a valid API key (#83)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const resources = await app.inject({
      method: "GET",
      url: "/api/v1/perf/resource-percentiles",
      headers: { "x-api-key": "valid-key" },
    });
    expect(resources.statusCode).toBe(200);
    expect(resources.json()).toEqual([
      {
        sessions: 3,
        samples: 60,
        p50_js_heap_bytes: 50_000_000,
        p95_js_heap_bytes: 80_000_000,
        p50_texture_bytes: 2_000_000,
        p95_texture_bytes: 3_000_000,
        p50_triangles: 150_000,
        p95_triangles: 240_000,
      },
    ]);

    const stability = await app.inject({
      method: "GET",
      url: "/api/v1/perf/stability?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(stability.statusCode).toBe(200);
    expect(stability.json()).toEqual([{ context_losses: 1, compile_stalls: 2, incidents: 3 }]);
    await app.close();
  });

  it("returns graphics_diagnostic counts by severity/category/backend for a valid API key (#16)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/graphics-diagnostics?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { severity: "fatal", category: "device-lost", backend: "webgpu", incidents: 2 },
      { severity: "warning", category: "validation", backend: "webgl2", incidents: 5 },
    ]);

    // A read API key is still required (parity with the other query endpoints).
    const noKey = await app.inject({ method: "GET", url: "/api/v1/graphics-diagnostics" });
    expect(noKey.statusCode).toBe(401);
    await app.close();
  });

  it("returns the spatial error heatmap, threading cellSize + payload filters (#154)", async () => {
    const captured: { projectId: string; opts: Record<string, unknown> }[] = [];
    const store = makeStore({
      errorHeatmap: async (projectId, opts = {}) => {
        captured.push({ projectId, opts: opts as Record<string, unknown> });
        return [{ vx: 2, vy: 0, vz: 3, count: 4 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/errors?cellSize=1&scene=lobby&session=s1&severity=error&errorKind=error",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ vx: 2, vy: 0, vz: 3, count: 4 }]);
    expect(captured[0]!.projectId).toBe("p1");
    expect(captured[0]!.opts).toMatchObject({
      cellSize: 1,
      scene: "lobby",
      session: "s1",
      severity: "error",
      errorKind: "error",
    });

    // A read API key is still required.
    const noKey = await app.inject({ method: "GET", url: "/api/v1/heatmaps/errors" });
    expect(noKey.statusCode).toBe(401);
    await app.close();
  });

  it("returns the guardian boundary-touch heatmap, threading cellSize + filters (#157)", async () => {
    const captured: { projectId: string; opts: Record<string, unknown> }[] = [];
    const store = makeStore({
      boundaryHeatmap: async (projectId, opts = {}) => {
        captured.push({ projectId, opts: opts as Record<string, unknown> });
        return [{ vx: 4, vy: 0, vz: 1, count: 3 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/boundary?cellSize=1&scene=arena&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ vx: 4, vy: 0, vz: 1, count: 3 }]);
    expect(captured[0]!.projectId).toBe("p1");
    expect(captured[0]!.opts).toMatchObject({ cellSize: 1, scene: "arena", session: "s1" });

    // A read API key is still required.
    const noKey = await app.inject({ method: "GET", url: "/api/v1/heatmaps/boundary" });
    expect(noKey.statusCode).toBe(401);
    await app.close();
  });

  it("returns boundary-touch heatmap totals, echoing the resolved cellSize (#157)", async () => {
    const store = makeStore({ boundaryHeatmapStats: async () => ({ cells: 6, hits: 11 }) });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/boundary/stats?cellSize=0.5&scene=arena",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ cellSize: 0.5, cells: 6, hits: 11 });
    await app.close();
  });

  it("returns rendering-technology counts by api/backend/version/shading-language for a valid API key (#120)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/rendering-technology?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        api: "webgpu",
        backend: "metal",
        api_version: "1.0",
        shading_language: "wgsl",
        sessions: 7,
      },
      {
        api: "webgl2",
        backend: "opengl",
        api_version: "3.0",
        shading_language: "glsl-es",
        sessions: 3,
      },
    ]);

    const noKey = await app.inject({ method: "GET", url: "/api/v1/rendering-technology" });
    expect(noKey.statusCode).toBe(401);
    await app.close();
  });

  it("returns capability-change transitions for a valid API key (#49)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/capabilities",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { kind: "graphics-backend", from: "webgpu", to: "webgl2", changes: 12 },
    ]);
    await app.close();
  });

  it("forwards scene/session filters to the capability-changes store call (#49)", async () => {
    let received: unknown;
    const store = makeStore({
      capabilityChanges: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/capabilities?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", session: "s1" });
    await app.close();
  });

  it("returns camera-gesture navigation breakdown for a valid API key (ADR 0025)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/camera-gestures",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { kind: "orbit", gestures: 9, total_ms: 4500, avg_ms: 500, max_ms: 1200 },
    ]);
    await app.close();
  });

  it("forwards scene/source/session filters to the camera-gestures store call (ADR 0025)", async () => {
    let received: unknown;
    const store = makeStore({
      cameraGestures: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/camera-gestures?scene=lobby&source=mouse&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", source: "mouse", session: "s1" });
    await app.close();
  });

  it("returns the XR motion-sickness proxy for a valid API key (#50)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/xr/rotation",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        session_id: "s1",
        samples: 8,
        avg_turn_rad: 0.3,
        max_turn_rad: 1.2,
        total_turn_rad: 2.4,
        rapid_segments: 2,
      },
    ]);
    await app.close();
  });

  it("forwards the rapidTurn threshold to the XR rotation store call (#50)", async () => {
    let received: unknown;
    const store = makeStore({
      xrRotationRate: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/xr/rotation?rapidTurn=0.4&scene=lobby",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ rapidTurn: 0.4, scene: "lobby" });
    await app.close();
  });

  it("splits XR input usage by source for a valid API key (#50)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/xr/sources",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { source: "hand", interactions: 9, sessions: 2 },
      { source: "xr-controller", interactions: 4, sessions: 1 },
    ]);
    await app.close();
  });

  it("returns XR session abandonment counts for a valid API key (#50)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/xr/abandonment?scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        session_id: "s1",
        events: 30,
        xr_interactions: 6,
        started_at: "2024-06-16 10:00:00.000",
        ended_at: "2024-06-16 10:00:08.000",
      },
    ]);
    await app.close();
  });

  it("returns XR locomotion & comfort rows for a valid API key (#148)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/xr/locomotion?scene=arena&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        session_id: "s1",
        fly_gestures: 12,
        navigate_gestures: 2,
        teleports: 3,
        locomotion_ms: 4200,
        started_at: "2024-06-16 10:00:00.000",
        ended_at: "2024-06-16 10:00:25.000",
      },
    ]);
    await app.close();
  });

  it("returns guardian boundary-contact rows for a valid API key (#157)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/xr/boundary-contacts?scene=arena&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ session_id: "s1", contacts: 4, near_ms: 900 }]);

    // A read API key is still required.
    const noKey = await app.inject({ method: "GET", url: "/api/v1/xr/boundary-contacts" });
    expect(noKey.statusCode).toBe(401);
    await app.close();
  });

  it("returns XR tracking-quality rows for a valid API key (#155)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/xr/tracking?scene=arena&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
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
    await app.close();
  });

  it("returns the input-source breakdown for a valid API key (ADR 0011)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/interactions/sources",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { event_type: "pointer_click", source: "mouse", count: 18, sessions: 3 },
      { event_type: "mesh_interaction", source: "xr-controller", count: 5, sessions: 2 },
    ]);
    await app.close();
  });

  it("forwards scene/source/session filters to the interactions-by-source store call (ADR 0011)", async () => {
    let received: unknown;
    const store = makeStore({
      interactionsBySource: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/interactions/sources?scene=lobby&source=hand&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ scene: "lobby", source: "hand", session: "s1" });
    await app.close();
  });

  it("rejects a scene filter that breaks the low-cardinality charset", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?scene=bad%20scene",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("forwards an input-source filter to the pointer heatmap store call (ADR 0011)", async () => {
    let received: unknown;
    const store = makeStore({
      pointerHeatmap: async (_projectId, opts) => {
        received = opts;
        return [{ gx: 1, gy: 2, count: 5 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/pointer?source=hand",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ source: "hand" });
    await app.close();
  });

  it("rejects an input-source filter outside the vocabulary (ADR 0011)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/pointer?source=telepathy",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("forwards the mesh + bins filters to the mesh-uv heatmap store call (#149)", async () => {
    let received: unknown;
    const store = makeStore({
      meshUvHeatmap: async (_projectId, opts) => {
        received = opts;
        return [{ gx: 3, gy: 4, count: 8 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/mesh-uv?mesh=ProductBox&bins=16",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ gx: 3, gy: 4, count: 8 }]);
    expect(received).toMatchObject({ mesh: "ProductBox", bins: 16 });
    await app.close();
  });

  it("rejects a mesh-uv heatmap request without the required mesh param (#149)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/mesh-uv?bins=16",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("returns distinct scenes for a valid API key (ADR 0010)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/scenes",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { scene_id: "lobby", events: 42, last_seen: "2024-06-16 10:05:00.000" },
    ]);
    await app.close();
  });

  it("forwards range + scene + type filters to the timeseries store call", async () => {
    let received: unknown;
    const store = makeStore({
      timeseries: async (_projectId, opts) => {
        received = opts;
        return [{ bucket: 1718532000000, events: 12, avg_fps: 59.5 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/timeseries?interval=300&scene=lobby&type=pointer_click",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({ interval: 300, scene: "lobby", type: "pointer_click" });
    await app.close();
  });

  it("returns per-event-type counts for a valid API key", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/event-counts",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ event_type: "pointer_move", count: 30 }]);
    await app.close();
  });

  it("forwards cell size + scene + session to the coverage store call (#38)", async () => {
    let received: unknown;
    const store = makeStore({
      sceneCoverage: async (_projectId, opts) => {
        received = opts;
        return [{ vx: 0, vy: 0, vz: 0, count: 3 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/coverage?cellSize=2&scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ vx: 0, vy: 0, vz: 0, count: 3 }]);
    expect(received).toMatchObject({ cellSize: 2, scene: "lobby", session: "s1" });
    await app.close();
  });

  it("forwards cell size + scene + session to the perf-heatmap store call (#145)", async () => {
    let received: unknown;
    const store = makeStore({
      perfHeatmap: async (_projectId, opts) => {
        received = opts;
        return [{ vx: 5, vy: 0, vz: 0, samples: 2, avg_fps: 45, min_fps: 30 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/perf?cellSize=2&scene=lobby&session=s1",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ vx: 5, vy: 0, vz: 0, samples: 2, avg_fps: 45, min_fps: 30 }]);
    expect(received).toMatchObject({ cellSize: 2, scene: "lobby", session: "s1" });
    await app.close();
  });

  it("maps center components into a tuple for the camera-distance store call (#39)", async () => {
    let received: { center?: readonly number[] } | undefined;
    const store = makeStore({
      cameraDistance: async (_projectId, opts) => {
        received = opts;
        return [{ bucket: 2, count: 4 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/camera/distance?centerX=1&centerY=2&centerZ=3&bucketSize=0.5",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ bucket: 2, count: 4 }]);
    expect(received).toMatchObject({ center: [1, 2, 3], bucketSize: 0.5 });
    await app.close();
  });

  it("leaves the camera-distance center undefined when no component is given (#39)", async () => {
    let received: { center?: readonly number[] } | undefined;
    const store = makeStore({
      cameraDistance: async (_projectId, opts) => {
        received = opts;
        return [];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/camera/distance",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received?.center).toBeUndefined();
    await app.close();
  });

  it("forwards the move threshold to the navigation store call (#40)", async () => {
    let received: unknown;
    const store = makeStore({
      navigationStats: async (_projectId, opts) => {
        received = opts;
        return [
          {
            session_id: "s1",
            segments: 5,
            total_distance: 12.5,
            active_segments: 3,
            active_distance: 11,
          },
        ];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/navigation?moveThreshold=0.1&scene=lobby",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      {
        session_id: "s1",
        segments: 5,
        total_distance: 12.5,
        active_segments: 3,
        active_distance: 11,
      },
    ]);
    expect(received).toMatchObject({ moveThreshold: 0.1, scene: "lobby" });
    await app.close();
  });

  it("forwards the bucket size to the reachability store call and returns bins (#151)", async () => {
    let received: unknown;
    const store = makeStore({
      reachability: async (_projectId, opts) => {
        received = opts;
        return [
          { mesh: "far-panel", bucket: 4, count: 7, avg_distance: 4.6 },
          { mesh: "near-panel", bucket: 0, count: 12, avg_distance: 0.3 },
        ];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/meshes/reachability?bucketSize=1&scene=lobby&source=xr-controller",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { mesh: "far-panel", bucket: 4, count: 7, avg_distance: 4.6 },
      { mesh: "near-panel", bucket: 0, count: 12, avg_distance: 0.3 },
    ]);
    expect(received).toMatchObject({ bucketSize: 1, scene: "lobby", source: "xr-controller" });
    await app.close();
  });

  it("forwards the cell size to the backtrack-ratio store call (#153)", async () => {
    let received: unknown;
    const store = makeStore({
      backtrackRatio: async (_projectId, opts) => {
        received = opts;
        return [{ scene: "hall", sessions: 2, entries: 8, revisits: 2, backtrack_ratio: 0.25 }];
      },
    });
    const app = await buildApp({ store, config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/backtrack?cellSize=1.5&scene=hall",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { scene: "hall", sessions: 2, entries: 8, revisits: 2, backtrack_ratio: 0.25 },
    ]);
    expect(received).toMatchObject({ cellSize: 1.5, scene: "hall" });
    await app.close();
  });

  it("requires a valid api key for the backtrack-ratio endpoint (#153)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({ method: "GET", url: "/api/v1/backtrack" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("gates the replay timeline behind raw-session retention", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions/s1/events",
      headers: { "x-api-key": "raw-key" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "raw session retention is disabled",
      code: "retention_off",
    });
    await app.close();
  });

  // The full retention x capability matrix for the raw session stream (#309,
  // ADR 0051 §7). `query:raw` alone grants nothing when retention is off, and
  // retention alone grants nothing to a plain `query` key — the tightening this
  // issue introduces.
  describe.each([
    { retention: false, key: "valid-key", status: 403, why: "retention off, query only" },
    { retention: false, key: "raw-key", status: 403, why: "retention off, query:raw" },
    { retention: true, key: "valid-key", status: 403, why: "retention on, query only" },
    { retention: true, key: "raw-key", status: 200, why: "retention on, query:raw" },
  ])("raw session stream ($why)", ({ retention, key, status }) => {
    it(`answers ${status}`, async () => {
      const app = await buildApp({
        store: makeStore(),
        config: { ...config, enableRawSessionRetention: retention },
      });
      const res = await app.inject({
        method: "GET",
        url: "/api/v1/sessions/s1/events",
        headers: { "x-api-key": key },
      });
      expect(res.statusCode).toBe(status);
      await app.close();
    });
  });

  it("still 401s the raw session stream for an unknown key, whatever retention says", async () => {
    const app = await buildApp({
      store: makeStore(),
      config: { ...config, enableRawSessionRetention: true },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions/s1/events",
      headers: { "x-api-key": "nope" },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("serves the replay timeline when retention is enabled", async () => {
    const app = await buildApp({
      store: makeStore(),
      config: { ...config, enableRawSessionRetention: true },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions/s1/events",
      headers: { "x-api-key": "raw-key" },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("streams the replay timeline as NDJSON when negotiated", async () => {
    const events: AnyEvent[] = [
      {
        type: "camera_sample",
        projectId: "p1",
        sessionId: "s1",
        ts: 100,
        sdkVersion: "0.1.0",
        position: [0, 0, 0],
        direction: [0, 0, 1],
      } as AnyEvent,
      {
        type: "camera_sample",
        projectId: "p1",
        sessionId: "s1",
        ts: 200,
        sdkVersion: "0.1.0",
        position: [0, 0, 0],
        direction: [0, 0, 1],
      } as AnyEvent,
    ];
    const app = await buildApp({
      store: makeStore({
        streamSessionEvents: async function* () {
          for (const e of events) yield e;
        },
      }),
      config: { ...config, enableRawSessionRetention: true },
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions/s1/events",
      headers: { "x-api-key": "raw-key", accept: "application/x-ndjson" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/x-ndjson");
    const lines = res.body.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => JSON.parse(l).ts)).toEqual([100, 200]);
    await app.close();
  });

  it("gates NDJSON streaming behind raw-session retention too", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions/s1/events?format=ndjson",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it("serves session metadata without the retention gate", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions/s1/meta",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      sessionId: "s1",
      scene: { cameraType: "arc-rotate", meshCount: 6 },
      user: { id: "anon_abc" },
    });
    await app.close();
  });

  it("returns 404 for unknown session metadata", async () => {
    const app = await buildApp({
      store: makeStore({ getSessionMeta: async () => null }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/sessions/nope/meta",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

describe("scene registry routes", () => {
  const proxy = {
    version: 1 as const,
    sceneId: "lobby",
    kind: "aabb" as const,
    bounds: [-2, 0, -2, 2, 3, 2] as [number, number, number, number, number, number],
    upAxis: "y" as const,
    unitScale: 1,
    meshes: [
      {
        name: "floor",
        aabb: [-2, 0, -2, 2, 0.1, 2] as [number, number, number, number, number, number],
      },
    ],
    meshCount: 1,
    contentHash: "abc123",
    capturedAt: 1_750_000_000_000,
    sdkVersion: "0.1.0",
  };

  it("registers a scene proxy via PUT and echoes the stored representation", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/representation",
      headers: { "x-api-key": "annotate-key" },
      payload: { proxy, label: "Main Lobby" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ sceneId: "lobby", kind: "proxy", label: "Main Lobby" });
    await app.close();
  });

  it("refuses a scene proxy write from a query-only key, and stores nothing", async () => {
    const putSceneProxy = vi.fn();
    const app = await buildApp({ store: makeStore({ putSceneProxy }), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/representation",
      headers: { "x-api-key": "valid-key" },
      payload: { proxy, label: "Main Lobby" },
    });
    expect(res.statusCode).toBe(403);
    expect(putSceneProxy).not.toHaveBeenCalled();
    await app.close();
  });

  it("allows the PUT method in the CORS preflight (proxy registration from the browser)", async () => {
    // @fastify/cors defaults `methods` to GET,HEAD,POST; without an explicit PUT
    // the browser preflight for proxy registration fails with "Failed to fetch".
    const app = await buildApp({
      store: makeStore(),
      config: { ...config, corsOrigins: ["http://localhost:5173"] },
    });
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/scenes/lobby/representation",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "PUT",
        "access-control-request-headers": "x-api-key,content-type",
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(String(res.headers["access-control-allow-methods"])).toContain("PUT");
    await app.close();
  });

  it("allows the PATCH method in the CORS preflight (subscription updates from the browser)", async () => {
    const app = await buildApp({
      store: makeStore(),
      config: { ...config, corsOrigins: ["http://localhost:5173"] },
    });
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/subscriptions/sub_1",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "PATCH",
        "access-control-request-headers": "x-api-key,content-type",
      },
    });
    expect(res.statusCode).toBe(204);
    expect(String(res.headers["access-control-allow-methods"])).toContain("PATCH");
    await app.close();
  });

  it("allows credentials in the ingestion CORS preflight (sendBeacon sends credentialed)", async () => {
    // When a page closes, the SDK sends with `navigator.sendBeacon`, always in
    // credentials mode `include`. The `application/json` body forces a preflight,
    // and the browser drops the beacon unless the response echoes
    // `Access-Control-Allow-Credentials: true` — which would break cross-origin
    // ingestion (app and collector on different origins).
    const app = await buildApp({
      store: makeStore(),
      config: { ...config, corsOrigins: ["http://localhost:5173"] },
    });
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/collect",
      headers: {
        origin: "http://localhost:5173",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    await app.close();
  });

  it("sends the CORS headers with error answers to ingestion too (the SDK reads them)", async () => {
    // Without them the page cannot read the answer, and the SDK sends the batch again (ADR 0064).
    const origin = "http://localhost:5173";
    const statuses: number[] = [];
    const collect = async (
      payload: object,
      overrides: Partial<CollectorConfig> = {},
      storeOverrides: Partial<CollectorStore> = {},
      times = 1,
    ) => {
      const app = await buildApp({
        store: makeStore(storeOverrides),
        config: { ...config, corsOrigins: [origin], ...overrides },
      });
      for (let i = 0; i < times; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/collect",
          headers: { origin },
          payload,
        });
        expect(res.headers["access-control-allow-origin"]).toBe(origin);
        statuses.push(res.statusCode);
      }
      await app.close();
    };
    const batch = { events: [sessionStart()] };
    await collect({ events: [] });
    await collect(batch, {}, { projectExists: async () => false });
    await collect(batch, { bodyLimit: 10 });
    await collect(batch, { ingestRateLimitMax: 1 }, {}, 2);
    await collect(batch, {}, { insertEvents: () => Promise.reject(new Error("store down")) });
    expect(statuses).toEqual([400, 401, 413, 200, 429, 500]);
  });

  it("rejects a PUT whose path scene id mismatches the proxy", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/other/representation",
      headers: { "x-api-key": "annotate-key" },
      payload: { proxy },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("requires authentication to register a proxy", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/representation",
      payload: { proxy },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("returns 404 for an unregistered scene representation", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/scenes/lobby/representation",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("lists scene representations", async () => {
    const app = await buildApp({
      store: makeStore({
        listSceneRepresentations: async () => [
          {
            sceneId: "lobby",
            label: "Main Lobby",
            kind: "proxy",
            bounds: [-2, 0, -2, 2, 3, 2],
            contentHash: "abc123",
            capturedAt: new Date(0),
            updatedAt: new Date(0),
          },
        ],
      }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/scene-representations",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(1);
    expect(res.json()[0]).toMatchObject({ sceneId: "lobby", kind: "proxy" });
    await app.close();
  });
});

describe("scene region routes (ADR 0051 §2)", () => {
  const entrance = {
    id: "entrance",
    label: "Entrance",
    bounds: [-5, 0, -5, 5, 3, 0] as [number, number, number, number, number, number],
  };
  const counter = {
    id: "counter",
    label: "Checkout counter",
    bounds: [-1, 0, 1, 1, 2, 3] as [number, number, number, number, number, number],
    description: "Where visitors pay.",
  };

  const storedEntrance = {
    projectId: "p1",
    sceneId: "lobby",
    regionId: entrance.id,
    label: entrance.label,
    description: null,
    bounds: entrance.bounds,
    updatedAt: new Date(0),
  };

  it("registers a scene's regions via PUT and echoes the stored set", async () => {
    let received: unknown;
    const app = await buildApp({
      store: makeStore({
        putSceneRegions: async (projectId, sceneId, regions) => {
          received = { projectId, sceneId, regions };
          return regions.map(() => storedEntrance);
        },
      }),
      config,
    });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "annotate-key" },
      payload: { regions: [entrance, counter] },
    });
    expect(res.statusCode).toBe(200);
    expect(received).toMatchObject({
      projectId: "p1",
      sceneId: "lobby",
      regions: [entrance, counter],
    });
    await app.close();
  });

  it("accepts an empty set, which clears the scene's regions", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "annotate-key" },
      payload: { regions: [] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
    await app.close();
  });

  it("rejects a region whose bounds are inverted on an axis", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "annotate-key" },
      payload: { regions: [{ ...entrance, bounds: [0, 0, 0, -1, 1, 1] }] },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("rejects bounds that are not a 6-number tuple", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "annotate-key" },
      payload: { regions: [{ ...entrance, bounds: [0, 0, 0] }] },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("rejects more regions than the schema cap allows", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const regions = Array.from({ length: LIMITS.maxSceneRegions + 1 }, (_, i) => ({
      ...entrance,
      id: `r${i}`,
    }));
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "annotate-key" },
      payload: { regions },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("rejects duplicate region ids in one scene", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "annotate-key" },
      payload: { regions: [entrance, entrance] },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("rejects an over-length region label", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "annotate-key" },
      payload: {
        regions: [{ ...entrance, label: "x".repeat(LIMITS.maxSceneRegionLabelLength + 1) }],
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("requires an API key to register regions", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      payload: { regions: [entrance] },
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("requires an API key to read regions", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({ method: "GET", url: "/api/v1/scenes/lobby/regions" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("refuses an ingest-only key for region authoring (needs `annotate`)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "ingest-key" },
      payload: { regions: [entrance] },
    });
    expect(res.statusCode).toBe(403);
    await app.close();
  });

  // Region authoring is a metadata *write*: a read-only key handed to an agent
  // must not be able to redraw the project's spatial vocabulary (ADR 0051 §5/§7).
  it("refuses a query-only key for region authoring (needs `annotate`)", async () => {
    let called = false;
    const app = await buildApp({
      store: makeStore({
        putSceneRegions: async () => {
          called = true;
          return [];
        },
      }),
      config,
    });
    const res = await app.inject({
      method: "PUT",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "valid-key" },
      payload: { regions: [entrance] },
    });
    expect(res.statusCode).toBe(403);
    expect(called).toBe(false);
    await app.close();
  });

  // …and the reads keep the ordinary `query` capability: `annotate` is a write
  // capability, so a key that only annotates cannot read the vocabulary back.
  it("reads a scene's regions with a query-capable key", async () => {
    const app = await buildApp({
      store: makeStore({ getSceneRegions: async () => [storedEntrance] }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("returns an empty set (not 404) for a scene with no regions", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/scenes/lobby/regions",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
    await app.close();
  });

  it("lists a project's whole region vocabulary", async () => {
    const app = await buildApp({
      store: makeStore({
        listSceneRegions: async () => [
          { sceneId: "lobby", regionId: "entrance", label: "Entrance" },
        ],
      }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/scene-regions",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ sceneId: "lobby", regionId: "entrance", label: "Entrance" }]);
    await app.close();
  });
});

describe("region= query filter (ADR 0040 §4 + ADR 0051 §2)", () => {
  const stored = {
    projectId: "p1",
    sceneId: "lobby",
    regionId: "counter",
    label: "Checkout counter",
    description: null,
    bounds: [-1, 0, 1, 1, 2, 3] as [number, number, number, number, number, number],
    updatedAt: new Date(0),
  };

  it("resolves a registered region id to its stored bounds", async () => {
    let received: { region?: readonly number[] } | undefined;
    const app = await buildApp({
      store: makeStore({
        getSceneRegions: async () => [stored],
        worldHeatmap: async (_projectId, opts) => {
          received = opts;
          return [];
        },
      }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?scene=lobby&region=counter",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received?.region).toEqual(stored.bounds);
    await app.close();
  });

  it("still accepts an explicit six-number box (ADR 0040 drill-down unchanged)", async () => {
    let received: { region?: readonly number[] } | undefined;
    const app = await buildApp({
      store: makeStore({
        gazeHeatmap: async (_projectId, opts) => {
          received = opts;
          return [];
        },
      }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/gaze?scene=lobby&region=0,0,0,2,2,2",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received?.region).toEqual([0, 0, 0, 2, 2, 2]);
    await app.close();
  });

  it("400s on a region id the project has not registered", async () => {
    const app = await buildApp({ store: makeStore({ getSceneRegions: async () => [] }), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?scene=lobby&region=nope",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    expect(String(res.json().error)).toContain("unknown region");
    await app.close();
  });

  it("400s when a region id is given without a scene to resolve it in", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?region=counter",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("400s on a malformed region value (neither a box nor a legal id)", async () => {
    const app = await buildApp({ store: makeStore(), config });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?scene=lobby&region=1,2,3",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("applies the region filter on the floor-plan position heatmap", async () => {
    let received: { region?: readonly number[] } | undefined;
    const app = await buildApp({
      store: makeStore({
        getSceneRegions: async () => [stored],
        cameraPositionHeatmap: async (_projectId, opts) => {
          received = opts;
          return [];
        },
      }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/position?scene=lobby&region=counter",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received?.region).toEqual(stored.bounds);
    await app.close();
  });

  it("applies the region filter on the aggregate paths (#325)", async () => {
    const received: Array<{ region?: readonly number[]; cameraType?: string } | undefined> = [];
    const app = await buildApp({
      store: makeStore({
        getSceneRegions: async () => [stored],
        aggregateTrajectories: async (_projectId, opts) => {
          received.push(opts);
          return [];
        },
      }),
      config,
    });
    const get = (query: string) =>
      app.inject({
        method: "GET",
        url: `/api/v1/paths?${query}`,
        headers: { "x-api-key": "valid-key" },
      });

    expect((await get("scene=lobby&region=counter&cameraMode=first-person")).statusCode).toBe(200);
    expect((await get("region=0,0,0,2,2,2")).statusCode).toBe(200);
    expect((await get("scene=lobby")).statusCode).toBe(200);
    expect(received.map((opts) => opts?.region)).toEqual([
      stored.bounds,
      [0, 0, 0, 2, 2, 2],
      undefined,
    ]);
    expect(received[0]?.cameraType).toBe("free");

    // The same refusals as the other spatial endpoints, before the store is asked.
    const unknown = await get("scene=lobby&region=nope");
    expect(unknown.statusCode).toBe(400);
    expect(String(unknown.json().error)).toContain("unknown region");
    expect((await get("region=counter")).statusCode).toBe(400);
    expect((await get("scene=lobby&region=1,2,3")).statusCode).toBe(400);
    expect(received).toHaveLength(3);
    await app.close();
  });

  it("applies the region filter on the spatial error heatmap", async () => {
    let received: { region?: readonly number[] } | undefined;
    const app = await buildApp({
      store: makeStore({
        getSceneRegions: async () => [stored],
        errorHeatmap: async (_projectId, opts) => {
          received = opts;
          return [];
        },
      }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/errors?scene=lobby&region=counter",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received?.region).toEqual(stored.bounds);
    await app.close();
  });

  it("applies the region filter on the boundary heatmap and its stats", async () => {
    let heatmapRegion: readonly number[] | undefined;
    let statsRegion: readonly number[] | undefined;
    const app = await buildApp({
      store: makeStore({
        getSceneRegions: async () => [stored],
        boundaryHeatmap: async (_projectId, opts) => {
          heatmapRegion = opts?.region;
          return [];
        },
        boundaryHeatmapStats: async (_projectId, opts) => {
          statsRegion = opts?.region;
          return { cells: 0, hits: 0 };
        },
      }),
      config,
    });
    const heat = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/boundary?scene=lobby&region=counter",
      headers: { "x-api-key": "valid-key" },
    });
    const stats = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/boundary/stats?scene=lobby&region=counter",
      headers: { "x-api-key": "valid-key" },
    });
    expect(heat.statusCode).toBe(200);
    expect(stats.statusCode).toBe(200);
    expect(heatmapRegion).toEqual(stored.bounds);
    expect(statsRegion).toEqual(stored.bounds);
    await app.close();
  });

  it("uses the region box to derive the voxel cellSize when none is pinned (ADR 0040 §1)", async () => {
    let received: { cellSize?: number } | undefined;
    const app = await buildApp({
      store: makeStore({
        getSceneRegions: async () => [
          { ...stored, regionId: "hall", bounds: [0, 0, 0, 128, 4, 8] },
        ],
        worldHeatmap: async (_projectId, opts) => {
          received = opts;
          return [];
        },
      }),
      config,
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/heatmaps/world?scene=lobby&region=hall",
      headers: { "x-api-key": "valid-key" },
    });
    expect(res.statusCode).toBe(200);
    expect(received?.cellSize).toBeGreaterThan(0.5);
    await app.close();
  });
});
