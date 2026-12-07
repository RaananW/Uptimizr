import type { GazeBin, GazeData } from "./gaze.js";
import type { HeatmapData, HeatmapVoxel } from "./types.js";

/** Options for {@link fetchWorldHeatmap}. */
export interface FetchWorldHeatmapOptions {
  /** Collector base URL, e.g. `https://collect.example.com`. */
  endpoint: string;
  /** Project API key (sent as `x-api-key`). */
  apiKey: string;
  /** Restrict to one developer-assigned scene id. Omit for all scenes. */
  sceneId?: string;
  /** Restrict to one input source (e.g. `mouse`, `xr-controller`). */
  source?: string;
  /**
   * Voxel edge length, in world units. Must match what the overlay renders with;
   * the collector defaults to `0.5` when omitted.
   */
  cellSize?: number;
  /** Inclusive lower time bound (epoch ms). */
  since?: number;
  /** Inclusive upper time bound (epoch ms). */
  until?: number;
  /** Cap on the number of (busiest) voxels returned. */
  limit?: number;
  /** Override the global `fetch` (for testing or non-browser hosts). */
  fetchImpl?: typeof fetch;
}

type Row = Record<string, unknown>;

/** Coerce a JSON scalar (ClickHouse may serialize integers as strings) to a finite number. */
export function toNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** The rows of `GET /api/v1/heatmaps/<path>`. Parameters that are `undefined` are left out. */
export async function fetchRows(
  path: string,
  label: string,
  options: { endpoint: string; apiKey: string; fetchImpl?: typeof fetch },
  query: Record<string, string | number | undefined>,
): Promise<Row[]> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const url = `${options.endpoint}/api/v1/heatmaps/${path}?${params.toString()}`;
  const res = await fetchImpl(url, { headers: { "x-api-key": options.apiKey } });
  if (!res.ok) {
    throw new Error(`${label} heatmap fetch failed: ${res.status}`);
  }
  const body: unknown = await res.json();
  if (!Array.isArray(body)) return [];
  return body.filter((row): row is Row => typeof row === "object" && row !== null);
}

function toVoxel(r: Row): HeatmapVoxel {
  return {
    vx: toNumber(r.vx),
    vy: toNumber(r.vy),
    vz: toNumber(r.vz),
    count: toNumber(r.count),
  };
}

/**
 * Fetch a world-space (voxel) heatmap from the collector's
 * `GET /api/v1/heatmaps/world` endpoint and return it as {@link HeatmapData}
 * ready for {@link "./overlay".HeatmapOverlay}. The returned `cellSize` echoes the
 * requested one (default `0.5`) so the overlay positions voxels with the same
 * grid the server binned them on.
 */
export async function fetchWorldHeatmap(options: FetchWorldHeatmapOptions): Promise<HeatmapData> {
  const { sceneId: scene, source, cellSize = 0.5, since, until, limit } = options;
  const query = { scene, source, cellSize, since, until, limit };
  const rows = await fetchRows("world", "world", options, query);
  return { voxels: rows.map(toVoxel), cellSize };
}

/** Options for {@link fetchGazeHeatmap}. */
export interface FetchGazeHeatmapOptions {
  /** Collector base URL, e.g. `https://collect.example.com`. */
  endpoint: string;
  /** Project API key (sent as `x-api-key`). */
  apiKey: string;
  /** Restrict to one developer-assigned scene id. Omit for all scenes. */
  sceneId?: string;
  /** Restrict to a single session id. Omit to aggregate across sessions. */
  sessionId?: string;
  /**
   * Grid resolution (bins per axis) for the spherical binning. Must match what
   * the overlay reconstructs with; the collector defaults to `36` when omitted.
   */
  bins?: number;
  /** Inclusive lower time bound (epoch ms). */
  since?: number;
  /** Inclusive upper time bound (epoch ms). */
  until?: number;
  /** Override the global `fetch` (for testing or non-browser hosts). */
  fetchImpl?: typeof fetch;
}

function toGazeBin(r: Row): GazeBin {
  return {
    azimuthBin: toNumber(r.azimuth_bin),
    elevationBin: toNumber(r.elevation_bin),
    count: toNumber(r.count),
  };
}

/**
 * Fetch a gaze (camera view-direction) heatmap from the collector's
 * `GET /api/v1/heatmaps/camera` endpoint and return it as {@link GazeData} ready
 * for {@link "./gaze".GazeOverlay}. The returned `gridSize` echoes the requested
 * `bins` (default `36`) so the overlay reconstructs directions with the same grid
 * the server binned them on.
 */
export async function fetchGazeHeatmap(options: FetchGazeHeatmapOptions): Promise<GazeData> {
  const { sceneId: scene, sessionId: session, bins = 36, since, until } = options;
  const rows = await fetchRows("camera", "gaze", options, { scene, session, bins, since, until });
  return { bins: rows.map(toGazeBin), gridSize: bins };
}
