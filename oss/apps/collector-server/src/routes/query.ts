import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { Readable } from "node:stream";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  sceneProxySchema,
  sceneRegionsSchema,
  regionIdSchema,
  funnelStepsSchema,
  funnelStepSchema,
  testVariantsSchema,
} from "@uptimizr/schema";
import {
  // The dashboard camera-mode toggle → the stored `cameraType` (ADR 0026).
  // Defined once in `@uptimizr/db`, so this route and the query DSL translate it
  // the same way and cannot drift.
  cameraTypeForMode,
  defaultCellSizeForBounds,
  isWorldSpatialMetric,
  resultEnvelopeSchema,
  resultFormatSchema,
  summarizeRows,
  tableResult,
  type ResultFormat,
  type SpatialScene,
  type SummaryContext,
  type WorldAabb,
} from "@uptimizr/db";
import { allMetrics, testVariantsIssue, type MetricDefinition } from "@uptimizr/metrics";
import type { CollectorConfig } from "../config.js";
import type { CollectorStore } from "../store.js";
import {
  allowRaw,
  bearerToken,
  refuseTokenScope,
  requireAnyToken,
  requireCapability,
} from "../auth.js";

interface Options {
  store: CollectorStore;
  config: CollectorConfig;
}

/** Developer-assigned scene/area filter (ADR 0010). */
const sceneFilter = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,64}$/)
  .optional();

/** Input-source filter (ADR 0011): restrict a heatmap to one kind of pointer. */
const sourceFilter = z
  .enum(["mouse", "touch", "stylus", "pen", "xr-controller", "hand", "gaze", "transient", "other"])
  .optional();

/** Single-session filter: scope an aggregate to one session id. */
const sessionFilter = z.string().min(1).max(128).optional();

/**
 * Camera-mode filter (ADR 0026): the dashboard's high-level viewer/first-person
 * toggle. `viewer` selects orbit/arc-rotate sessions, `first-person` selects
 * free/walkable sessions. Translated to the stored `cameraType` via
 * {@link cameraTypeForMode} before it reaches the aggregation layer.
 */
const cameraModeFilter = z.enum(["viewer", "first-person"]).optional();

/**
 * Result envelope (ADR 0051 §2, design sketch §B.1). Accepted by every
 * registry-served aggregate endpoint, and declared as the `format` filter on
 * each of their registry entries — the registry-route contract test asserts the
 * two stay in step.
 *
 * Omitted or `full` means the response is the bare rows, byte-for-byte what the
 * endpoint has always returned: the dashboard never sends `format`, so it cannot
 * be affected by this. `table` and `summary` are shaped by a single
 * `preSerialization` hook at the bottom of this plugin, so no handler has to
 * know the envelope exists.
 */
const formatFilter = resultFormatSchema.optional();

/**
 * A parsed `region` querystring value: either an explicit box or the id of a
 * region registered in the scene registry (ADR 0051 §2), which the route
 * resolves to that region's stored bounds before the store ever sees it.
 */
export type RegionFilter = { kind: "box"; bounds: WorldAabb } | { kind: "id"; id: string };

/**
 * World-space region filter (ADR 0040 §4, extended by ADR 0051 §2). Accepts
 * either form:
 *
 * - a `minX,minY,minZ,maxX,maxY,maxZ` comma list naming an ad-hoc axis-aligned
 *   box to drill into (validated to six finite numbers with `max >= min` on
 *   every axis) — the original drill-down the dashboard sends; or
 * - the **id of a registered scene region** (`region=checkout-counter`), the
 *   shared vocabulary humans and agents use to talk about places. It is
 *   resolved server-side to the stored bounds by {@link resolveRegionFilter},
 *   so the aggregation layer only ever sees a {@link WorldAabb}.
 *
 * The two are unambiguous: a box always contains commas, a region id never can.
 * Omit for the whole scene.
 */
const regionFilter = z
  .string()
  .optional()
  .transform((val, ctx): RegionFilter | undefined => {
    if (val == null) return undefined;
    if (!val.includes(",")) {
      const id = regionIdSchema.safeParse(val);
      if (!id.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "region must be a registered region id (1-64 chars of [A-Za-z0-9._:-]) " +
            "or 6 comma-separated finite numbers: minX,minY,minZ,maxX,maxY,maxZ",
        });
        return z.NEVER;
      }
      return { kind: "id", id: id.data };
    }
    const parts = val.split(",").map((s) => Number(s.trim()));
    if (parts.length !== 6 || parts.some((n) => !Number.isFinite(n))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "region must be 6 comma-separated finite numbers: minX,minY,minZ,maxX,maxY,maxZ",
      });
      return z.NEVER;
    }
    const [minX, minY, minZ, maxX, maxY, maxZ] = parts as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    if (maxX < minX || maxY < minY || maxZ < minZ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "region max must be >= min on every axis",
      });
      return z.NEVER;
    }
    return { kind: "box", bounds: [minX, minY, minZ, maxX, maxY, maxZ] };
  });

/** Why a `region=<id>` filter could not be resolved, for the 400 body. */
export type RegionResolutionError = { error: string };

export function isRegionError(value: unknown): value is RegionResolutionError {
  return typeof value === "object" && value !== null && "error" in value;
}

/**
 * Resolve a parsed `region` filter to the world box the aggregations take.
 *
 * A box passes straight through. A **region id** is looked up in the scene
 * registry: regions are keyed by `(project, scene, region)`, so the request must
 * also name the `scene` the region belongs to, and an id the project has never
 * registered is a client error (`400`) rather than a silently unfiltered query —
 * an agent must never be told "no hits in the entrance" when it merely misspelt
 * the region. Returns the box, `undefined` when no filter was given, or an error
 * object the caller turns into a `400`.
 */
export async function resolveRegionFilter(
  store: CollectorStore,
  projectId: string,
  scene: string | undefined,
  filter: RegionFilter | undefined,
): Promise<WorldAabb | undefined | RegionResolutionError> {
  if (filter == null) return undefined;
  if (filter.kind === "box") return filter.bounds;
  if (scene == null) {
    return {
      error: "region names a registered region, so the request must also pass a scene",
    };
  }
  const regions = await store.getSceneRegions(projectId, scene);
  const match = regions.find((r) => r.regionId === filter.id);
  if (!match) return { error: `unknown region "${filter.id}" in scene "${scene}"` };
  return match.bounds;
}

/**
 * Resolve the effective voxel `cellSize` for a spatial heatmap (ADR 0040 §1).
 * When the caller pins a `cellSize` it wins. Otherwise the resolution is driven
 * by extent: a `region` drill-down sizes cells to the box, and a single selected
 * `scene` sizes them to its registered world bounds — so large scenes stay
 * legible instead of dissolving into a few coarse blocks. Returns `undefined`
 * when no extent is known, letting the aggregation fall back to its fixed default.
 */
async function resolveSpatialCellSize(
  store: CollectorStore,
  projectId: string,
  opts: { cellSize?: number; scene?: string; region?: WorldAabb },
  request?: FastifyRequest,
): Promise<number | undefined> {
  const resolved = await computeSpatialCellSize(store, projectId, opts);
  if (request != null && resolved != null) resolvedCellSizes.set(request, resolved);
  return resolved;
}

/**
 * Cell sizes a spatial route resolved for the request in flight.
 *
 * The `format=summary` hook runs after the handler and needs the **effective**
 * cell size to turn a cluster's grid extent into a world-space `region` drill
 * hint (ADR 0040 §1/§4). The handler is the only place that knows it — it may
 * have been derived from the scene's registered bounds — so it is recorded here
 * on the way past. A `WeakMap` rather than a request decorator keeps this an
 * implementation detail of this plugin and cannot leak: the entry dies with the
 * request object.
 */
const resolvedCellSizes = new WeakMap<FastifyRequest, number>();

/** The resolution rule itself; see {@link resolveSpatialCellSize}. */
export async function computeSpatialCellSize(
  store: CollectorStore,
  projectId: string,
  opts: { cellSize?: number; scene?: string; region?: WorldAabb },
): Promise<number | undefined> {
  if (opts.cellSize != null) return opts.cellSize;
  if (opts.region != null) return defaultCellSizeForBounds(opts.region) ?? undefined;
  if (opts.scene != null) {
    const rep = await store.getSceneRepresentation(projectId, opts.scene);
    if (rep?.bounds) return defaultCellSizeForBounds(rep.bounds) ?? undefined;
  }
  return undefined;
}

/** Shared time-range + binning query parameters. */
const rangeQuery = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  bins: z.coerce.number().int().positive().max(500).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  format: formatFilter,
});

/** Sessions-list params: a time range, result cap, and camera-mode filter. */
const sessionsQueryParams = rangeQuery.extend({ cameraMode: cameraModeFilter });

/** Range params that also accept a single-session filter. */
const sessionScopedRangeQuery = rangeQuery.extend({ session: sessionFilter });

/** Bin-based heatmap params (camera) with optional scene + session filters. */
const heatmapQueryParams = rangeQuery.extend({ scene: sceneFilter, session: sessionFilter });

