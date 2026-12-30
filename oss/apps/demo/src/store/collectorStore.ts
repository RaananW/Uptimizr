import {
  buildBacktrackRatio,
  buildBoundaryContacts,
  buildBoundaryHeatmap,
  buildBoundaryHeatmapStats,
  buildCameraDirectionHeatmap,
  buildCameraDistance,
  buildCameraGestures,
  buildCameraPositionHeatmap,
  buildCapabilityChanges,
  buildClickGazeRay,
  buildCustomEventVocabulary,
  buildCompileStalls,
  buildArPlacementTimeToPlace,
  buildArPlacementAttempts,
  buildArPlacementSurfaces,
  buildDeadClicks,
  buildAggregateTrajectories,
  buildDistinctScenes,
  buildErrorHeatmap,
  buildEventTypeCounts,
  buildFlowHeatmap,
  buildFpsHistogram,
  buildFrameTimePercentiles,
  buildFunnel,
  buildSceneRetention,
  buildGazeHeatmap,
  buildGazeHeatmapStats,
  buildGraphicsDiagnosticCounts,
  buildRenderingTechnology,
  buildHoverDwell,
  buildInteractionsBySource,
  buildJankRate,
  buildLoadBounceFunnel,
  buildListSessions,
  buildMeshBlindSpots,
  buildMeshDwell,
  buildMeshInteractionKinds,
  buildReachability,
  buildNavigationStats,
  buildPerfByDevice,
  buildPerfByScene,
  buildPerfChurn,
  buildPerfDistribution,
  buildPerfHeatmap,
  buildPerfSummary,
  buildPointerHeatmap,
  buildMeshUvHeatmap,
  buildRageClicks,
  buildRenderScaleTruth,
  buildResourcePercentiles,
  buildResourceSummary,
  buildSceneCoverage,
  buildSessionTrajectory,
  buildStabilityCounts,
  buildTimeseries,
  buildTopInputActions,
  buildTopMeshes,
  buildTopMeshesBySource,
  buildTopMeshesTrend,
  buildViewCoverageHistogram,
  buildVariantLeaderboard,
  buildWorldHeatmap,
  buildWorldHeatmapStats,
  buildXrAbandonment,
  buildXrLocomotionComfort,
  buildTrackingQuality,
  buildXrRotationRate,
  buildXrSourceUsage,
  defaultCellSizeForBounds,
  duckdbDialect,
  foldCustomEventVocabulary,
  foldVariantLeaderboard,
  nodeSampleRowToEvent,
  type CustomEventVocabularySampleRow,
  type FunnelStepInput,
  type QuerySpec,
  type SpatialStatsRow,
  type VariantLeaderboardCountsRow,
  type WorldAabb,
} from "@uptimizr/db/query";
import {
  annotationSchema,
  anyEventSchema,
  funnelStepSchema,
  funnelStepsSchema,
  glossaryEntrySchema,
  panelSpecV1Schema,
  savedAnalysisSchema,
  sceneProxySchema,
  sceneRegionsSchema,
  testVariantsSchema,
  type AnyEvent,
} from "@uptimizr/schema";
import { testVariantsIssue, type TestVariantsRequest } from "@uptimizr/metrics";
import { DEMO_PROJECT_ID } from "./constants.js";
import { readProjectContext } from "./contextCache.js";
import { DemoMetadataLimitError, type WasmDb } from "./db.js";

/** A minimal HTTP request as forwarded from the service worker. */
export interface DemoRequest {
  method: string;
  /** Absolute or origin-relative URL. */
  url: string;
  body?: string;
}

/** A minimal HTTP response the service worker turns into a real `Response`. */
export interface DemoResponse {
  status: number;
  body: unknown;
  contentType?: string;
}

/** Superset of every builder option, all optional — see note in collectorStore. */
interface DemoOpts {
  since?: number;
  until?: number;
  bins?: number;
  limit?: number;
  cellSize?: number;
  bucket?: number;
  bucketMs?: number;
  bucketSize?: number;
  interval?: number;
  type?: string;
  scene?: string;
  source?: string;
  session?: string;
  mesh?: string;
  cameraType?: string;
  minRepeats?: number;
  center?: [number, number, number];
  groupByOrigin?: boolean;
  originVoxel?: [number, number, number];
  region?: WorldAabb;
  severity?: string;
  category?: string;
  errorKind?: string;
}

/** Map the dashboard camera-mode toggle to the stored `cameraType` (mirrors query.ts). */
function cameraTypeForMode(mode: string | null): string | undefined {
  if (mode === "first-person") return "free";
  if (mode === "viewer") return "arc-rotate";
  return undefined;
}

