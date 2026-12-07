/**
 * A 2D heatmap over the live scene, drawn on the transparent canvas of `@uptimizr/overlay`. Nothing
 * is added to the scene, and it works with every engine that has a projector.
 */
import {
  createHeatLayer,
  createScreenOverlay,
  type HeatLayerOptions,
  type OverlayPoint,
  type SceneProjector,
  type ScreenOverlay,
} from "@uptimizr/overlay";
import type { ColorRamp } from "./colorRamp.js";
import { fetchRows, toNumber } from "./fetchHeatmap.js";

/** Options for {@link fetchScreenHeatmap}. */
export interface FetchScreenHeatmapOptions {
  /** Collector base URL, e.g. `https://collect.example.com`. */
  endpoint: string;
  /** Project API key (sent as `x-api-key`). */
  apiKey: string;
  /**
   * What to show.
   * - `"clicks"` (default): the points in the scene that visitors clicked. They stay on the objects
   *   while the camera moves.
   * - `"pointer"`: where on the canvas the pointer was, for moves and clicks. Use it only if every
   *   visitor sees the scene through the **same fixed camera**. With any other camera, one place on
   *   the canvas showed something different to each visitor, and the heat means nothing. The canvas
   *   should also have about the shape it has for visitors: positions are fractions of its width and
   *   height, and are stretched over yours.
   */
  kind?: "clicks" | "pointer";
  /** Restrict to one developer-assigned scene id. Omit for all scenes. */
  sceneId?: string;
  /** Restrict to a single session id. Omit to aggregate across sessions. */
  sessionId?: string;
  /** Restrict to one input source (e.g. `mouse`, `touch`). */
  source?: string;
  /** Inclusive lower time bound (epoch ms). */
  since?: number;
  /** Inclusive upper time bound (epoch ms). */
  until?: number;
  /**
   * For `"clicks"`: clicks less than this far apart, in world units, can be merged into one point at
   * their mean position. Choose about the size of the smallest part you want to tell apart. The
   * default, `0.5`, is too coarse for a scene that is only a few units wide.
   */
  cellSize?: number;
  /** For `"pointer"`: grid resolution per axis, up to 500. Default `100`. */
  bins?: number;
  /** Override the global `fetch` (for testing or non-browser hosts). */
  fetchImpl?: typeof fetch;
}

/** One spot of heat. */
export interface ScreenHeatPoint {
  /**
   * `[x, y, z]`: a world point in the collector's left-handed, y-up frame. `[x, y]`: a place on the
   * canvas, from 0 to 1 with the origin at the top left.
   */
  point: OverlayPoint;
  /** How many events it stands for. */
  count: number;
}

export interface ScreenHeatmapData {
  points: readonly ScreenHeatPoint[];
  /** The collector had more to return than fits in one query, so some clicks are missing. */
  truncated?: boolean;
}

/**
 * The most rows the click-rays endpoint returns, and about 1 ms of work per frame while the camera
 * moves. So the points need no merging here.
 */
const MAX_CLICK_ROWS = 1000;

/**
 * Fetch the points of a screen heatmap: click hit points from `GET /api/v1/heatmaps/click-rays`, or
 * pointer positions from `GET /api/v1/heatmaps/pointer`.
 */
export async function fetchScreenHeatmap(
  options: FetchScreenHeatmapOptions,
): Promise<ScreenHeatmapData> {
  const { sceneId: scene, sessionId: session, source, since, until } = options;
  const filters = { scene, session, source, since, until };

  if (options.kind === "pointer") {
    const { bins = 100 } = options;
    const rows = await fetchRows("pointer", "pointer", options, { ...filters, bins });
    // A pointer exactly on the right or bottom edge is counted in a bin past the last one.
    const center = (bin: unknown): number => (Math.min(toNumber(bin), bins - 1) + 0.5) / bins;
    return {
      points: rows.map((r) => ({ point: [center(r.gx), center(r.gy)], count: toNumber(r.count) })),
    };
  }

  const { cellSize = 0.5 } = options;
  const query = { ...filters, cellSize, limit: MAX_CLICK_ROWS };
  const rows = await fetchRows("click-rays", "click", options, query);
  return {
    points: rows.map((r) => ({
      point: [toNumber(r.hit_x), toNumber(r.hit_y), toNumber(r.hit_z)],
      count: toNumber(r.count),
    })),
    truncated: rows.length >= MAX_CLICK_ROWS,
  };
}

/** The look of a screen heatmap. Sizes are in CSS pixels. */
export interface ScreenHeatmapStyle extends Omit<HeatLayerOptions, "ramp"> {
  /** Intensity to RGB. Defaults to {@link "./colorRamp".defaultColorRamp}. */
  colorRamp?: ColorRamp;
}

/** Options for {@link showScreenHeatmap}. */
export interface ShowScreenHeatmapOptions extends FetchScreenHeatmapOptions {
  /**
   * Connects the heatmap to your engine, from a subpath of `@uptimizr/overlay`. Create one for this
   * heatmap: it is disposed with it, and also when loading fails.
   */
  projector: SceneProjector;
  style?: ScreenHeatmapStyle;
  /** Told when the heatmap is incomplete, with the reason. Default: `console.warn`. */
  onWarning?: (message: string) => void;
}

/** Lifecycle handle returned by {@link showScreenHeatmap}. */
export interface ScreenHeatmapHandle {
  /** Replace the heat, e.g. with a new result of {@link fetchScreenHeatmap}. */
  render(data: ScreenHeatmapData): void;
  /** Remove the heat but keep the overlay usable. */
  clear(): void;
  /** Show or hide the heatmap. */
  setVisible(visible: boolean): void;
  /** Remove the heatmap from the page and dispose the projector. */
  dispose(): void;
}

function warnInConsole(message: string): void {
  console.warn(`[UptimizrHeatmap] ${message}`);
}

/**
 * Fetch a heatmap and draw it over the scene in one call. It follows the camera, ignores the pointer
 * and adds nothing to the scene. Heat is drawn on top of everything, so it also shows for a spot
 * that is hidden behind an object.
 */
export async function showScreenHeatmap(
  options: ShowScreenHeatmapOptions,
): Promise<ScreenHeatmapHandle> {
  const { projector, onWarning: warn = warnInConsole } = options;
  const { colorRamp: ramp, ...look } = options.style ?? {};
  let overlay: ScreenOverlay | undefined;
  let disposed = false;

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    overlay?.dispose();
    projector.dispose();
  }

  try {
    const data = await fetchScreenHeatmap(options);
    const heat = createHeatLayer({ ...look, ramp });
    const shown = (overlay = createScreenOverlay(projector));
    shown.addLayer(heat);

    const handle: ScreenHeatmapHandle = {
      render({ points, truncated }) {
        if (disposed) return; // e.g. while the new data was loading
        heat.clear();
        for (const { point, count } of points) heat.add(point, count);
        if (truncated) {
          warn(
            `the heatmap is incomplete. It shows only the ${points.length} most frequent ` +
              "combinations of viewpoint and clicked spot. To see all clicks, narrow it down with " +
              "`sceneId`, `since` or `until`, or use a larger `cellSize`.",
          );
        }
      },
      clear: heat.clear,
      setVisible: shown.setVisible,
      dispose,
    };
    handle.render(data);
    return handle;
  } catch (err) {
    dispose();
    throw err;
  }
}