/** FPS-histogram params: range + scene/session filters plus an FPS `bucket` width. */
const fpsHistogramQueryParams = heatmapQueryParams.extend({
  bucket: z.coerce.number().int().positive().max(240).optional(),
});

/**
 * AR placement time-to-place params (#156, ADR 0048): range + scene/session
 * filters plus a `bucketMs` bin width (capped at 60s; the builder defaults to
 * 2000 ms) for the placement-latency histogram.
 */
const arPlacementTimeToPlaceQueryParams = heatmapQueryParams.extend({
  bucketMs: z.coerce.number().int().positive().max(60_000).optional(),
});

/**
 * Perf-churn params (#144): range + scene/session filters plus the correlation
 * thresholds. `windowMs` is capped at 24h so the window stays a "shortly after"
 * signal; `fpsThreshold` at 240 (FPS) and `stallMs` at 60s bound the dip
 * definition. All optional — the builder supplies defaults (30s / 30 FPS / 100ms).
 */
const perfChurnQueryParams = heatmapQueryParams.extend({
  windowMs: z.coerce.number().int().positive().max(86_400_000).optional(),
  fpsThreshold: z.coerce.number().positive().max(240).optional(),
  stallMs: z.coerce.number().nonnegative().max(60_000).optional(),
});

/** Camera direction/position heatmap params: bins + scene/session + camera-mode. */
const cameraHeatmapQueryParams = heatmapQueryParams.extend({ cameraMode: cameraModeFilter });

/** Pointer heatmap params: scene + optional input-source + session filters. */
const pointerHeatmapQueryParams = heatmapQueryParams.extend({
  source: sourceFilter,
  cameraMode: cameraModeFilter,
});

/**
 * Per-mesh UV (texture-space) heatmap params (#149): the pointer-heatmap filters
 * plus a required `mesh` name — the object whose UV space we bin.
 */
const meshUvHeatmapQueryParams = heatmapQueryParams.extend({
  source: sourceFilter,
  mesh: z.string().min(1).max(256),
});

/** Rage-click params: pointer filters + burst window (sec) and repeat threshold. */
const rageClickQueryParams = pointerHeatmapQueryParams.extend({
  interval: z.coerce.number().int().positive().max(60).optional(),
  minRepeats: z.coerce.number().int().min(2).max(100).optional(),
});

/**
 * Mesh-trend params (#74): pointer filters + a `bucket` interval in seconds. Rows
 * are (mesh, bucket) pairs, so the cap is the registry's 2000, not the shared 1000.
 */
const meshTrendQueryParams = pointerHeatmapQueryParams.extend({
  interval: z.coerce.number().int().positive().max(31_536_000).optional(),
  limit: z.coerce.number().int().positive().max(2000).optional(),
});

/** Reachability params (#151): pointer filters + a distance-band `bucketSize` (world units). */
const reachabilityQueryParams = pointerHeatmapQueryParams.extend({
  bucketSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(10000).optional(),
});

/** World heatmap params: a positive voxel `cellSize` (world units) instead of bins. */
const worldHeatmapQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  source: sourceFilter,
  cameraMode: cameraModeFilter,
  region: regionFilter,
  format: formatFilter,
});

/** World heatmap totals params (ADR 0040 §3): same filters as the world heatmap, no `limit`. */
const worldStatsQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  scene: sceneFilter,
  source: sourceFilter,
  cameraMode: cameraModeFilter,
  region: regionFilter,
  format: formatFilter,
});

/**
 * Boundary-touch heatmap params (#157, ADR 0048): a positive voxel `cellSize`
 * plus scene/session/region filters. No `source`/`cameraMode` — an
 * `xr_boundary_proximity` approach is HMD-only, and the boundary polygon/room
 * geometry are never captured (only the coarse on-device position + duration).
 */
const boundaryHeatmapQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  region: regionFilter,
  format: formatFilter,
});

/** Boundary-touch heatmap totals params (ADR 0040 §3): boundary filters, no `limit`. */
const boundaryStatsQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  region: regionFilter,
  format: formatFilter,
});

/**
 * Gaze heatmap params (ADR 0030): a positive voxel `cellSize` plus scene/session
 * + camera-mode filters. Unlike the pointer world heatmap there is no `source`
 * (a camera-pose gaze hit has no input-source); a `session` scopes it to one visit.
 */
const gazeHeatmapQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  cameraMode: cameraModeFilter,
  region: regionFilter,
  format: formatFilter,
});

/** Gaze heatmap totals params (ADR 0040 §3): same filters as the gaze heatmap, no `limit`. */
const gazeStatsQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  cameraMode: cameraModeFilter,
  region: regionFilter,
  format: formatFilter,
});

/**
 * Floor-plan camera-position heatmap params (ADR 0026): a ground-plane bin
 * `cellSize` (world units) plus scene/session/camera-mode filters and a cap.
 */
const cameraPositionQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(10000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  cameraMode: cameraModeFilter,
  region: regionFilter,
  format: formatFilter,
});

/**
 * Aggregate desire-line params (#73, ADR 0037): a ground-bin `cellSize` plus
 * scene/camera-mode/region filters and a generous point cap (poly-lines for *every*
 * session can run long). No single-session filter — this is the crowd view.
 */
const aggregatePathQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(50000).optional(),
  scene: sceneFilter,
  cameraMode: cameraModeFilter,
  region: regionFilter,
  format: formatFilter,
});

/** Session-trajectory params: a time range, scene filter, and point cap. */
const trajectoryQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().positive().max(10000).optional(),
  scene: sceneFilter,
  format: formatFilter,
});

/** Path param for a single session's trajectory. */
const sessionPathParams = z.object({
  sessionId: z.string().min(1).max(128),
});

/** Click-ray params: voxel `cellSize` + scene/source/session filters + result cap. */
const clickRayQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  source: sourceFilter,
  session: sessionFilter,
  format: formatFilter,
});

/**
 * Flow params: camera-direction bins joined to clicked meshes (§7.5), plus the
 * optional position-aware dimension (§7.8): a standpoint voxel `cellSize`, a
 * `groupByOrigin` toggle, an `originVoxel` (`"vx,vy,vz"`) standpoint filter, and
 * the camera-mode filter that makes the panel walkable-scene aware (ADR 0026).
 */
const flowHeatmapQueryParams = heatmapQueryParams.extend({
  cameraMode: cameraModeFilter,
  cellSize: z.coerce.number().positive().max(1000).optional(),
  groupByOrigin: z.enum(["true", "false", "1", "0"]).optional(),
  originVoxel: z
    .string()
    .regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?$/)
    .optional(),
});

/** Distinct-scenes params: a time range plus a result cap. */
const scenesQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  format: formatFilter,
});

/**
 * Custom-event vocabulary params (ADR 0051 §5): range + optional scene, and a
 * cap on how many distinct event names come back. The payload-sampling depth is
 * deliberately NOT a request parameter — it is a cost knob, not a filter, and
 * the registry-declared default is what keeps the context document bounded.
 */
const customEventVocabularyQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  scene: sceneFilter,
  limit: z.coerce.number().int().positive().max(200).optional(),
  format: formatFilter,
});

/** Time-series params: range + scene + optional event-type filter + bucket interval (seconds). */
const timeseriesQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  interval: z.coerce.number().int().positive().max(31_536_000).optional(),
  scene: sceneFilter,
  type: z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .optional(),
  format: formatFilter,
});

/** Event-type-counts params: range + optional scene filter. */
const eventCountsQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  scene: sceneFilter,
  format: formatFilter,
});

/**
 * Funnel params (#78, ADR 0038): a time range, optional scene/camera-mode scope,
 * and `steps` — a JSON-encoded array of step predicates validated against
 * `funnelStepsSchema` in the handler (the structured input is too rich for a flat
 * query schema). The OSS dashboard has no authoring surface, so steps are passed
 * by the caller (CLI / hosted / ad-hoc), not stored.
 */
const funnelQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  scene: sceneFilter,
  cameraMode: cameraModeFilter,
  steps: z.string().min(1).max(8192),
  format: formatFilter,
});

/**
 * Scene-retention params (#147): a time range plus an optional result cap. No
 * scene filter — the canned preset's whole value is the *cross-scene* flow, so
 * scoping to one scene would defeat it.
 */
const sceneRetentionQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().positive().max(10000).optional(),
  format: formatFilter,
});

/**
 * Load → bounce funnel params (#152): a time range, optional scene scope, and
 * `bands` — an optional comma-separated list of ascending positive millisecond
 * boundaries (max 16) that define the load-time buckets. Omit `bands` to use the
 * collector's default `[1000, 3000, 5000]`.
 */
const loadBounceQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  scene: sceneFilter,
  bands: z
    .string()
    .max(256)
    .optional()
    .transform((val, ctx): number[] | undefined => {
      if (val == null || val.length === 0) return undefined;
      const parts = val.split(",").map((s) => Number(s.trim()));
      const invalid =
        parts.some((n) => !Number.isFinite(n) || n <= 0) ||
        parts.length > 16 ||
        parts.some((n, i) => i > 0 && n <= (parts[i - 1] ?? 0));
      if (invalid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "bands must be up to 16 strictly-ascending positive millisecond values",
        });
        return z.NEVER;
      }
      return parts;
    }),
  format: formatFilter,
});

