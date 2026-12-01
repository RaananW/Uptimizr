// Engine-agnostic geometry for the gaze-vs-click divergence panel. Both render
// backends draw exactly the layers these pure functions return.

import type { SceneProxyMesh, WorldHeatmapBin } from "../../../api";
import { heatRgb } from "../../../heat";
import { aabbCenter, writeScaleTranslation, type Vec3Tuple } from "../../lib/panelScene";

/** Which layer(s) to show: both overlaid, gaze only, clicks only, or the divergence field. */
export type LayerMode = "overlay" | "gaze" | "click" | "divergence";

/** Cool ramp (gaze): deep blue → cyan, the visual opposite of the warm click heat. */
export function coolRgb(t: number): [number, number, number] {
  const c = Math.min(1, Math.max(0, t));
  const r = 0.118 + (0.22 - 0.118) * c;
  const g = 0.227 + (0.74 - 0.227) * c;
  const b = 0.541 + (0.97 - 0.541) * c;
  return [r, g, b];
}

function voxelKey(v: WorldHeatmapBin): string {
  return `${v.vx}|${v.vy}|${v.vz}`;
}

const voxelCenter = (v: WorldHeatmapBin, cellSize: number): Vec3Tuple => [
  (v.vx + 0.5) * cellSize,
  (v.vy + 0.5) * cellSize,
  (v.vz + 0.5) * cellSize,
];

/**
 * Orbit framing on the union of both grids (falling back to proxy AABB centers);
 * the radius covers every voxel and proxy center, floored to four cells.
 */
export function frameDivergence(
  gaze: readonly WorldHeatmapBin[],
  clicks: readonly WorldHeatmapBin[],
  proxies: readonly SceneProxyMesh[],
  cellSize: number,
): { center: Vec3Tuple; radius: number } {
  const points = [...gaze, ...clicks].map((v) => voxelCenter(v, cellSize));
  const proxyCenters = proxies.map((m) => aabbCenter(m.aabb));
  const basis = points.length > 0 ? points : proxyCenters;
  const center: Vec3Tuple = [0, 0, 0];
  for (const p of basis) {
    center[0] += p[0] / basis.length;
    center[1] += p[1] / basis.length;
    center[2] += p[2] / basis.length;
  }
  let radius = cellSize * 4;
  for (const p of [...points, ...proxyCenters]) {
    radius = Math.max(radius, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
  }
  return { center, radius };
}

/** World size of the base marker sphere (before per-instance scaling). */
export const markerBaseSize = (cellSize: number): number => cellSize * 0.9;

/** Scale that keeps markers readable however large the framed scene is. */
export const markerFitScale = (radius: number, cellSize: number): number =>
  Math.max(radius * 0.02, cellSize * 0.25) / markerBaseSize(cellSize);

/** One marker layer: instance buffers plus what picking needs. */
export interface MarkerLayer {
  name: string;
  /** Hover label for every marker in the layer. */
  label: string;
  count: number;
  matrices: Float32Array;
  colors: Float32Array;
  /** World center per marker (xyz). */
  centers: Float32Array;
  /** World radius per marker. */
  radii: Float32Array;
}

function buildLayer(
  name: string,
  label: string,
  voxels: readonly WorldHeatmapBin[],
  maxCount: number,
  colorFor: (t: number) => [number, number, number],
  cellSize: number,
  fitScale: number,
): MarkerLayer | null {
  const n = voxels.length;
  if (n === 0) return null;
  const matrices = new Float32Array(n * 16);
  const colors = new Float32Array(n * 4);
  const centers = new Float32Array(n * 3);
  const radii = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = voxels[i]!;
    const t = v.count / maxCount;
    const s = fitScale * (0.5 + 0.5 * t);
    const [x, y, z] = voxelCenter(v, cellSize);
    writeScaleTranslation(matrices, i, s, x, y, z);
    centers.set([x, y, z], i * 3);
    radii[i] = (s * markerBaseSize(cellSize)) / 2;
    const [r, g, b] = colorFor(t);
    colors.set([r, g, b, 1], i * 4);
  }
  return { name, label, count: n, matrices, colors, centers, radii };
}

/**
 * The marker layers for `mode`. Overlay/gaze/click draw the raw grids, each
 * normalized to its own busiest cell. Divergence draws each cell once, colored
 * by which signal dominates after that normalization (warm = click-heavy, cool =
 * gaze-heavy) and sized by the gap.
 */
export function divergenceLayers(
  mode: LayerMode,
  gaze: readonly WorldHeatmapBin[],
  clicks: readonly WorldHeatmapBin[],
  cellSize: number,
  fitScale: number,
): MarkerLayer[] {
  const gazeMax = gaze.reduce((m, v) => Math.max(m, v.count), 1);
  const clickMax = clicks.reduce((m, v) => Math.max(m, v.count), 1);
  const layer = (
    name: string,
    label: string,
    voxels: readonly WorldHeatmapBin[],
    max: number,
    colorFor: (t: number) => [number, number, number],
  ) => buildLayer(name, label, voxels, max, colorFor, cellSize, fitScale);

  const out: (MarkerLayer | null)[] = [];
  if (mode === "divergence") {
    const gazeByKey = new Map(gaze.map((v) => [voxelKey(v), v]));
    const clickByKey = new Map(clicks.map((v) => [voxelKey(v), v]));
    const warm: WorldHeatmapBin[] = [];
    const cool: WorldHeatmapBin[] = [];
    for (const key of new Set([...gazeByKey.keys(), ...clickByKey.keys()])) {
      const g = (gazeByKey.get(key)?.count ?? 0) / gazeMax;
      const c = (clickByKey.get(key)?.count ?? 0) / clickMax;
      const ref = clickByKey.get(key) ?? gazeByKey.get(key)!;
      const diff = c - g;
      // |diff| encoded as a count against a max of 1000, so t = |diff|.
      const bin = { vx: ref.vx, vy: ref.vy, vz: ref.vz, count: Math.abs(diff) * 1000 };
      (diff >= 0 ? warm : cool).push(bin);
    }
    out.push(layer("div-click", "Click-heavy", warm, 1000, heatRgb));
    out.push(layer("div-gaze", "Gaze-heavy", cool, 1000, coolRgb));
  } else {
    if (mode === "overlay" || mode === "gaze") {
      out.push(layer("gaze-voxel", "Gaze", gaze, gazeMax, coolRgb));
    }
    if (mode === "overlay" || mode === "click") {
      out.push(layer("click-voxel", "Click", clicks, clickMax, heatRgb));
    }
  }
  return out.filter((l): l is MarkerLayer => l !== null);
}