function num(sp: URLSearchParams, key: string): number | undefined {
  const raw = sp.get(key);
  if (raw === null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function str(sp: URLSearchParams, key: string): string | undefined {
  return sp.get(key) ?? undefined;
}

/** Build the shared option bag from the query string (range + common filters). */
function readOpts(sp: URLSearchParams): DemoOpts {
  return {
    since: num(sp, "since"),
    until: num(sp, "until"),
    bins: num(sp, "bins"),
    limit: num(sp, "limit"),
    cellSize: num(sp, "cellSize"),
    bucket: num(sp, "bucket"),
    bucketMs: num(sp, "bucketMs"),
    bucketSize: num(sp, "bucketSize"),
    interval: num(sp, "interval"),
    type: str(sp, "type"),
    scene: str(sp, "scene"),
    source: str(sp, "source"),
    session: str(sp, "session"),
    mesh: str(sp, "mesh"),
    cameraType: cameraTypeForMode(sp.get("cameraMode")),
    minRepeats: num(sp, "minRepeats"),
    region: parseRegion(sp.get("region")),
    severity: str(sp, "severity"),
    category: str(sp, "category"),
    errorKind: str(sp, "errorKind"),
  };
}

function ok(body: unknown): DemoResponse {
  return { status: 200, body };
}

/**
 * The metadata surface (#310): `annotations`, `glossary` and `analyses`.
 *
 * Returns `null` when the path is not one of them, so `handleRequest` can fall
 * through to the read table. Payloads go through the same `@uptimizr/schema`
 * contracts the collector validates with, so a body the real collector would
 * reject is rejected here too — the demo is a fair rehearsal, not a lenient one.
 *
 * Rows written here are attributed to `agent`: in the demo the assistant is the
 * only thing that writes, and the demo has no dashboard-session marker to
 * distinguish.
 */
async function handleMetadata(
  db: WasmDb,
  req: DemoRequest,
  path: string,
  sp: URLSearchParams,
): Promise<DemoResponse | null> {
  const author = { authorKind: "agent" as const, authorKeyId: null };
  const parseBody = (): unknown => {
    try {
      return JSON.parse(req.body ?? "{}");
    } catch {
      return undefined;
    }
  };
  /** The collector's own `409` wording, so the demo behaves the same way. */
  const full = (table: string, limit: number): DemoResponse => ({
    status: 409,
    body: { error: `project has reached its limit of ${limit} ${table} rows` },
  });

  if (path === "/api/v1/annotations") {
    if (req.method === "GET") {
      return ok(
        await db.listAnnotations({
          targetKind: sp.get("targetKind") ?? undefined,
          targetId: sp.get("targetId") ?? undefined,
          since: sp.has("since") ? Number(sp.get("since")) : undefined,
          until: sp.has("until") ? Number(sp.get("until")) : undefined,
        }),
      );
    }
    if (req.method === "POST") {
      const parsed = annotationSchema.safeParse(parseBody());
      if (!parsed.success) return { status: 400, body: { error: "invalid annotation" } };
      try {
        return { status: 201, body: await db.createAnnotation(parsed.data, author) };
      } catch (err) {
        if (err instanceof DemoMetadataLimitError) return full(err.table, err.limit);
        throw err;
      }
    }
  }
  const annotationId = path.match(/^\/api\/v1\/annotations\/([^/]+)$/);
  if (annotationId && req.method === "DELETE") {
    const deleted = await db.deleteAnnotation(decodeURIComponent(annotationId[1]!));
    return deleted
      ? { status: 204, body: null }
      : { status: 404, body: { error: "annotation not found" } };
  }

  if (path === "/api/v1/glossary" && req.method === "GET") return ok(await db.listGlossary());
  const term = path.match(/^\/api\/v1\/glossary\/([^/]+)$/);
  if (term) {
    const decoded = decodeURIComponent(term[1]!);
    if (req.method === "PUT") {
      const body = parseBody() as { meaning?: unknown } | undefined;
      const parsed = glossaryEntrySchema.safeParse({ term: decoded, meaning: body?.meaning });
      if (!parsed.success) return { status: 400, body: { error: "invalid glossary entry" } };
      try {
        return ok(await db.putGlossaryEntry(parsed.data.term, parsed.data.meaning));
      } catch (err) {
        if (err instanceof DemoMetadataLimitError) return full(err.table, err.limit);
        throw err;
      }
    }
    if (req.method === "DELETE") {
      const deleted = await db.deleteGlossaryEntry(decoded);
      return deleted
        ? { status: 204, body: null }
        : { status: 404, body: { error: "term not defined" } };
    }
  }

  if (path === "/api/v1/analyses") {
    if (req.method === "GET") return ok(await db.listSavedAnalyses());
    if (req.method === "POST") {
      const parsed = savedAnalysisSchema.safeParse(parseBody());
      if (!parsed.success) return { status: 400, body: { error: "invalid analysis" } };
      try {
        return { status: 201, body: await db.createSavedAnalysis(parsed.data, author) };
      } catch (err) {
        if (err instanceof DemoMetadataLimitError) return full(err.table, err.limit);
        throw err;
      }
    }
  }
  const analysisId = path.match(/^\/api\/v1\/analyses\/([^/]+)$/);
  if (analysisId && req.method === "DELETE") {
    const deleted = await db.deleteSavedAnalysis(decodeURIComponent(analysisId[1]!));
    return deleted
      ? { status: 204, body: null }
      : { status: 404, body: { error: "analysis not found" } };
  }

  // Pinned panels (#315). Only the shape is checked here: `validatePanelSpec`
  // lives in `@uptimizr/metrics`, and the demo's dashboard renders through the
  // same `specPanel` factory, which validates what it is about to draw.
  if (path === "/api/v1/panels") {
    if (req.method === "GET") return ok(await db.listPanelSpecs());
    if (req.method === "POST") {
      const parsed = panelSpecV1Schema.safeParse(parseBody());
      if (!parsed.success) return { status: 400, body: { error: "invalid panel spec" } };
      try {
        return { status: 201, body: await db.createPanelSpec(parsed.data, author) };
      } catch (err) {
        if (err instanceof DemoMetadataLimitError) return full(err.table, err.limit);
        throw err;
      }
    }
  }
  const panelId = path.match(/^\/api\/v1\/panels\/([^/]+)$/);
  if (panelId) {
    const id = decodeURIComponent(panelId[1]!);
    if (req.method === "PUT") {
      const parsed = panelSpecV1Schema.safeParse(parseBody());
      if (!parsed.success) return { status: 400, body: { error: "invalid panel spec" } };
      const updated = await db.updatePanelSpec(id, parsed.data);
      return updated == null ? { status: 404, body: { error: "panel not found" } } : ok(updated);
    }
    if (req.method === "DELETE") {
      const deleted = await db.deletePanelSpec(id);
      return deleted
        ? { status: 204, body: null }
        : { status: 404, body: { error: "panel not found" } };
    }
  }

  return null;
}

/**
 * Table of every read endpoint, mapping the route path to the dialect-agnostic
 * builder it runs (mirroring the collector's `query.ts` one-to-one). The opts
 * superset is structurally assignable to each builder's narrower option type
 * because every field is optional, so one bag drives them all.
 */
type BuilderRoute = (pid: string, opts: DemoOpts, sp: URLSearchParams) => QuerySpec;

/**
 * Read routes handled out-of-band in {@link handleRequest} rather than through
 * {@link READ_ROUTES} — the parameterized session/scene endpoints plus the static
 * scene-representation listing. Listed in the collector's `:param` literal form so
 * the route-parity test (`routeParity.test.ts`) can diff this demo's coverage
 * against the collector's `query.ts` one-to-one. Keep in sync with the handlers
 * below.
 */
export const DEMO_SPECIAL_GET_ROUTES = [
  // Key identity + agent audit (#309). The demo is keyless and single-tenant, so
  // `whoami` describes the one demo project and the audit trail is always empty
  // — there is no key whose activity could be attributed.
  "/api/v1/whoami",
  "/api/v1/audit",
  // Project context document (ADR 0051 §5), assembled in `projectContext.ts`.
  "/api/v1/context",
  "/api/v1/sessions/:sessionId/trajectory",
  "/api/v1/sessions/:id/events",
  "/api/v1/sessions/:id/meta",
  "/api/v1/scene-representations",
  "/api/v1/scenes/:sceneId/representation",
  "/api/v1/scene-regions",
  "/api/v1/scenes/:sceneId/regions",
  "/api/v1/funnel",
  "/api/v1/variant-leaderboard",
  // Custom-event vocabulary (ADR 0051 §5): the SQL samples raw payloads and a
  // pure fold turns them into prop types, so it cannot go through the synchronous
  // builder table, whose rows are returned verbatim.
  "/api/v1/vocabulary/custom-events",
  // Large-scene spatial routes (ADR 0040): handled out-of-band because they need
  // an async, bounds-driven `cellSize` (from the scene registry / region box) that
  // the synchronous {@link READ_ROUTES} builder table can't resolve, and the two
  // `/stats` routes wrap their totals in a `{ cellSize, cells, hits }` envelope.
  "/api/v1/heatmaps/world",
  "/api/v1/heatmaps/world/stats",
  "/api/v1/heatmaps/gaze",
  "/api/v1/heatmaps/gaze/stats",
  "/api/v1/heatmaps/boundary",
  "/api/v1/heatmaps/boundary/stats",
] as const;

/** The spatial heatmap routes resolved via {@link handleSpatialHeatmap}. */
const SPATIAL_HEATMAP_ROUTES = new Set<string>([
  "/api/v1/heatmaps/world",
  "/api/v1/heatmaps/world/stats",
  "/api/v1/heatmaps/gaze",
  "/api/v1/heatmaps/gaze/stats",
  "/api/v1/heatmaps/boundary",
  "/api/v1/heatmaps/boundary/stats",
]);

export const READ_ROUTES: Record<string, BuilderRoute> = {
  "/api/v1/sessions": (pid, o) => buildListSessions(pid, o, duckdbDialect),
  "/api/v1/heatmaps/pointer": (pid, o) => buildPointerHeatmap(pid, o, duckdbDialect),
  "/api/v1/heatmaps/mesh-uv": (pid, o) => buildMeshUvHeatmap(pid, o, duckdbDialect),
  "/api/v1/heatmaps/camera": (pid, o) => buildCameraDirectionHeatmap(pid, o, duckdbDialect),
  "/api/v1/heatmaps/position": (pid, o) => buildCameraPositionHeatmap(pid, o, duckdbDialect),
  "/api/v1/heatmaps/click-rays": (pid, o) => buildClickGazeRay(pid, o, duckdbDialect),
  "/api/v1/heatmaps/flow": (pid, o, sp) =>
    buildFlowHeatmap(
      pid,
      {
        ...o,
        groupByOrigin: sp.get("groupByOrigin") === "true" || sp.get("groupByOrigin") === "1",
        originVoxel: parseVoxel(sp.get("originVoxel")),
      },
      duckdbDialect,
    ),
  "/api/v1/meshes/top": (pid, o) => buildTopMeshes(pid, o, duckdbDialect),
  "/api/v1/meshes/sources": (pid, o) => buildTopMeshesBySource(pid, o, duckdbDialect),
  "/api/v1/meshes/trend": (pid, o) => buildTopMeshesTrend(pid, o, duckdbDialect),
  "/api/v1/meshes/kinds": (pid, o) => buildMeshInteractionKinds(pid, o, duckdbDialect),
  "/api/v1/meshes/reachability": (pid, o) => buildReachability(pid, o, duckdbDialect),
  "/api/v1/meshes/dwell": (pid, o) => buildMeshDwell(pid, o, duckdbDialect),
  "/api/v1/meshes/blind-spots": (pid, o) => buildMeshBlindSpots(pid, o, duckdbDialect),
  "/api/v1/clicks/dead": (pid, o) => buildDeadClicks(pid, o, duckdbDialect),
  "/api/v1/clicks/rage": (pid, o) => buildRageClicks(pid, o, duckdbDialect),
  "/api/v1/hover/dwell": (pid, o) => buildHoverDwell(pid, o, duckdbDialect),
  "/api/v1/perf/compile-stalls": (pid, o) => buildCompileStalls(pid, o, duckdbDialect),
  "/api/v1/perf": (pid, o) => buildPerfSummary(pid, o, duckdbDialect),
  "/api/v1/perf/render-scale": (pid, o) => buildRenderScaleTruth(pid, o, duckdbDialect),
  "/api/v1/perf/resources": (pid, o) => buildResourceSummary(pid, o, duckdbDialect),
  "/api/v1/perf/distribution": (pid, o) => buildPerfDistribution(pid, o, duckdbDialect),
  "/api/v1/perf/fps-histogram": (pid, o) => buildFpsHistogram(pid, o, duckdbDialect),
  "/api/v1/perf/frame-time": (pid, o) => buildFrameTimePercentiles(pid, o, duckdbDialect),
  "/api/v1/perf/jank": (pid, o) => buildJankRate(pid, o, duckdbDialect),
  "/api/v1/perf/churn": (pid, o, sp) =>
    buildPerfChurn(
      pid,
      {
        ...o,
        windowMs: num(sp, "windowMs"),
        fpsThreshold: num(sp, "fpsThreshold"),
        stallMs: num(sp, "stallMs"),
      },
      duckdbDialect,
    ),
  "/api/v1/perf/by-device": (pid, o) => buildPerfByDevice(pid, o, duckdbDialect),
  "/api/v1/perf/by-scene": (pid, o) => buildPerfByScene(pid, o, duckdbDialect),
  "/api/v1/perf/resource-percentiles": (pid, o) => buildResourcePercentiles(pid, o, duckdbDialect),
  "/api/v1/perf/stability": (pid, o) => buildStabilityCounts(pid, o, duckdbDialect),
  "/api/v1/capabilities": (pid, o) => buildCapabilityChanges(pid, o, duckdbDialect),
  "/api/v1/graphics-diagnostics": (pid, o) => buildGraphicsDiagnosticCounts(pid, o, duckdbDialect),
  "/api/v1/rendering-technology": (pid, o) => buildRenderingTechnology(pid, o, duckdbDialect),
  "/api/v1/camera-gestures": (pid, o) => buildCameraGestures(pid, o, duckdbDialect),
  "/api/v1/coverage": (pid, o) => buildSceneCoverage(pid, o, duckdbDialect),
  "/api/v1/heatmaps/perf": (pid, o) => buildPerfHeatmap(pid, o, duckdbDialect),
  "/api/v1/coverage/view-histogram": (pid, o) => buildViewCoverageHistogram(pid, o, duckdbDialect),
  "/api/v1/heatmaps/errors": (pid, o) => buildErrorHeatmap(pid, o, duckdbDialect),
  "/api/v1/camera/distance": (pid, o, sp) =>
    buildCameraDistance(pid, { ...o, center: parseCenter(sp) }, duckdbDialect),
  "/api/v1/navigation": (pid, o) => buildNavigationStats(pid, o, duckdbDialect),
  "/api/v1/backtrack": (pid, o) => buildBacktrackRatio(pid, o, duckdbDialect),
  "/api/v1/xr/rotation": (pid, o) => buildXrRotationRate(pid, o, duckdbDialect),
  "/api/v1/xr/sources": (pid, o) => buildXrSourceUsage(pid, o, duckdbDialect),
  "/api/v1/xr/abandonment": (pid, o) => buildXrAbandonment(pid, o, duckdbDialect),
  "/api/v1/xr/locomotion": (pid, o) => buildXrLocomotionComfort(pid, o, duckdbDialect),
  "/api/v1/xr/boundary-contacts": (pid, o) => buildBoundaryContacts(pid, o, duckdbDialect),
  "/api/v1/xr/tracking": (pid, o) => buildTrackingQuality(pid, o, duckdbDialect),
  "/api/v1/ar/placement/time-to-place": (pid, o) =>
    buildArPlacementTimeToPlace(pid, o, duckdbDialect),
  "/api/v1/ar/placement/attempts": (pid, o) => buildArPlacementAttempts(pid, o, duckdbDialect),
  "/api/v1/ar/placement/surfaces": (pid, o) => buildArPlacementSurfaces(pid, o, duckdbDialect),
  "/api/v1/interactions/sources": (pid, o) => buildInteractionsBySource(pid, o, duckdbDialect),
  "/api/v1/input-actions/top": (pid, o) => buildTopInputActions(pid, o, duckdbDialect),
  "/api/v1/scenes": (pid, o) => buildDistinctScenes(pid, o, duckdbDialect),
  "/api/v1/timeseries": (pid, o) => buildTimeseries(pid, o, duckdbDialect),
  "/api/v1/event-counts": (pid, o) => buildEventTypeCounts(pid, o, duckdbDialect),
  "/api/v1/load-bounce": (pid, o, sp) =>
    buildLoadBounceFunnel(pid, { ...o, bands: parseBands(sp.get("bands")) }, duckdbDialect),
  "/api/v1/paths": (pid, o) => buildAggregateTrajectories(pid, o, duckdbDialect),
  "/api/v1/scene-retention": (pid, o) => buildSceneRetention(pid, o, duckdbDialect),
};

/** Whether the demo answers a collector read route, given in its `:param` form. */
const servesRoute = (path: string): boolean =>
  path in READ_ROUTES || (DEMO_SPECIAL_GET_ROUTES as readonly string[]).includes(path);

/**
 * Parse the optional `bands` query param (ascending positive ms boundaries) for
 * the load→bounce funnel. Mirrors the collector's lenient contract: an absent,
 * empty, or malformed value falls back to the builder's default bands.
 */
function parseBands(raw: string | null): number[] | undefined {
  if (!raw) return undefined;
  const parts = raw.split(",").map((s) => Number(s.trim()));
  const valid =
    parts.length > 0 &&
    parts.length <= 16 &&
    parts.every((n, i) => Number.isFinite(n) && n > 0 && (i === 0 || n > (parts[i - 1] ?? 0)));
  return valid ? parts : undefined;
}

function parseVoxel(raw: string | null): [number, number, number] | undefined {
  if (!raw) return undefined;
  const parts = raw.split(",").map(Number);
  return parts.length === 3 ? [parts[0]!, parts[1]!, parts[2]!] : undefined;
}

function parseCenter(sp: URLSearchParams): [number, number, number] | undefined {
  const x = num(sp, "centerX");
  const y = num(sp, "centerY");
  const z = num(sp, "centerZ");
  if (x == null && y == null && z == null) return undefined;
  return [x ?? 0, y ?? 0, z ?? 0];
}

/**
 * Parse a `region=minX,minY,minZ,maxX,maxY,maxZ` world-space AABB (ADR 0040 §4),
 * mirroring the collector's `regionFilter`. Leniently returns `undefined` for
 * anything that isn't six finite numbers with `max >= min` on every axis (the
 * collector 400s; the backend-less demo just falls back to the whole scene).
 */
function parseRegion(raw: string | null): WorldAabb | undefined {
  if (!raw) return undefined;
  // A registry region id (no commas) is resolved asynchronously against the
  // stored regions by {@link resolveRegionId}; only an explicit box parses here.
  if (!raw.includes(",")) return undefined;
  const p = raw.split(",").map((s) => Number(s.trim()));
  if (p.length !== 6 || p.some((n) => !Number.isFinite(n))) return undefined;
  const [minX, minY, minZ, maxX, maxY, maxZ] = p as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (maxX < minX || maxY < minY || maxZ < minZ) return undefined;
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

/**
 * Resolve a `region=<registered-id>` filter to the stored box (ADR 0051 §2),
 * mirroring the collector's `resolveRegionFilter`. An explicit box has already
 * been parsed by {@link parseRegion}; this fills in the named form. Regions are
 * keyed per scene, so an id without a `scene` (or one that was never registered)
 * leaves the query unfiltered — the collector 400s, the backend-less demo falls
 * back to the whole scene like it does for every other malformed filter.
 */
async function resolveRegionId(db: WasmDb, sp: URLSearchParams, opts: DemoOpts): Promise<DemoOpts> {
  const raw = sp.get("region");
  if (!raw || raw.includes(",") || opts.region != null || opts.scene == null) return opts;
  const stored = await db.getSceneRegions(opts.scene);
  const match = stored.find((r) => r.regionId === raw);
  if (!match || match.bounds.length !== 6) return opts;
  return { ...opts, region: match.bounds as unknown as WorldAabb };
}

/**
 * Resolve the effective voxel `cellSize` for a spatial heatmap (ADR 0040 §1),
 * mirroring the collector's `resolveSpatialCellSize`: a pinned `cellSize` wins,
 * else a `region` box sizes the cells, else the selected scene's registered world
 * bounds do. Returns `undefined` when no extent is known (builder default).
 */
async function resolveSpatialCellSize(db: WasmDb, o: DemoOpts): Promise<number | undefined> {
  if (o.cellSize != null) return o.cellSize;
  if (o.region != null) return defaultCellSizeForBounds(o.region) ?? undefined;
  if (o.scene != null) {
    const bounds = (await db.getSceneRepresentation(o.scene))?.bounds;
    if (bounds && bounds.length === 6) {
      return defaultCellSizeForBounds(bounds as unknown as WorldAabb) ?? undefined;
    }
  }
  return undefined;
}

/**
 * Serve one of the four large-scene spatial routes (ADR 0040). The world/gaze
 * heatmap and its `/stats` sibling share the same resolved `cellSize` (so the
 * displayed voxels and the coverage totals are binned on one grid); the `/stats`
 * routes wrap their totals in the collector's `{ cellSize, cells, hits }` shape.
 */
async function handleSpatialHeatmap(
  db: WasmDb,
  pid: string,
  path: string,
  o: DemoOpts,
): Promise<DemoResponse> {
  const cellSize = await resolveSpatialCellSize(db, o);
  const opts = { ...o, cellSize };
  if (path === "/api/v1/heatmaps/world") {
    return ok(await db.all(buildWorldHeatmap(pid, opts, duckdbDialect)));
  }
  if (path === "/api/v1/heatmaps/gaze") {
    return ok(await db.all(buildGazeHeatmap(pid, opts, duckdbDialect)));
  }
  if (path === "/api/v1/heatmaps/boundary") {
    return ok(await db.all(buildBoundaryHeatmap(pid, opts, duckdbDialect)));
  }
  const build =
    path === "/api/v1/heatmaps/world/stats"
      ? buildWorldHeatmapStats
      : path === "/api/v1/heatmaps/gaze/stats"
        ? buildGazeHeatmapStats
        : buildBoundaryHeatmapStats;
  const rows = await db.all<SpatialStatsRow>(build(pid, opts, duckdbDialect));
  const stats = rows[0] ?? { cells: 0, hits: 0 };
  return ok({ cellSize: cellSize ?? 0.5, cells: Number(stats.cells), hits: Number(stats.hits) });
}

/**
 * Route one forwarded request to the in-browser store. This is the in-page
 * analogue of the collector's Fastify routes: same paths, same query params,
 * same JSON responses — only the engine (DuckDB-Wasm) and the transport (a
 * service-worker message) differ. Auth is a no-op: the demo is single-tenant and
 * public, so any/empty `x-api-key` resolves to the one demo project.
 */
export async function handleRequest(db: WasmDb, req: DemoRequest): Promise<DemoResponse> {
  const url = new URL(req.url, "http://demo.local");
  const path = url.pathname;
  const sp = url.searchParams;
  const pid = DEMO_PROJECT_ID;

  if (path === "/health") return ok({ status: "ok" });

  // Key identity (#309). The demo has no keys — every request resolves to the
  // single public demo project — so `whoami` reports one fixed identity and the
  // audit trail is always empty. It carries `annotate` (#310) so the assistant's
  // "Annotate this" / "Save this analysis" actions are demonstrable; the data
  // lives only in the visitor's own browser.
  if (req.method === "GET" && path === "/api/v1/whoami") {
    return ok({
      projectId: pid,
      keyId: "demo",
      capabilities: ["query", "annotate"],
      label: "demo",
      rateLimit: null,
      rateLimitSource: "default",
    });
  }
  if (req.method === "GET" && path === "/api/v1/audit") return ok([]);

  // Project context (ADR 0051 §5): the names an agent reads before it asks anything.
  if (req.method === "GET" && path === "/api/v1/context") {
    return ok(await readProjectContext(db, servesRoute));
  }

  // Conditional subscriptions (#311, ADR 0051 §6). The demo runs entirely in the
  // browser with no scheduler, no timers and no way to make an outbound request,
  // so it has none and always will: the read answers with an empty list and the
  // dashboard's Subscriptions panel renders its "none configured" state instead
  // of a 404.
  //
  // Deliberately NOT in {@link DEMO_SPECIAL_GET_ROUTES}: that list exists to be
  // diffed against the collector's `query.ts` (see `routeParity.test.ts`), and
  // this route is served by `routes/subscriptions.ts`. Adding it there would
  // make the parity test report a stale route.
  if (req.method === "GET" && path === "/api/v1/subscriptions") return ok([]);

  if (req.method === "POST" && path === "/api/v1/collect") {
    return handleCollect(db, req.body);
  }

  const trajectory = path.match(/^\/api\/v1\/sessions\/([^/]+)\/trajectory$/);
  if (req.method === "GET" && trajectory) {
    const sessionId = decodeURIComponent(trajectory[1]!);
    const rows = await db.all(
      buildSessionTrajectory(pid, { ...readOpts(sp), session: sessionId }, duckdbDialect),
    );
    return ok(rows);
  }

  const sessionEvents = path.match(/^\/api\/v1\/sessions\/([^/]+)\/events$/);
  if (req.method === "GET" && sessionEvents) {
    return handleSessionEvents(db, decodeURIComponent(sessionEvents[1]!));
  }

  const sessionMeta = path.match(/^\/api\/v1\/sessions\/([^/]+)\/meta$/);
  if (req.method === "GET" && sessionMeta) {
    return handleSessionMeta(db, decodeURIComponent(sessionMeta[1]!));
  }

  // Scene registry (ADR 0014): the playground auto-registers its scene proxy so
  // world/gaze heatmaps and session replay can render the scene's geometry. The
  // demo persists it in the in-browser store exactly like the collector, then
  // serves it back (or 404s) so the dashboard sees identical behavior.
  if (path === "/api/v1/scene-representations") {
    return ok(await db.listSceneRepresentations());
  }
  const representation = path.match(/^\/api\/v1\/scenes\/([^/]+)\/representation$/);
  if (representation) {
    const sceneId = decodeURIComponent(representation[1]!);
    if (req.method === "PUT") {
      let body: { proxy?: unknown; label?: unknown };
      try {
        body = JSON.parse(req.body ?? "{}") as { proxy?: unknown; label?: unknown };
      } catch {
        return { status: 400, body: { error: "invalid JSON" } };
      }
      const result = sceneProxySchema.safeParse(body.proxy);
      if (!result.success) {
        return { status: 400, body: { error: "invalid scene proxy" } };
      }
      if (result.data.sceneId !== sceneId) {
        return { status: 400, body: { error: "proxy sceneId does not match path" } };
      }
      const label = typeof body.label === "string" ? body.label : null;
      await db.putSceneProxy(result.data, label);
      return ok(await db.getSceneRepresentation(sceneId));
    }
    if (req.method === "GET") {
      const stored = await db.getSceneRepresentation(sceneId);
      if (!stored) return { status: 404, body: { error: "scene representation not found" } };
      return ok(stored);
    }
  }

  // Scene regions (ADR 0051 §2): named, labelled boxes that give a scene a
  // vocabulary for *where*, and back the `region=<id>` query filter. Mirrors the
  // collector's PUT/GET pair, including replace-the-set semantics.
  if (path === "/api/v1/scene-regions" && req.method === "GET") {
    return ok(await db.listSceneRegions());
  }
  const regions = path.match(/^\/api\/v1\/scenes\/([^/]+)\/regions$/);
  if (regions) {
    const sceneId = decodeURIComponent(regions[1]!);
    if (req.method === "PUT") {
      let body: { regions?: unknown };
      try {
        body = JSON.parse(req.body ?? "{}") as { regions?: unknown };
      } catch {
        return { status: 400, body: { error: "invalid JSON" } };
      }
      const result = sceneRegionsSchema.safeParse(body.regions);
      if (!result.success) return { status: 400, body: { error: "invalid scene regions" } };
      await db.putSceneRegions(sceneId, result.data);
      return ok(await db.getSceneRegions(sceneId));
    }
    if (req.method === "GET") {
      return ok(await db.getSceneRegions(sceneId));
    }
  }

  // Project metadata (#310, ADR 0051 §5): annotations, glossary, saved
  // analyses. The demo has no keys, so its one identity holds `annotate` and
  // these writes are allowed — showing the feature is the point of the demo. It
  // mirrors the collector's status codes, including 400 on a payload the shared
  // schema rejects and 404 on an unknown id.
  const metadata = await handleMetadata(db, req, path, sp);
  if (metadata) return metadata;

  if (req.method === "GET") {
    // Funnel (#78): `steps` is a JSON array validated against the shared schema,
    // mirroring the collector's `GET /api/v1/funnel` (400 on bad input). It is the
    // one read route whose body is too rich for the flat `readOpts` bag.
    if (path === "/api/v1/funnel") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(sp.get("steps") ?? "");
      } catch {
        return { status: 400, body: { error: "steps must be a JSON array" } };
      }
      const result = funnelStepsSchema.safeParse(parsed);
      if (!result.success) {
        return { status: 400, body: { error: "invalid funnel steps" } };
      }
      const rows = await db.all(
        buildFunnel(
          pid,
          { ...readOpts(sp), steps: result.data as readonly FunnelStepInput[] },
          duckdbDialect,
        ),
      );
      return ok(rows);
    }

    // Variant → conversion leaderboard (#150): optional single-step `variant` and
    // `conversion` predicates (JSON), validated against the shared
    // `funnelStepSchema`, mirroring the collector's `GET /api/v1/variant-leaderboard`
    // (400 on bad input). Both are optional — omit for the default all-custom view.
    if (path === "/api/v1/variant-leaderboard") {
      const parsePredicate = (raw: string, field: string) => {
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          return { error: `${field} must be a JSON object` };
        }
        const result = funnelStepSchema.safeParse(json);
        if (!result.success) return { error: `invalid ${field}` };
        return { data: result.data as FunnelStepInput };
      };

      let variant: FunnelStepInput | undefined;
      const variantRaw = sp.get("variant");
      if (variantRaw != null) {
        const p = parsePredicate(variantRaw, "variant");
        if (p.error) return { status: 400, body: { error: p.error } };
        variant = p.data;
      }
      let conversion: FunnelStepInput | undefined;
      const conversionRaw = sp.get("conversion");
      if (conversionRaw != null) {
        const p = parsePredicate(conversionRaw, "conversion");
        if (p.error) return { status: 400, body: { error: p.error } };
        conversion = p.data;
      }
      let testVariants: string[] | undefined;
      const testVariantsRaw = sp.get("testVariants");
      if (testVariantsRaw != null) {
        const refuse = (error: string) => ({ status: 400, body: { error } });
        let json: unknown;
        try {
          json = JSON.parse(testVariantsRaw);
        } catch {
          return refuse("testVariants must be a JSON array of names");
        }
        const result = testVariantsSchema.safeParse(json);
        if (!result.success) return refuse("testVariants must be 2 to 50 different variant names");
        testVariants = result.data;
        const issue = testVariantsIssue({
          variant: variant as TestVariantsRequest["variant"],
          conversion: conversion as TestVariantsRequest["conversion"],
          testVariants,
        });
        if (issue != null) return refuse(issue);
      }

      const rows = await db.all<VariantLeaderboardCountsRow>(
        buildVariantLeaderboard(
          pid,
          { ...readOpts(sp), variant, conversion, testVariants },
          duckdbDialect,
        ),
      );
      return ok(foldVariantLeaderboard(rows));
    }

    // Discovered custom-event vocabulary (ADR 0051 §5), mirroring the collector's
    // `GET /api/v1/vocabulary/custom-events`: the query counts events and samples
    // each name's most recent payloads, and `foldCustomEventVocabulary` derives the
    // `props` keys and coarse types from them. The raw payload never leaves here.
    if (path === "/api/v1/vocabulary/custom-events") {
      const rows = await db.all<CustomEventVocabularySampleRow>(
        buildCustomEventVocabulary(pid, readOpts(sp), duckdbDialect),
      );
      return ok(foldCustomEventVocabulary(rows));
    }

    const route = READ_ROUTES[path];
    if (route) {
      const rows = await db.all(route(pid, await resolveRegionId(db, sp, readOpts(sp)), sp));
      return ok(rows);
    }

    // Large-scene spatial routes (ADR 0040) — async, bounds-driven cellSize.
    if (SPATIAL_HEATMAP_ROUTES.has(path)) {
      return handleSpatialHeatmap(db, pid, path, await resolveRegionId(db, sp, readOpts(sp)));
    }
  }

  return { status: 404, body: { error: "not found" } };
}