/**
 * Variant-leaderboard params (#150): a time range, optional scene/camera-mode
 * scope, an optional `variant` predicate (JSON funnel-step; defaults to every
 * `custom` event), an optional `conversion` predicate (JSON funnel-step — the
 * "success" event), the optional `testVariants` to test against each other (JSON
 * array of names, #365), and a result cap. Predicates are validated against the
 * shared `funnelStepSchema` in the handler. Like the funnel, there is no
 * authoring surface — the caller supplies the predicates (ADR 0038).
 */
const variantLeaderboardQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  scene: sceneFilter,
  cameraMode: cameraModeFilter,
  variant: z.string().min(1).max(2048).optional(),
  conversion: z.string().min(1).max(2048).optional(),
  testVariants: z.string().min(1).max(8192).optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
  format: formatFilter,
});

/** Scene-coverage params: voxel `cellSize` + scene/session filters + result cap. */
const coverageQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(10000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  format: formatFilter,
});

/**
 * Spatial FPS heatmap params (#145): voxel `cellSize` + scene/session filters + a
 * result cap. Same shape as the coverage heatmap — the difference is the metric
 * (per-voxel FPS from `frame_perf`), not the filters.
 */
const perfHeatmapQueryParams = coverageQueryParams;

/**
 * Error-heatmap params (#154): voxel `cellSize` + scene/session/region filters,
 * plus optional `severity`/`category` (narrow to engine diagnostics) and
 * `errorKind` (narrow to JS runtime errors) payload filters.
 */
const errorHeatmapQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(10000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  region: regionFilter,
  severity: z.string().min(1).max(64).optional(),
  category: z.string().min(1).max(64).optional(),
  errorKind: z.string().min(1).max(64).optional(),
  format: formatFilter,
});

/** Camera-distance params: reference `center` (3 coords) + `bucketSize` + filters. */
const cameraDistanceQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  centerX: z.coerce.number().optional(),
  centerY: z.coerce.number().optional(),
  centerZ: z.coerce.number().optional(),
  bucketSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  format: formatFilter,
});

/** Navigation-stats params: idle/active `moveThreshold` + scene/session filters. */
const navigationQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  moveThreshold: z.coerce.number().nonnegative().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  format: formatFilter,
});

/** Backtrack-ratio params: coarse-grid `cellSize` + scene/session filters. */
const backtrackQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  cellSize: z.coerce.number().positive().max(1000).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  format: formatFilter,
});

/** XR rotation-rate params: `rapidTurn` (rad) threshold + scene/session filters. */
const xrRotationQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  rapidTurn: z.coerce.number().nonnegative().max(Math.PI).optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
  scene: sceneFilter,
  session: sessionFilter,
  format: formatFilter,
});

/** Path param for a single scene's representation. */
const sceneParams = z.object({
  sceneId: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
});

/** Body for registering a scene proxy: the proxy plus an optional display label. */
const putRepresentationBody = z.object({
  proxy: sceneProxySchema,
  label: z.string().max(200).optional(),
});

// --- Response schemas, from the metric registry ---------------------------
//
// Every canned read endpoint is a registry metric (ADR 0051 §1), and the registry
// already declares its output `row` — the same schema the agent tool catalog and
// the generated OpenAPI document are derived from. Attaching it here as the 200
// response schema makes the Zod type provider serialise through it, so the shape
// the docs promise and the shape the wire carries cannot drift apart.
//
// Two consequences worth knowing before adding a route:
//
// - `z.object()` **strips** keys it does not declare, so a column a handler
//   returns but the registry does not describe would vanish. The test
//   `__tests__/queryResponseSchemas.test.ts` calls every one of these endpoints
//   against a seeded DuckDB store and asserts the serialised body is deep-equal
//   to what the store produced, so a missing declaration fails the build rather
//   than a dashboard panel.
// - Serialisation is strict, so a `null` in a column the registry declares
//   non-nullable is a 500. The same test also runs every endpoint against an
//   **empty** project, which is where SQL's "aggregate over no rows is NULL"
//   shows up.
//
// Since ADR 0051 §2 each schema is the **union** of the three `format` envelopes
// (`resultEnvelopeSchema`), with the untouched `full` shape first — so a request
// that does not ask for an envelope is parsed by exactly the schema it was
// parsed by before, and its bytes cannot drift.

/** Registry metrics indexed by the collector path that serves them. */
const METRIC_BY_PATH = new Map(
  allMetrics()
    .filter((metric): metric is MetricDefinition & { endpoint: { path: string } } =>
      Boolean(metric.endpoint),
    )
    .map((metric) => [metric.endpoint.path, metric] as const),
);

/** The registry row schema for the metric served on `path`. */
function rowFor(path: string): z.ZodObject {
  const metric = METRIC_BY_PATH.get(path);
  if (!metric) {
    // Startup-time failure: a route claiming to serve a metric must have one.
    throw new Error(`no registry metric is registered for ${path}`);
  }
  return metric.row;
}

/**
 * 200 response schema for a metric that returns a list of rows.
 *
 * Typed as `z.ZodType<unknown[]>` rather than `z.ZodArray<z.ZodObject>`: a bare
 * `ZodObject` infers `Record<string, unknown>`, and the hand-written row
 * *interfaces* in `@uptimizr/db` (`MeshCountRow`, …) have no index signature, so
 * the provider would reject every handler that returns one. Widening keeps the
 * runtime schema — which is what serialises — exactly as declared; the
 * handler-shape check is done for real, against real rows, by
 * `__tests__/queryResponseSchemas.test.ts`.
 */
function rowsFor(path: string): z.ZodType<unknown[]> {
  const row = rowFor(path);
  return resultEnvelopeSchema(z.array(row), row) as unknown as z.ZodType<unknown[]>;
}

/**
 * 200 response schema for the three spatial `stats` routes, which return the metric's
 * single row plus the **effective** `cellSize` the collector resolved for the
 * request (ADR 0040 §1) so the caller can label its own grid. The echo is a
 * property of the route, not of the aggregation, so it is added here rather than
 * put in the registry row.
 */
function statsRowFor(path: string): z.ZodType<unknown> {
  const row = rowFor(path).extend({ cellSize: z.number() });
  return resultEnvelopeSchema(row, row) as unknown as z.ZodType<unknown>;
}

/**
 * 200 response schema for the two **resource** metrics, which return a single
 * record rather than a list of aggregate rows. Widened for the same reason as
 * {@link rowsFor}: `SessionMeta` / `SceneRepresentation` are declared interfaces
 * with no index signature.
 */
function singleRowFor(path: string): z.ZodType<unknown> {
  return rowFor(path) as unknown as z.ZodType<unknown>;
}

/**
 * Filters carried in the path rather than the querystring, keyed by the filter
 * ids the registry declares for them (`endpoint.pathParams`, in `:` order) — so
 * a session trajectory's `:sessionId` is echoed back as `session`, the name the
 * rest of the query surface uses.
 */
function pathFilters(metric: MetricDefinition, request: FastifyRequest): Record<string, unknown> {
  const params = (request.params ?? {}) as Record<string, unknown>;
  const segments = (metric.endpoint?.path ?? "")
    .split("/")
    .filter((segment) => segment.startsWith(":"))
    .map((segment) => segment.slice(1));
  const ids = metric.endpoint?.pathParams ?? [];
  const filters: Record<string, unknown> = {};
  segments.forEach((segment, index) => {
    const id = ids[index];
    const value = params[segment];
    if (id != null && value != null) filters[id] = value;
  });
  return filters;
}

/**
 * Everything the summariser needs to know about the request that produced the
 * rows: the window and filters to echo, the row cap that was in force (so
 * `truncated` is honest), and the effective spatial `cellSize` — the resolved
 * one where a handler derived it from the scene bounds, else whatever the caller
 * pinned.
 */
function summaryContextFor(metric: MetricDefinition, request: FastifyRequest): SummaryContext {
  const query = (request.query ?? {}) as Record<string, unknown>;
  const cellSize = resolvedCellSizes.get(request) ?? query.cellSize;
  return {
    range: {
      since: typeof query.since === "number" ? query.since : null,
      until: typeof query.until === "number" ? query.until : null,
    },
    filters: { ...query, ...pathFilters(metric, request) },
    limit: typeof query.limit === "number" ? query.limit : undefined,
    cellSize: typeof cellSize === "number" ? cellSize : undefined,
  };
}

/**
 * The scene geometry that labels a spatial summary's hotspots (ADR 0051 §2,
 * design sketch §B.2) — the one place the collector reaches for a store on
 * behalf of the `format=summary` hook.
 *
 * A cluster reported as "centred at (3.5, 1.5, 3.5)" is unreadable; the same
 * cluster reported as "on `checkout_button`, in region `counter`" is actionable.
 * Both names already exist in the scene registry — the proxy's per-mesh AABBs
 * (ADR 0010/0014) and the scene's declared regions — so labelling is a join, not
 * a computation, and the join itself is `@uptimizr/db`'s pure `labelClusters`.
 * This helper only decides *whether* to do it and fetches the two inputs once
 * per request.
 *
 * Which scene? The `scene` filter when the request names one; otherwise the
 * project's single registered scene, if it has exactly one — an implied scene is
 * unambiguous there, while a project with several must say which it means rather
 * than have its hotspots named against the wrong geometry.
 *
 * Returns `undefined` — labelling off, envelope exactly as it was — for a metric
 * whose grid is not world-space, for a request with no resolvable scene, and for
 * any store error: a summary that cannot be labelled must still be served.
 */
