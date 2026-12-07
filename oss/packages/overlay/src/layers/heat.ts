import { defaultColorRamp, type ColorRamp } from "../colorRamp.js";
import type { OverlayLayer, OverlayPoint, SceneProjector } from "../types.js";
import { locate } from "./locate.js";

export interface HeatLayerOptions {
  /** How far the heat of one point reaches, in CSS pixels. Default 24. */
  radius?: number;
  /** Opacity of the hottest areas. Default 0.75. */
  opacity?: number;
  /**
   * The summed weight that gets the hottest color. By default it is the hottest spot in the current
   * view, so colors shift as the camera moves; set it to keep them fixed.
   */
  max?: number;
  ramp?: ColorRamp;
}

export interface HeatLayer extends OverlayLayer {
  /** Adds heat at a point. `weight` defaults to 1; nothing is added unless it is above 0. */
  add(point: OverlayPoint, weight?: number): void;
  clear(): void;
}

/** Below this fraction of `max`, heat fades out instead of showing the coldest color. */
const FADE_BELOW = 0.3;

/** The ramp as 256 RGBA pixels, in the byte order of `ImageData`. */
function buildPalette(ramp: ColorRamp): Uint32Array {
  const bytes = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const [r, g, b] = ramp(t);
    bytes.set([r * 255, g * 255, b * 255, Math.min(1, t / FADE_BELOW) * 255], i * 4);
  }
  return new Uint32Array(bytes.buffer);
}

/**
 * Soft spots of heat that add up where points are close together.
 *
 * Heat is summed in a coarse grid of numbers, colored through a palette and drawn enlarged. That
 * needs no `getImageData`, and the cost per point does not depend on `radius`. The result is kept, so
 * the layer is only rebuilt when the view or its points change, not when another layer redraws.
 */
export function createHeatLayer(options: HeatLayerOptions = {}): HeatLayer {
  const { radius = 24, opacity = 0.75, max, ramp = defaultColorRamp } = options;
  const palette = buildPalette(ramp);
  /** Size of a grid cell in CSS pixels: fine enough for a smooth spot, but never below 2. */
  const cell = Math.max(2, radius / 6);
  const reach = radius / cell;

  let points: { point: OverlayPoint; weight: number }[] = [];
  let dirty = false;

  let grid = new Float32Array(0);
  let image: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; data: ImageData } | null =
    null;
  /** The view the image was built for. Points on the canvas only depend on its size. */
  let builtFor: string | undefined;
  let inWorld = false;

  function resize(projector: SceneProjector): typeof image {
    const cols = Math.ceil(projector.canvas.clientWidth / cell);
    const rows = Math.ceil(projector.canvas.clientHeight / cell);
    if (cols === 0 || rows === 0) return null;
    if (image?.canvas.width === cols && image.canvas.height === rows) return image;
    const canvas = image?.canvas ?? projector.canvas.ownerDocument.createElement("canvas");
    canvas.width = cols;
    canvas.height = rows;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    grid = new Float32Array(cols * rows);
    return { canvas, ctx, data: ctx.createImageData(cols, rows) };
  }

  /** Adds one spot, falling off smoothly from `weight` at (x, y) to 0 at `reach`, in cells. */
  function splat(x: number, y: number, weight: number, cols: number, rows: number): void {
    const colEnd = Math.min(cols - 1, Math.floor(x + reach));
    const rowEnd = Math.min(rows - 1, Math.floor(y + reach));
    for (let row = Math.max(0, Math.ceil(y - reach)); row <= rowEnd; row++) {
      const dy = (row - y) / reach;
      for (let col = Math.max(0, Math.ceil(x - reach)); col <= colEnd; col++) {
        const dx = (col - x) / reach;
        const falloff = 1 - dx * dx - dy * dy;
        if (falloff > 0) grid[row * cols + col]! += weight * falloff * falloff;
      }
    }
  }

  function build(projector: SceneProjector): void {
    image = resize(projector);
    if (!image) return;
    const { width: cols, height: rows } = image.canvas;
    grid.fill(0);
    for (const { point, weight } of points) {
      const at = locate(point, projector);
      // Cell (0, 0) has its center half a cell into the canvas.
      if (at) splat(at.x / cell - 0.5, at.y / cell - 0.5, weight, cols, rows);
    }
    let hottest = max ?? 0;
    if (max === undefined) for (const heat of grid) if (heat > hottest) hottest = heat;
    const scale = hottest > 0 ? 255 / hottest : 0;
    const pixels = new Uint32Array(image.data.data.buffer);
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = palette[Math.min(255, Math.round(grid[i]! * scale))]!;
    }
    image.ctx.putImageData(image.data, 0, 0);
  }

  return {
    add(point, weight = 1) {
      if (!(weight > 0)) return;
      points.push({ point, weight });
      inWorld ||= point.length === 3;
      dirty = true;
    },
    clear() {
      points = [];
      inWorld = false;
      dirty = true;
    },
    isDirty: () => dirty,
    draw(ctx, projector) {
      const { clientWidth, clientHeight } = projector.canvas;
      const view = inWorld ? `${projector.viewVersion()}` : `${clientWidth}x${clientHeight}`;
      const rebuild = dirty || view !== builtFor;
      dirty = false;
      if (points.length === 0) return;
      if (rebuild) {
        builtFor = view;
        build(projector);
      }
      if (!image) return;
      const { canvas } = image;
      ctx.globalAlpha = opacity;
      ctx.drawImage(canvas, 0, 0, canvas.width * cell, canvas.height * cell);
    },
  };
}