/** Validate and ingest a collect batch, returning `{ accepted, rejected }`. */
async function handleCollect(db: WasmDb, rawBody: string | undefined): Promise<DemoResponse> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody ?? "{}");
  } catch {
    return { status: 400, body: { error: "invalid JSON" } };
  }
  const events = (parsed as { events?: unknown }).events;
  if (!Array.isArray(events)) {
    return { status: 400, body: { error: "missing events array" } };
  }
  const accepted: AnyEvent[] = [];
  let rejected = 0;
  for (const candidate of events) {
    const result = anyEventSchema.safeParse(candidate);
    // The demo is single-tenant: whatever project the embedded playground is
    // configured for, every event is folded into the one public demo project so
    // the dashboard (which reads `DEMO_PROJECT_ID`) sees it.
    if (result.success) accepted.push({ ...result.data, projectId: DEMO_PROJECT_ID });
    else rejected += 1;
  }
  if (accepted.length > 0) await db.insertEvents(accepted);
  return ok({ accepted: accepted.length, rejected });
}

/** Reconstruct a session's events from stored payloads + node samples, ts-ordered. */
async function handleSessionEvents(db: WasmDb, sessionId: string): Promise<DemoResponse> {
  const payloadRows = await db.all<{ payload: string; ts_ms: number }>({
    query: `SELECT payload, epoch_ms(ts) AS ts_ms FROM events
            WHERE project_id = $projectId AND session_id = $sessionId ORDER BY ts ASC, rowid`,
    query_params: { projectId: DEMO_PROJECT_ID, sessionId },
  });
  const nodeRows = await db.all<{
    ts_ms: number;
    sdk_version: string;
    scene_id: string;
    node_id: string;
    bone_id: string;
    child_path: string;
    position: number[];
    rotation: number[];
    scale: number[];
  }>({
    query: `SELECT epoch_ms(ts) AS ts_ms, sdk_version, scene_id, node_id, bone_id, child_path,
                   position, rotation, scale
            FROM node_samples
            WHERE project_id = $projectId AND session_id = $sessionId ORDER BY ts ASC, rowid`,
    query_params: { projectId: DEMO_PROJECT_ID, sessionId },
  });

  const events: AnyEvent[] = [];
  for (const row of payloadRows) {
    try {
      events.push(JSON.parse(row.payload) as AnyEvent);
    } catch {
      /* skip a corrupt payload */
    }
  }
  for (const row of nodeRows) {
    events.push(
      nodeSampleRowToEvent(
        {
          project_id: DEMO_PROJECT_ID,
          session_id: sessionId,
          sdk_version: row.sdk_version,
          scene_id: row.scene_id,
          node_id: row.node_id,
          bone_id: row.bone_id,
          child_path: row.child_path,
          position: row.position,
          rotation: row.rotation,
          scale: row.scale,
        },
        row.ts_ms,
      ),
    );
  }
  events.sort((a, b) => a.ts - b.ts);
  return ok(events);
}

/** Best-effort session descriptor from the session's `session_start` payload. */
async function handleSessionMeta(db: WasmDb, sessionId: string): Promise<DemoResponse> {
  const rows = await db.all<{ payload: string; started_ms: number }>({
    query: `SELECT payload, epoch_ms(ts) AS started_ms FROM events
            WHERE project_id = $projectId AND session_id = $sessionId AND event_type = 'session_start'
            ORDER BY ts ASC LIMIT 1`,
    query_params: { projectId: DEMO_PROJECT_ID, sessionId },
  });
  const first = rows[0];
  if (!first) return { status: 404, body: { error: "session not found" } };
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(first.payload) as Record<string, unknown>;
  } catch {
    /* fall through with empty payload */
  }
  return ok({
    sessionId,
    startedAt: new Date(first.started_ms).toISOString(),
    device: payload.device,
    scene: payload.scene,
    user: payload.user,
  });
}