async function spatialSceneFor(
  store: CollectorStore,
  projectId: string,
  metric: MetricDefinition,
  request: FastifyRequest,
): Promise<SpatialScene | undefined> {
  if (!isWorldSpatialMetric(metric)) return undefined;
  const query = (request.query ?? {}) as { scene?: unknown };
  let sceneId = typeof query.scene === "string" && query.scene.length > 0 ? query.scene : undefined;
  try {
    if (sceneId == null) {
      const scenes = await store.listSceneRepresentations(projectId);
      if (scenes.length !== 1) return undefined;
      sceneId = scenes[0]?.sceneId;
      if (sceneId == null) return undefined;
    }
    const [regions, representation] = await Promise.all([
      store.getSceneRegions(projectId, sceneId),
      store.getSceneRepresentation(projectId, sceneId),
    ]);
    return {
      id: sceneId,
      regions: regions.map((region) => ({ id: region.regionId, bounds: region.bounds })),
      meshes: (representation?.proxy?.meshes ?? []).map((mesh) => ({
        name: mesh.name,
        aabb: mesh.aabb,
      })),
    };
  } catch (err) {
    // Labelling is an enrichment, never a precondition: a registry read that
    // fails must not turn a good aggregation into a 500.
    request.log.warn({ err, sceneId }, "spatial labelling skipped: scene registry read failed");
    return undefined;
  }
}

/** `{ error }` body the read routes send for a miss. Declared so `reply.code(404)` stays typed. */
const notFoundResponse = z.object({ error: z.string() });

/**
 * `{ error, details? }` body sent when a JSON-encoded query parameter (a funnel
 * or variant predicate) fails its schema. Declared alongside the 200 so
 * `reply.code(400)` stays typed once a route has a response schema.
 */
const badRequestResponse = z.object({ error: z.string(), details: z.unknown().optional() });

/**
 * Body for declaring a scene's regions (ADR 0051 §2): the scene's whole set.
 * The write replaces what is stored, so an empty array clears the scene — the
 * caller declares what the regions *are* rather than patching them one by one.
 * `sceneRegionsSchema` bounds the count, the label/description lengths, the box
 * shape, and rejects duplicate ids at the edge.
 */
const putRegionsBody = z.object({
  regions: sceneRegionsSchema,
});

/**
 * Authenticate a read request with a project API key (`x-api-key`). Returns the
 * resolved project id, or sends a 401/403 and returns `null`. Reads are always
 * scoped to the authenticated project — any client-supplied project id is
 * ignored — and require a `query`-capable key.
 */
async function authProject(
  request: FastifyRequest,
  reply: FastifyReply,
  store: CollectorStore,
): Promise<string | null> {
  const resolved = await requireCapability(request, reply, store, "query");
  return resolved?.projectId ?? null;
}

/**
 * Audit-log query params: an optional epoch-ms range and a bounded row cap.
 */
const auditQueryParams = z.object({
  since: z.coerce.number().int().optional(),
  until: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().positive().max(1000).optional(),
});

/**
 * Query API. All aggregations are computed at query time (v1). Every route is
 * scoped to the authenticated project.
 */
