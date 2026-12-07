// Engine-agnostic geometry for the view-direction dome panel. Both render
// backends draw exactly what these pure functions return.

import { buildGazeEquirect, type GazeEquirectTexture } from "@uptimizr/heatmap";

import type { DirectionBin } from "../../../api";
import { heatRgb } from "../../../heat";
import { writeScaleTranslation, type Vec3Tuple } from "../../lib/panelScene";

/** Discrete direction markers, or the continuous equirectangular heat field. */
export type DomeMode = "markers" | "skydome";

/** The dome's orbit: around the unit sphere at the origin. */
export const DOME_HOME = {
  target: [0, 0, 0] as Vec3Tuple,
  alpha: Math.PI / 3,
  beta: Math.PI / 2.4,
  radius: 3.6,
};
export const DOME_RADIUS_LIMITS = [1.6, 8] as const;
export const DOME_LIGHT: Vec3Tuple = [0.3, 1, 0.2];

/** The reference dome: a faint wireframe unit sphere (diameter 2). */
export const DOME_DIAMETER = 2;
export const DOME_SEGMENTS = 20;
export const DOME_RGB: Vec3Tuple = [0.16, 0.2, 0.28];
export const DOME_ALPHA = 0.5;
/** The horizon ring (elevation 0) and the forward indicator (azimuth 0, +X). */
export const HORIZON_RGB: Vec3Tuple = [0.3, 0.36, 0.46];
export const FORWARD_RGB: Vec3Tuple = [0.4, 0.7, 0.95];
export const FORWARD_POINTS: Vec3Tuple[] = [
  [0, 0, 0],
  [1.25, 0, 0],
];

/** Points around the horizon ring, closed (the last equals the first). */
export function horizonPoints(segments = 64): Vec3Tuple[] {
  const out: Vec3Tuple[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    out.push([Math.cos(a), 0, Math.sin(a)]);
  }
  return out;
}

/** The unit look-direction at the center of a bin (inverts the camera query's binning). */
export function binDirection(bin: DirectionBin, gridSize: number): Vec3Tuple {
  const n = gridSize > 0 ? gridSize : 1;
  const az = ((bin.azimuth_bin + 0.5) / n) * Math.PI * 2 - Math.PI;
  const el = ((bin.elevation_bin + 0.5) / n) * Math.PI - Math.PI / 2;
  const ce = Math.cos(el);
  return [ce * Math.cos(az), Math.sin(el), ce * Math.sin(az)];
}

/** One thin-instanced unit box per populated bin, on the sphere at its direction. */
export interface DomeMarkers {
  count: number;
  matrices: Float32Array;
  colors: Float32Array;
  /** Per-marker AABB `[minX, minY, minZ, maxX, maxY, maxZ]`, for picking. */
  boxes: number[][];
  /** Hover label per marker: the bin and its view count (#123). */
  labels: string[];
}

export function domeMarkers(bins: readonly DirectionBin[], gridSize: number): DomeMarkers {
  const n = bins.length;
  const matrices = new Float32Array(n * 16);
  const colors = new Float32Array(n * 4);
  const boxes: number[][] = [];
  const labels: string[] = [];
  const max = bins.reduce((m, b) => Math.max(m, b.count), 1);
  for (let i = 0; i < n; i++) {
    const b = bins[i]!;
    const [x, y, z] = binDirection(b, gridSize);
    const t = b.count / max;
    const s = 0.03 + 0.12 * t;
    writeScaleTranslation(matrices, i, s, x, y, z);
    const [r, g, bl] = heatRgb(t);
    colors.set([r, g, bl, 1], i * 4);
    const h = s / 2;
    boxes.push([x - h, y - h, z - h, x + h, y + h, z + h]);
    labels.push(`dir (${b.azimuth_bin}, ${b.elevation_bin}) · ${b.count}`);
  }
  return { count: n, matrices, colors, boxes, labels };
}

/**
 * The skydome texture: the bins splatted into a smooth equirectangular heat field, laid out for
 * the sphere both engines build. Its `u` runs against the azimuth and starts half a turn away.
 */
export function domeEquirect(bins: readonly DirectionBin[], gridSize: number): GazeEquirectTexture {
  const { width, height, rgba } = buildGazeEquirect(
    {
      bins: bins.map((b) => ({
        azimuthBin: b.azimuth_bin,
        elevationBin: b.elevation_bin,
        count: b.count,
      })),
      gridSize: gridSize > 0 ? gridSize : 1,
    },
    { width: 256, blurBins: 1.5, opacity: 0.95 },
  );
  const source = new Uint32Array(rgba.buffer);
  const pixels = source.map((_, i) => {
    const x = i % width;
    return source[i - x + ((width * 1.5 - 1 - x) % width)]!;
  });
  return { width, height, rgba: new Uint8ClampedArray(pixels.buffer) };
}