export const queryRoutes: FastifyPluginAsync<Options> = async (app, { store, config }) => {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // --- format=table | summary (ADR 0051 §2, design sketch §B.1) ------------
  //
  // The whole envelope feature lives in this one hook. It runs after a handler
  // has produced its rows and before the response schema serialises them, which
  // is the only place that can see *every* registry endpoint's result without
  // any of the 67 handlers knowing the feature exists — exactly the "keep the
  // Fastify layer thin" rule (ADR 0005). The shaping itself is
  // `@uptimizr/db`'s: `tableResult` / `summarizeRows` are pure, registry-driven
  // functions with no store or request in sight.
  //
  // Four conditions have to hold before anything is touched, and the first of
  // them is the promise that this feature is invisible by default: no `format`,
  // or `format=full`, returns the payload untouched, so the dashboard — which
  // never sends the parameter — cannot be affected. The non-metric routes below
  // (`/whoami`, `/audit`) describe the *calling key* rather than project
  // telemetry; they are not in `METRIC_BY_PATH`, so the hook passes their
  // payloads straight through (asserted in `resultFormat.test.ts`).
  app.addHook("preSerialization", async (request, reply, payload: unknown) => {
    if (reply.statusCode !== 200) return payload;
    const format = (request.query as { format?: ResultFormat } | undefined)?.format;
    if (format == null || format === "full") return payload;
    const metric = METRIC_BY_PATH.get(request.routeOptions.url ?? "");
    // Not a registry metric (the raw event stream, which has carried its own
    // `format=json|ndjson` since long before this; `/whoami`; `/audit`), or one
    // of the two **resource** reads. A resource is a single stored record rather
    // than an aggregation: it declares no filters, no querystring schema — so a
    // stray `?format=` would arrive unvalidated — and has nothing to summarise.
    if (metric == null || metric.builder == null) return payload;

    // A single-row endpoint (the spatial `stats` routes) still summarises as a
    // one-row result; `null` never happens on a 200 but costs nothing to guard.
    const rows = (Array.isArray(payload) ? payload : payload == null ? [] : [payload]) as Record<
      string,
      unknown
    >[];
    const context = summaryContextFor(metric, request);
    // Spatial labelling (ADR 0051 §2, sketch §B.2) is a `summary`-only
    // enrichment: `table` returns the same rows as `full`, so it never needs
    // the scene and must not pay for the two registry reads.
    const projectId = request.resolvedKey?.projectId;
    const scene =
      format === "summary" && projectId != null
        ? await spatialSceneFor(store, projectId, metric, request)
        : undefined;
    const shaped =
      format === "table"
        ? tableResult(metric, rows, context)
        : summarizeRows(metric, rows, scene != null ? { ...context, scene } : context);
    // `null` only comes back for an unknown metric, which `METRIC_BY_PATH`
    // already excluded — fall back to the raw rows rather than fail the request.
    return shaped ?? payload;
  });

  // --- Key identity + audit (#309, ADR 0051 §7) ----------------------------

  // What is this key allowed to do? Agent clients (and the MCP server) call it
  // first so they can register only the tools their capabilities permit. It
  // reports the key's *id*, never the key itself.
  r.get("/api/v1/whoami", async (req, reply) => {
    const resolved = await requireCapability(req, reply, store, "query");
    if (!resolved) return reply;
    return {
      projectId: resolved.projectId,
      keyId: resolved.keyId,
      capabilities: resolved.capabilities,
      label: resolved.label,
      rateLimit: resolved.rateLimit ?? {
        max: config.rateLimitMax,
        windowMs: config.rateLimitWindowMs,
      },
      /** Whether {@link rateLimit} is the key's own budget or the collector default. */
      rateLimitSource: resolved.rateLimit ? "key" : "default",
    };
  });

  // The project's agent-audit trail, newest first. Reading it needs the ordinary
  // `query` capability — it is the project owner's window onto what every agent
  // key has asked for. Rows carry no key material and bounded, redacted params.
  r.get("/api/v1/audit", { schema: { querystring: auditQueryParams } }, async (req, reply) => {
    const projectId = await authProject(req, reply, store);
    if (!projectId) return reply;
    const rows = await store.listAudit(projectId, req.query);
    return rows.map((row) => ({ ...row, at: row.at.toISOString() }));
  });

  r.get(
    "/api/v1/sessions",
    {
      schema: { querystring: sessionsQueryParams, response: { 200: rowsFor("/api/v1/sessions") } },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, ...rest } = req.query;
      return store.listSessions(projectId, { ...rest, cameraType: cameraTypeForMode(cameraMode) });
    },
  );

  r.get(
    "/api/v1/heatmaps/pointer",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/pointer") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, ...rest } = req.query;
      return store.pointerHeatmap(projectId, {
        ...rest,
        cameraType: cameraTypeForMode(cameraMode),
      });
    },
  );

  r.get(
    "/api/v1/heatmaps/mesh-uv",
    { schema: { querystring: meshUvHeatmapQueryParams } },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.meshUvHeatmap(projectId, req.query);
    },
  );

  r.get(
    "/api/v1/heatmaps/world",
    {
      schema: {
        querystring: worldHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/world"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, region: regionParam, cellSize, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      const resolved = await resolveSpatialCellSize(
        store,
        projectId,
        {
          cellSize,
          scene: rest.scene,
          region,
        },
        req,
      );
      return store.worldHeatmap(projectId, {
        ...rest,
        region,
        cellSize: resolved,
        cameraType: cameraTypeForMode(cameraMode),
      });
    },
  );

  // World heatmap totals (ADR 0040 §3) — true occupied-cell + hit counts behind
  // the truncated top-N voxels, so the viewer can report coverage/cold-spots and
  // "showing top N of M cells". Echoes the effective (possibly bounds-derived)
  // cellSize so the caller can label its own grid.
  r.get(
    "/api/v1/heatmaps/world/stats",
    {
      schema: {
        querystring: worldStatsQueryParams,
        response: { 200: statsRowFor("/api/v1/heatmaps/world/stats"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, region: regionParam, cellSize, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      const resolved = await resolveSpatialCellSize(
        store,
        projectId,
        {
          cellSize,
          scene: rest.scene,
          region,
        },
        req,
      );
      const stats = await store.worldHeatmapStats(projectId, {
        ...rest,
        region,
        cellSize: resolved,
        cameraType: cameraTypeForMode(cameraMode),
      });
      return { cellSize: resolved ?? 0.5, cells: stats.cells, hits: stats.hits };
    },
  );

  // World-space gaze heatmap (ADR 0030) — the "what did people actually look at"
  // sibling of the world (click) heatmap: voxel-binned `camera_sample` gaze hits.
  r.get(
    "/api/v1/heatmaps/gaze",
    {
      schema: {
        querystring: gazeHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/gaze"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, region: regionParam, cellSize, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      const resolved = await resolveSpatialCellSize(
        store,
        projectId,
        {
          cellSize,
          scene: rest.scene,
          region,
        },
        req,
      );
      return store.gazeHeatmap(projectId, {
        ...rest,
        region,
        cellSize: resolved,
        cameraType: cameraTypeForMode(cameraMode),
      });
    },
  );

  // Gaze heatmap totals (ADR 0040 §3) — gaze sibling of the world stats route.
  r.get(
    "/api/v1/heatmaps/gaze/stats",
    {
      schema: {
        querystring: gazeStatsQueryParams,
        response: { 200: statsRowFor("/api/v1/heatmaps/gaze/stats"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, region: regionParam, cellSize, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      const resolved = await resolveSpatialCellSize(
        store,
        projectId,
        {
          cellSize,
          scene: rest.scene,
          region,
        },
        req,
      );
      const stats = await store.gazeHeatmapStats(projectId, {
        ...rest,
        region,
        cellSize: resolved,
        cameraType: cameraTypeForMode(cameraMode),
      });
      return { cellSize: resolved ?? 0.5, cells: stats.cells, hits: stats.hits };
    },
  );

  r.get(
    "/api/v1/heatmaps/camera",
    {
      schema: {
        querystring: cameraHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/camera") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, ...rest } = req.query;
      return store.cameraHeatmap(projectId, { ...rest, cameraType: cameraTypeForMode(cameraMode) });
    },
  );

  // 360° view-coverage histogram (#146) — how much of the object each session
  // saw, bucketed across sessions (0–25 / 25–50 / 50–75 / 75–100%). Derived from
  // the same `camera_sample` direction grid as the view-direction dome; no schema
  // change. Shares the camera-heatmap params (bins + scene/session + cameraMode).
  r.get(
    "/api/v1/coverage/view-histogram",
    {
      schema: {
        querystring: cameraHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/coverage/view-histogram") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, ...rest } = req.query;
      return store.viewCoverageHistogram(projectId, {
        ...rest,
        cameraType: cameraTypeForMode(cameraMode),
      });
    },
  );

  // Floor-plan camera-position heatmap (ADR 0026) — the first-person analog of
  // the 2D pointer heatmap: where visitors stand/dwell on the X/Z ground plane.
  r.get(
    "/api/v1/heatmaps/position",
    {
      schema: {
        querystring: cameraPositionQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/position"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, region: regionParam, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      return store.cameraPositionHeatmap(projectId, {
        ...rest,
        region,
        cameraType: cameraTypeForMode(cameraMode),
      });
    },
  );

  // One session's ordered walked path (ADR 0026) — camera positions, oldest first.
  r.get(
    "/api/v1/sessions/:sessionId/trajectory",
    {
      schema: {
        params: sessionPathParams,
        querystring: trajectoryQueryParams,
        response: { 200: rowsFor("/api/v1/sessions/:sessionId/trajectory") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.sessionTrajectory(projectId, req.params.sessionId, req.query);
    },
  );

  // Aggregate desire lines (#73, ADR 0037) — every session's camera path binned
  // onto the ground grid and returned as ordered, session-keyed points; the
  // dashboard overlays many low-opacity poly-lines into a crowd-level route map.
  r.get(
    "/api/v1/paths",
    {
      schema: {
        querystring: aggregatePathQueryParams,
        response: { 200: rowsFor("/api/v1/paths"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, region: regionParam, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      return store.aggregateTrajectories(projectId, {
        ...rest,
        region,
        cameraType: cameraTypeForMode(cameraMode),
      });
    },
  );

  // View-gated click rays (design §7.2/§7.3) — camera-origin → hit rays per voxel/mesh.
  r.get(
    "/api/v1/heatmaps/click-rays",
    {
      schema: {
        querystring: clickRayQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/click-rays") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.clickGazeRays(projectId, req.query);
    },
  );

  // Aggregate gaze→mesh flow links (design §7.5): direction bins → clicked meshes.
  // Position-aware mode (§7.8): a standpoint voxel dimension for walkable scenes.
  r.get(
    "/api/v1/heatmaps/flow",
    {
      schema: {
        querystring: flowHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/flow") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { cameraMode, groupByOrigin, originVoxel, ...rest } = req.query;
      return store.flowHeatmap(projectId, {
        ...rest,
        cameraType: cameraTypeForMode(cameraMode),
        groupByOrigin: groupByOrigin === "true" || groupByOrigin === "1",
        originVoxel: originVoxel
          ? (originVoxel.split(",").map(Number) as [number, number, number])
          : undefined,
      });
    },
  );

  r.get(
    "/api/v1/meshes/top",
    {
      schema: {
        querystring: sessionScopedRangeQuery,
        response: { 200: rowsFor("/api/v1/meshes/top") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.topMeshes(projectId, req.query);
    },
  );

  // Per-mesh source split (#74) — the most-interacted-mesh tally broken out by
  // the input `source` that drove each interaction; the leaderboard reads both
  // rank (sum across sources) and the per-row breakdown from this one query.
  r.get(
    "/api/v1/meshes/sources",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/meshes/sources") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.topMeshesBySource(projectId, req.query);
    },
  );

  // Per-mesh interaction trend (#74) — the most-interacted-mesh tally bucketed
  // into fixed `interval`-second windows so the leaderboard can draw a per-mesh
  // sparkline and a rising/falling delta over the active range.
  r.get(
    "/api/v1/meshes/trend",
    {
      schema: {
        querystring: meshTrendQueryParams,
        response: { 200: rowsFor("/api/v1/meshes/trend") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.topMeshesTrend(projectId, req.query);
    },
  );

  // Object dwell ranking (#37) — per-mesh attention from `mesh_visibility`
  // summaries (total visible/centered time, peak screen fraction).
  r.get(
    "/api/v1/meshes/dwell",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/meshes/dwell") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.meshDwell(projectId, req.query);
    },
  );

  // Blind-spot / never-noticed meshes (#143) — per-mesh `mesh_visibility` time
  // cross-referenced against `mesh_interaction` + `hover_dwell` engagement.
  // Surfaces objects that render but are never noticed (the inverse of the
  // most-interacted / part-popularity leaderboards).
  r.get(
    "/api/v1/meshes/blind-spots",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/meshes/blind-spots") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.meshBlindSpots(projectId, req.query);
    },
  );

  // Interaction-kind breakdown (#72, ADR 0023) — per-mesh counts of each
  // interaction kind (hover / pick / click / drag / …) from `mesh_interaction`
  // events; how an audience acts on objects, not just which ones draw attention.
  r.get(
    "/api/v1/meshes/kinds",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/meshes/kinds") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.meshInteractionKinds(projectId, req.query);
    },
  );

  // Reachability report (#151) — per-mesh histogram of the standpoint→interaction
  // distance (ASOF-joins `mesh_interaction` world points to the nearest preceding
  // `camera_sample`). Far bands flag meshes/UI reached from an uncomfortable range.
  r.get(
    "/api/v1/meshes/reachability",
    {
      schema: {
        querystring: reachabilityQueryParams,
        response: { 200: rowsFor("/api/v1/meshes/reachability") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.reachability(projectId, req.query);
    },
  );

  // Dead-click rate (#46) — total clicks vs. clicks that hit empty space; a 3D
  // discoverability signal. The consumer derives the rate from the two counts.
  r.get(
    "/api/v1/clicks/dead",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/clicks/dead") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.deadClicks(projectId, req.query);
    },
  );

  // Rage clicks (#47) — rapid repeated clicks on the same mesh within a short
  // window; a frustration signal derived from the click stream.
  r.get(
    "/api/v1/clicks/rage",
    {
      schema: {
        querystring: rageClickQueryParams,
        response: { 200: rowsFor("/api/v1/clicks/rage") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.rageClicks(projectId, req.query);
    },
  );

  // Hover hesitation (#48) — per-mesh dwell spent hovering an object without
  // clicking it; flags things that look interactive but aren't.
  r.get(
    "/api/v1/hover/dwell",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/hover/dwell") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.hoverDwell(projectId, req.query);
    },
  );

  // Compile stalls (#42) — per-phase shader/pipeline compilation hitches; the
  // felt first-interaction jank that `frame_perf` averages away.
  r.get(
    "/api/v1/perf/compile-stalls",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/perf/compile-stalls") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.compileStalls(projectId, req.query);
    },
  );

  // AR placement funnel (#156, ADR 0048) — retail "view in your room" friction:
  // time-to-place distribution, re-placement (attempts) distribution, and coarse
  // surface breakdown from `ar_placement` settles.
  r.get(
    "/api/v1/ar/placement/time-to-place",
    { schema: { querystring: arPlacementTimeToPlaceQueryParams } },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.arPlacementTimeToPlace(projectId, req.query);
    },
  );

  r.get(
    "/api/v1/ar/placement/attempts",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/ar/placement/attempts") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.arPlacementAttempts(projectId, req.query);
    },
  );

  r.get(
    "/api/v1/ar/placement/surfaces",
    { schema: { querystring: heatmapQueryParams } },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.arPlacementSurfaces(projectId, req.query);
    },
  );

  r.get(
    "/api/v1/perf",
    {
      schema: { querystring: sessionScopedRangeQuery, response: { 200: rowsFor("/api/v1/perf") } },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.perfSummary(projectId, req.query);
    },
  );

  // Render-scale truth (#71, ADR 0021) — the FPS headline paired with the
  // resolution the engine actually rendered at, so "good FPS" can be read against
  // the render scale an adaptive renderer bought it with.
  r.get(
    "/api/v1/perf/render-scale",
    {
      schema: {
        querystring: sessionScopedRangeQuery,
        response: { 200: rowsFor("/api/v1/perf/render-scale") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.renderScaleTruth(projectId, req.query);
    },
  );

  // Resource footprint (#44) — GPU / memory cost summary (avg + peak texture/
  // geometry bytes, triangles/vertices, JS heap) the scene asked of the device.
  r.get(
    "/api/v1/perf/resources",
    {
      schema: {
        querystring: sessionScopedRangeQuery,
        response: { 200: rowsFor("/api/v1/perf/resources") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.resourceSummary(projectId, req.query);
    },
  );

  // FPS distribution (#81, ADR 0028 §1) — per-session p05/p50/p95 FPS summarized
  // across sessions (median-of-medians); the distribution-honest headline that
  // replaces the volume-chart mean.
  r.get(
    "/api/v1/perf/distribution",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/perf/distribution") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.perfDistribution(projectId, req.query);
    },
  );

  // FPS histogram (#81, ADR 0028 §1) — per-session median FPS bucketed into
  // `bucket`-wide bins; one session = one data point.
  r.get(
    "/api/v1/perf/fps-histogram",
    {
      schema: {
        querystring: fpsHistogramQueryParams,
        response: { 200: rowsFor("/api/v1/perf/fps-histogram") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.fpsHistogram(projectId, req.query);
    },
  );

  // Frame-time percentiles (#81, ADR 0028 §1) — per-session median frame time and
  // worst-window p95 (ms), summarized across sessions.
  r.get(
    "/api/v1/perf/frame-time",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/perf/frame-time") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.frameTimePercentiles(projectId, req.query);
    },
  );

  // Jank rate (#81, ADR 0028 §1) — per-session long-frames-per-window rate,
  // reported as the median and worst-decile session.
  r.get(
    "/api/v1/perf/jank",
    {
      schema: { querystring: heatmapQueryParams, response: { 200: rowsFor("/api/v1/perf/jank") } },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.jankRate(projectId, req.query);
    },
  );

  // Perf-correlated churn (#144) — of the sessions that ended in range, how many
  // ended within `windowMs` of an FPS dip or a compile_stall, with the cause
  // attributed. Does a stutter actually cost sessions?
  r.get(
    "/api/v1/perf/churn",
    {
      schema: {
        querystring: perfChurnQueryParams,
        response: { 200: rowsFor("/api/v1/perf/churn") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.perfChurn(projectId, req.query);
    },
  );

  // FPS by device class (#82, ADR 0028 §2; #11, ADR 0041) — per-session median FPS
  // attributed to the `session_start.device` block (backend / mobile / GPU
  // renderer) plus the coarse browser/OS derived from the User-Agent at ingestion.
  r.get(
    "/api/v1/perf/by-device",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/perf/by-device") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.perfByDevice(projectId, req.query);
    },
  );

  // FPS by scene (#82, ADR 0028 §1) — per-session median FPS grouped by scene.
  r.get(
    "/api/v1/perf/by-scene",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/perf/by-scene") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.perfByScene(projectId, req.query);
    },
  );

  // Resource-footprint percentiles (#83, ADR 0028 §1) — per-session p50/p95 of JS
  // heap, texture bytes, and triangle count, summarized across sessions.
  r.get(
    "/api/v1/perf/resource-percentiles",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/perf/resource-percentiles") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.resourcePercentiles(projectId, req.query);
    },
  );

  // Stability incidents (#83) — context-loss and compile-stall counts over the
  // range; the hard failures `frame_perf` cannot show.
  r.get(
    "/api/v1/perf/stability",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/perf/stability") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.stabilityCounts(projectId, req.query);
    },
  );

  // Opt-in engine diagnostics (#16, ADR 0021 part 2) — `graphics_diagnostic`
  // incident counts crossed by (severity, category, backend) over the range,
  // folding discrete markers and per-session rollups into the same counters.
  // Capture is off by default, so an empty result is the common (clean) case.
  r.get(
    "/api/v1/graphics-diagnostics",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/graphics-diagnostics") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.graphicsDiagnosticCounts(projectId, req.query);
    },
  );

  // Spatial error heatmap (#154) — voxel-binned world `position` of positioned
  // runtime_error + graphics_diagnostic events; reveals *where* in the scene
  // things break (clustering around geometry, shader-heavy areas, a level
  // region). severity/category narrow to engine diagnostics, errorKind to JS
  // errors. Only events carrying a best-effort position participate.
  r.get(
    "/api/v1/heatmaps/errors",
    {
      schema: {
        querystring: errorHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/errors"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { region: regionParam, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      return store.errorHeatmap(projectId, { ...rest, region });
    },
  );

  // Guardian/boundary-touch heatmap (#157, ADR 0048) — voxel-binned world
  // `position` of `xr_boundary_proximity` events: *where* in the play space the
  // headset approached its guardian boundary. The boundary polygon and room
  // geometry are never captured or transmitted; only the coarse on-device
  // position + duration each approach carries participate (ADR 0003 / ADR 0048).
  // Reuses the world-heatmap voxel path; cellSize resolves from scene/region
  // bounds when unset so the stats endpoint can echo it.
  r.get(
    "/api/v1/heatmaps/boundary",
    {
      schema: {
        querystring: boundaryHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/boundary"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { region: regionParam, cellSize, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      const resolved = await resolveSpatialCellSize(
        store,
        projectId,
        {
          cellSize,
          scene: rest.scene,
          region,
        },
        req,
      );
      return store.boundaryHeatmap(projectId, { ...rest, region, cellSize: resolved });
    },
  );

  // Boundary-touch heatmap totals (ADR 0040 §3) — true occupied-cell + contact
  // counts behind the truncated top-N voxels, echoing the effective cellSize.
  r.get(
    "/api/v1/heatmaps/boundary/stats",
    {
      schema: {
        querystring: boundaryStatsQueryParams,
        response: { 200: statsRowFor("/api/v1/heatmaps/boundary/stats"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { region: regionParam, cellSize, ...rest } = req.query;
      const region = await resolveRegionFilter(store, projectId, rest.scene, regionParam);
      if (isRegionError(region)) return reply.code(400).send(region);
      const resolved = await resolveSpatialCellSize(
        store,
        projectId,
        {
          cellSize,
          scene: rest.scene,
          region,
        },
        req,
      );
      const stats = await store.boundaryHeatmapStats(projectId, {
        ...rest,
        region,
        cellSize: resolved,
      });
      return { cellSize: resolved ?? 1, cells: stats.cells, hits: stats.hits };
    },
  );

  // Always-on rendering-technology mix (#120, ADR 0021 part 1) — session count
  // crossed by (api, backend, api_version, shading_language) from
  // `session_start.graphics`. Always-on (unlike diagnostics), so a populated
  // result is the common case.
  r.get(
    "/api/v1/rendering-technology",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/rendering-technology") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.renderingTechnology(projectId, req.query);
    },
  );

  // Capability changes (#49) — per-transition fallback/recovery counts (e.g. how
  // many sessions fell back WebGPU→WebGL2); explains perf / visual-fidelity
  // variance across the user base. App-reported via reportCapabilityChange.
  r.get(
    "/api/v1/capabilities",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/capabilities") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.capabilityChanges(projectId, req.query);
    },
  );

  // Camera gestures (ADR 0025) — per-kind navigation breakdown (orbit / pan /
  // dolly / zoom / roll / fly) separating deliberate viewpoint movement from
  // object selection; reveals how an audience explores the scene.
  r.get(
    "/api/v1/camera-gestures",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/camera-gestures") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.cameraGestures(projectId, req.query);
    },
  );

  // Scene coverage / dead zones (derived, scene-metrics §B) — occupied
  // camera-position voxels; coverage % is layered in against the scene AABB.
  r.get(
    "/api/v1/coverage",
    {
      schema: { querystring: coverageQueryParams, response: { 200: rowsFor("/api/v1/coverage") } },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.sceneCoverage(projectId, req.query);
    },
  );

  // Spatial FPS heatmap (#145) — where FPS is bad in world space: frame_perf
  // samples voxel-binned by their captured camera position (avg/min FPS per cell).
  r.get(
    "/api/v1/heatmaps/perf",
    {
      schema: {
        querystring: perfHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/heatmaps/perf") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.perfHeatmap(projectId, req.query);
    },
  );

  // Camera distance / zoom distribution (derived, scene-metrics §B) — histogram of
  // camera-to-center distance. The center defaults to the origin when omitted.
  r.get(
    "/api/v1/camera/distance",
    {
      schema: {
        querystring: cameraDistanceQueryParams,
        response: { 200: rowsFor("/api/v1/camera/distance") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { centerX, centerY, centerZ, ...rest } = req.query;
      const center =
        centerX != null || centerY != null || centerZ != null
          ? ([centerX ?? 0, centerY ?? 0, centerZ ?? 0] as const)
          : undefined;
      return store.cameraDistance(projectId, { ...rest, center });
    },
  );

  // Navigation effort / friction (derived, scene-metrics §B) — per-session travel
  // distance with active-vs-idle segmentation.
  r.get(
    "/api/v1/navigation",
    {
      schema: {
        querystring: navigationQueryParams,
        response: { 200: rowsFor("/api/v1/navigation") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.navigationStats(projectId, req.query);
    },
  );

  // Path-retrace / backtracking ratio (#153) — per-scene leaderboard of how often
  // visitors re-walk a coarse grid cell (the confusion / unclear-signage signal),
  // derived from the same camera-position stream as desire lines.
  r.get(
    "/api/v1/backtrack",
    {
      schema: {
        querystring: backtrackQueryParams,
        response: { 200: rowsFor("/api/v1/backtrack") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.backtrackRatio(projectId, req.query);
    },
  );

  // XR motion-sickness proxy (#50, scene-metrics §F) — per-session head/view
  // rotation rate over the camera pose stream; rapid rotation flags discomfort.
  r.get(
    "/api/v1/xr/rotation",
    {
      schema: {
        querystring: xrRotationQueryParams,
        response: { 200: rowsFor("/api/v1/xr/rotation") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.xrRotationRate(projectId, req.query);
    },
  );

  // XR input-source usage (#50, scene-metrics §F) — hand vs. controller (vs.
  // gaze) split read from `source` on the interaction events.
  r.get(
    "/api/v1/xr/sources",
    {
      schema: { querystring: heatmapQueryParams, response: { 200: rowsFor("/api/v1/xr/sources") } },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.xrSourceUsage(projectId, req.query);
    },
  );

  // XR session abandonment (#50, scene-metrics §F) — per XR session, its time
  // bounds and event/interaction counts; a short span signals headset drop-off.
  r.get(
    "/api/v1/xr/abandonment",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/xr/abandonment") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.xrAbandonment(projectId, req.query);
    },
  );

  // XR locomotion & comfort (#148) — per XR session, its locomotion-style mix
  // (fly / navigate / teleport + duration) and wall-clock span, so heavy
  // locomotion can be correlated with early exits (a discomfort proxy).
  r.get(
    "/api/v1/xr/locomotion",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/xr/locomotion") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.xrLocomotion(projectId, req.query);
    },
  );

  // Guardian/boundary contacts (#157, ADR 0048) — per XR session, how many times
  // the headset approached its play-space boundary and the total time spent in
  // the near-boundary zone. A room-scale comfort signal beside VR locomotion;
  // frequent contact means the physical space didn't fit the experience. Built
  // from `xr_boundary_proximity` (one event per approach) — no room geometry.
  r.get(
    "/api/v1/xr/boundary-contacts",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/xr/boundary-contacts") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.boundaryContacts(projectId, req.query);
    },
  );

  // XR tracking quality (#155, ADR 0048) — per XR session that reported a
  // tracking transition, how much of the session ran with degraded / lost
  // spatial tracking, split by hand vs. controller (a tracking-quality timeline).
  r.get(
    "/api/v1/xr/tracking",
    {
      schema: {
        querystring: heatmapQueryParams,
        response: { 200: rowsFor("/api/v1/xr/tracking") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.trackingQuality(projectId, req.query);
    },
  );

  // Input-source breakdown (ADR 0011) — per (event_type, source), how many
  // interactions came from each input source (mouse / touch / xr-controller /
  // hand / …) and across how many sessions. Turns `source` into an insight.
  r.get(
    "/api/v1/interactions/sources",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/interactions/sources") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.interactionsBySource(projectId, req.query);
    },
  );

  // Most-used shortcuts / actions (#75, ADR 0023) — rank `input_action` events by
  // their app-level `action` label, split by `source` (keyboard / gamepad / …).
  // Pairs with the input-source breakdown for the input-modality panel.
  r.get(
    "/api/v1/input-actions/top",
    {
      schema: {
        querystring: pointerHeatmapQueryParams,
        response: { 200: rowsFor("/api/v1/input-actions/top") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.topInputActions(projectId, req.query);
    },
  );

  // Discovered custom-event vocabulary (ADR 0051 §5, design sketch §E.1) — the
  // developer-defined `custom` event names this project actually emits, with the
  // `props` keys observed on each. The one read that tells an agent what an
  // application calls its own events, so it can filter or funnel on a real name
  // instead of guessing one. Prop *values* are never reported (ADR 0003).
  r.get(
    "/api/v1/vocabulary/custom-events",
    {
      schema: {
        querystring: customEventVocabularyQueryParams,
        response: { 200: rowsFor("/api/v1/vocabulary/custom-events") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.customEventVocabulary(projectId, req.query);
    },
  );

  // Distinct scenes for the project (ADR 0010) — powers the scene selector.
  r.get("/api/v1/scenes", { schema: { querystring: scenesQueryParams } }, async (req, reply) => {
    const projectId = await authProject(req, reply, store);
    if (!projectId) return reply;
    return store.scenes(projectId, req.query);
  });

  // Event-volume time-series (the 4th dimension) — bucketed event counts + FPS.
  r.get(
    "/api/v1/timeseries",
    {
      schema: {
        querystring: timeseriesQueryParams,
        response: { 200: rowsFor("/api/v1/timeseries") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.timeseries(projectId, req.query);
    },
  );

  // Per-event-type counts over the range — powers the scene health panel.
  r.get(
    "/api/v1/event-counts",
    {
      schema: {
        querystring: eventCountsQueryParams,
        response: { 200: rowsFor("/api/v1/event-counts") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.eventTypeCounts(projectId, req.query);
    },
  );

  // Single-project configurator funnel (#78, ADR 0038) — ordered, per-session
  // step-reach with the drop-off between steps. `steps` is a JSON-encoded array
  // of step predicates, validated against the shared `funnelStepsSchema`; the
  // OSS dashboard is a passive viewer, so steps are supplied by the caller
  // (CLI / hosted), never authored or persisted here.
  r.get(
    "/api/v1/funnel",
    {
      schema: {
        querystring: funnelQueryParams,
        response: { 200: rowsFor("/api/v1/funnel"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.query.steps);
      } catch {
        return reply.code(400).send({ error: "steps must be a JSON array" });
      }
      const result = funnelStepsSchema.safeParse(parsed);
      if (!result.success) {
        return reply
          .code(400)
          .send({ error: "invalid funnel steps", details: result.error.issues });
      }
      const { since, until, scene, cameraMode } = req.query;
      return store.funnel(projectId, {
        since,
        until,
        scene,
        cameraType: cameraTypeForMode(cameraMode),
        steps: result.data,
      });
    },
  );

  // Canned scene/level retention funnel (#147) — session counts flowing scene →
  // scene in observed order, built directly from `scene_change` markers with no
  // caller-authored steps (the zero-config complement to `/api/v1/funnel`).
  r.get(
    "/api/v1/scene-retention",
    {
      schema: {
        querystring: sceneRetentionQueryParams,
        response: { 200: rowsFor("/api/v1/scene-retention") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.sceneRetention(projectId, req.query);
    },
  );

  // Load → bounce/abandon funnel (#152) — bucket sessions by their initial
  // `asset_load` load time and report, per band, how many bounced (no
  // `pointer_*` / `mesh_interaction` / `camera_gesture` at/after that load).
  // `bands` are optional caller-supplied ascending ms boundaries; the store
  // applies a sensible default when omitted. Derived from existing events — no
  // schema change.
  r.get(
    "/api/v1/load-bounce",
    {
      schema: {
        querystring: loadBounceQueryParams,
        response: { 200: rowsFor("/api/v1/load-bounce") },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { since, until, scene, bands } = req.query;
      return store.loadBounceFunnel(projectId, { since, until, scene, bands });
    },
  );

  // Variant → conversion leaderboard for product configurators (#150) — per
  // variant (a `custom` event grouped by its `name`), the views, distinct
  // sessions, conversions to an optional "success" event, and mean dwell before
  // the next switch/conversion. `variant`/`conversion` are JSON-encoded step
  // predicates validated against the shared `funnelStepSchema`; like the funnel,
  // OSS is a passive viewer and the caller supplies them (ADR 0038).
  r.get(
    "/api/v1/variant-leaderboard",
    {
      schema: {
        querystring: variantLeaderboardQueryParams,
        response: { 200: rowsFor("/api/v1/variant-leaderboard"), 400: badRequestResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const { since, until, scene, cameraMode, variant, conversion, testVariants, limit, format } =
        req.query;

      const parsePredicate = (raw: string, field: string) => {
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          return { error: `${field} must be a JSON object` as const };
        }
        const result = funnelStepSchema.safeParse(json);
        if (!result.success) {
          return { error: `invalid ${field}` as const, issues: result.error.issues };
        }
        return { data: result.data };
      };

      let variantPred;
      if (variant != null) {
        const p = parsePredicate(variant, "variant");
        if (p.error) return reply.code(400).send({ error: p.error, details: p.issues });
        variantPred = p.data;
      }
      let conversionPred;
      if (conversion != null) {
        const p = parsePredicate(conversion, "conversion");
        if (p.error) return reply.code(400).send({ error: p.error, details: p.issues });
        conversionPred = p.data;
      }
      let names;
      if (testVariants != null) {
        let json: unknown;
        try {
          json = JSON.parse(testVariants);
        } catch {
          return reply.code(400).send({ error: "testVariants must be a JSON array of names" });
        }
        const result = testVariantsSchema.safeParse(json);
        if (!result.success) {
          return reply.code(400).send({
            error: "testVariants must be 2 to 50 different variant names",
            details: result.error.issues,
          });
        }
        names = result.data;
        const issue = testVariantsIssue({
          variant: variantPred,
          conversion: conversionPred,
          testVariants: names,
          format,
        });
        if (issue != null) return reply.code(400).send({ error: issue });
      }

      return store.variantLeaderboard(projectId, {
        since,
        until,
        scene,
        cameraType: cameraTypeForMode(cameraMode),
        variant: variantPred,
        conversion: conversionPred,
        testVariants: names,
        limit,
      });
    },
  );

  // Ordered session timeline for replay — gated by raw-session retention (ADR 0003).
  // Negotiates NDJSON (`Accept: application/x-ndjson` or `?format=ndjson`): when
  // requested, events stream one-per-line from ClickHouse with bounded server
  // memory (ADR 0015); otherwise the buffered JSON array stays the default.
  r.get(
    "/api/v1/sessions/:id/events",
    {
      schema: {
        params: z.object({ id: z.string().min(1) }),
        querystring: z.object({ format: z.enum(["json", "ndjson"]).optional() }),
      },
    },
    async (req, reply) => {
      // Raw per-session data needs BOTH halves of the gate (ADR 0051 §7):
      // retention enabled on the collector AND `query:raw` on the key. A plain
      // `query` key is authenticated (so an unknown key still gets a 401) but
      // refused the raw stream even when retention is on.
      //
      // A session token (ADR 0058 §5) in `Authorization: Bearer` reads its own
      // session without a key. Never from the URL, and never a project token. A
      // request that also sends a key is judged by the key.
      const token = req.headers["x-api-key"] ? undefined : bearerToken(req);
      let projectId: string;
      if (token !== undefined) {
        const claims = requireAnyToken(reply, config, token);
        if (!claims) return reply;
        if (claims.kind !== "session" || claims.sessionId !== req.params.id) {
          refuseTokenScope(reply);
          return reply;
        }
        if (!allowRaw(reply, config, ["query:raw"])) return reply;
        projectId = claims.projectId;
      } else {
        const resolved = await requireCapability(req, reply, store, "query");
        if (!resolved) return reply;
        if (!allowRaw(reply, config, resolved.capabilities)) return reply;
        projectId = resolved.projectId;
      }
      // A cache that ignores `Authorization` must not serve this to the next caller.
      reply.header("cache-control", "private, no-store");
      const accept = req.headers.accept ?? "";
      const wantsNdjson = req.query.format === "ndjson" || accept.includes("application/x-ndjson");
      if (!wantsNdjson) {
        return store.getSessionEvents(projectId, req.params.id);
      }
      // Stream NDJSON: serialize each event as its own line. Returning a Readable
      // lets Fastify pipe it directly, bypassing whole-body serialization.
      const lines = (async function* () {
        for await (const event of store.streamSessionEvents(projectId, req.params.id)) {
          yield `${JSON.stringify(event)}\n`;
        }
      })();
      reply.header("content-type", "application/x-ndjson; charset=utf-8");
      return reply.send(Readable.from(lines, { objectMode: false }));
    },
  );

  // Coarse session descriptor (device/scene/anonymized user). Not raw data, so it
  // is not gated by raw-session retention.
  r.get(
    "/api/v1/sessions/:id/meta",
    {
      schema: {
        params: z.object({ id: z.string().min(1) }),
        response: { 200: singleRowFor("/api/v1/sessions/:id/meta"), 404: notFoundResponse },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const meta = await store.getSessionMeta(projectId, req.params.id);
      if (!meta) return reply.code(404).send({ error: "session not found" });
      return meta;
    },
  );

  // --- Spatial scene registry (ADR 0010 / 0014) ----------------------------

  // List the project's registered scene representations (summaries, no proxy blob).
  r.get("/api/v1/scene-representations", async (req, reply) => {
    const projectId = await authProject(req, reply, store);
    if (!projectId) return reply;
    return store.listSceneRepresentations(projectId);
  });

  // Register/replace a scene's proxy geometry. The path scene id must match the
  // proxy's own `sceneId` (the proxy is the source of truth for the geometry).
  // A metadata write like regions: it needs `annotate`, so a read-only key handed
  // to an agent cannot replace the geometry the dashboard and summaries rely on.
  r.put(
    "/api/v1/scenes/:sceneId/representation",
    { schema: { params: sceneParams, body: putRepresentationBody } },
    async (req, reply) => {
      const resolved = await requireCapability(req, reply, store, "annotate");
      if (!resolved) return reply;
      if (req.body.proxy.sceneId !== req.params.sceneId) {
        return reply.code(400).send({ error: "proxy sceneId does not match path" });
      }
      return store.putSceneProxy(resolved.projectId, req.body.proxy, req.body.label);
    },
  );

  // Fetch one scene's representation (including the proxy blob), or 404.
  r.get(
    "/api/v1/scenes/:sceneId/representation",
    {
      schema: {
        params: sceneParams,
        response: {
          200: singleRowFor("/api/v1/scenes/:sceneId/representation"),
          404: notFoundResponse,
        },
      },
    },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      const representation = await store.getSceneRepresentation(projectId, req.params.sceneId);
      if (!representation) return reply.code(404).send({ error: "scene representation not found" });
      return representation;
    },
  );

  // --- Scene regions (ADR 0051 §2 / sketch §B.2) ---------------------------
  //
  // Named, labelled boxes that give a scene a vocabulary for *where* — so a
  // spatial answer can say "the checkout counter" instead of a voxel centre, and
  // `?region=<id>` can drill a heatmap into that place by name.
  //
  // AUTH: the two **reads** take a `query`-capable key, like every other read.
  // The **write** takes an `annotate`-capable key (#309, ADR 0051 §5/§7) — the
  // dedicated metadata-write capability, so a read-only key handed to an agent
  // cannot redraw the project's spatial vocabulary. `annotate` is a write
  // capability only: mint `query,annotate` for a client that both declares
  // regions and reads them back.

  // List every region the project has declared, across all scenes (names only,
  // no boxes) — the whole spatial vocabulary in one read, for a region picker or
  // an agent's project context. The sibling of `/scene-representations`.
  r.get("/api/v1/scene-regions", async (req, reply) => {
    const projectId = await authProject(req, reply, store);
    if (!projectId) return reply;
    return store.listSceneRegions(projectId);
  });

  // Declare a scene's regions, replacing whatever was stored for that scene.
  r.put(
    "/api/v1/scenes/:sceneId/regions",
    { schema: { params: sceneParams, body: putRegionsBody } },
    async (req, reply) => {
      const resolved = await requireCapability(req, reply, store, "annotate");
      if (!resolved) return reply;
      return store.putSceneRegions(resolved.projectId, req.params.sceneId, req.body.regions);
    },
  );

  // Read one scene's regions. An unregistered scene is an empty set, not a 404 —
  // "this scene has no regions" is a normal answer, and the caller need not know
  // whether the scene was ever registered.
  r.get(
    "/api/v1/scenes/:sceneId/regions",
    { schema: { params: sceneParams } },
    async (req, reply) => {
      const projectId = await authProject(req, reply, store);
      if (!projectId) return reply;
      return store.getSceneRegions(projectId, req.params.sceneId);
    },
  );
};
