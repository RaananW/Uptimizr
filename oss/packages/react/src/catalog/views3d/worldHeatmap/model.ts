// Engine-agnostic geometry for the world heatmap panel.
//
// Both render backends (Babylon Lite on WebGPU, Babylon core as the WebGL
// fallback) draw the same thing: one thin-instanced marker per voxel and one
// thin-instanced unit box per scene-proxy AABB. Everything that turns panel
// data into instance buffers lives here, as pure functions, so the two backends
// only upload buffers and never disagree about framing, sizing or color.
//
// Instance matrices are scale + translation only, so the 16-float layout is the
// same for both engines: scale on the diagonal (0/5/10), translation at 12/13/14.

import type { SceneProxyMesh, WorldHeatmapBin } from "../../../api";
import { heatRgb, percentileMax } from "../../../heat";

/** Base mesh used to draw each populated voxel. */
export type MarkerShape = "sphere" | "cube";

/** Orbit framing computed once per scene build. */
export interface HeatmapFraming {
  center: [number, number, number];
  radius: number;
}

/**
 * Frame the camera from whatever data is present at build time. Prefers voxel
 * centers and falls back to proxy AABB centers when there are no hit-points
 * yet. The radius covers every voxel and proxy center, floored to four cells.
 */
export function frameHeatmap(
  voxels: readonly WorldHeatmapBin[],
  proxies: readonly SceneProxyMesh[],
  cellSize: number,
): HeatmapFraming {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let samples = 0;
  for (const v of voxels) {
    cx += (v.vx + 0.5) * cellSize;
    cy += (v.vy + 0.5) * cellSize;
    cz += (v.vz + 0.5) * cellSize;
    samples++;
  }
  if (samples === 0) {
    for (const m of proxies) {
      cx += (m.aabb[0] + m.aabb[3]) / 2;
      cy += (m.aabb[1] + m.aabb[4]) / 2;
      cz += (m.aabb[2] + m.aabb[5]) / 2;
      samples++;
    }
  }
  const n = Math.max(samples, 1);
  const center: [number, number, number] = [cx / n, cy / n, cz / n];
  let radius = cellSize * 4;
  const grow = (x: number, y: number, z: number) => {
    const dx = x - center[0];
    const dy = y - center[1];
    const dz = z - center[2];
    radius = Math.max(radius, Math.sqrt(dx * dx + dy * dy + dz * dz));
  };
  for (const v of voxels)
    grow((v.vx + 0.5) * cellSize, (v.vy + 0.5) * cellSize, (v.vz + 0.5) * cellSize);
  for (const m of proxies)
    grow((m.aabb[0] + m.aabb[3]) / 2, (m.aabb[1] + m.aabb[4]) / 2, (m.aabb[2] + m.aabb[5]) / 2);
  return { center, radius };
}

/** Initial orbit pose shared by both backends. */
export const HOME_ALPHA = Math.PI / 4;
export const HOME_BETA = Math.PI / 3;
export const homeRadius = (framing: HeatmapFraming): number => framing.radius * 2.4;

/** World size of the base marker mesh (before per-instance scaling). */
export const markerBaseSize = (cellSize: number): number => cellSize * 0.9;

/**
 * Instance scale that sizes each marker relative to the SCENE, not the fixed
 * voxel size, so its on-screen footprint is consistent whether the scene is a
 * small viewer model or a large walkable level: ~2% of the scene radius, floored
 * to a quarter voxel so tiny scenes still show a clear marker.
 */
export function markerFitScale(framing: HeatmapFraming, cellSize: number): number {
  const markerUnit = Math.max(framing.radius * 0.02, cellSize * 0.25);
  return markerUnit / markerBaseSize(cellSize);
}

/**
 * Zoom factor that keeps markers legible when zoomed out on large scenes: grows
 * each marker with the camera distance so its on-screen size stays roughly
 * constant, clamped to [0.6, 8].
 */
export const markerZoom = (radius: number, baseRadius: number): number =>
  Math.min(8, Math.max(0.6, radius / baseRadius));

/** Per-instance voxel buffers, ready to upload as thin instances. */
export interface VoxelBuffers {
  count: number;
  /** 16 floats per instance (scale + translation). */
  matrices: Float32Array;
  /** RGBA per instance. */
  colors: Float32Array;
  /** Unzoomed instance scale, so a zoom change rewrites only the diagonal. */
  baseScales: Float32Array;
  /** World-space center per instance (xyz), for CPU picking. */
  centers: Float32Array;
}

/**
 * Build the voxel instance buffers: color and size by density, normalized to
 * the p95 cell (ADR 0040 §2) so a few hot voxels don't crush the contrast.
 * Intensity modulates each marker between 50% and 100% of its size.
 */
export function buildVoxelBuffers(
  voxels: readonly WorldHeatmapBin[],
  cellSize: number,
  fitScale: number,
): VoxelBuffers {
  const n = voxels.length;
  const matrices = new Float32Array(n * 16);
  const colors = new Float32Array(n * 4);
  const baseScales = new Float32Array(n);
  const centers = new Float32Array(n * 3);
  if (n === 0) return { count: 0, matrices, colors, baseScales, centers };
  const scaleMax = percentileMax(
    voxels.map((v) => v.count),
    0.95,
  );
  for (let i = 0; i < n; i++) {
    const v = voxels[i]!;
    const t = Math.min(1, v.count / scaleMax);
    const s = fitScale * (0.5 + 0.5 * t);
    baseScales[i] = s;
    const x = (v.vx + 0.5) * cellSize;
    const y = (v.vy + 0.5) * cellSize;
    const z = (v.vz + 0.5) * cellSize;
    centers[i * 3] = x;
    centers[i * 3 + 1] = y;
    centers[i * 3 + 2] = z;
    const o = i * 16;
    matrices[o] = s;
    matrices[o + 5] = s;
    matrices[o + 10] = s;
    matrices[o + 12] = x;
    matrices[o + 13] = y;
    matrices[o + 14] = z;
    matrices[o + 15] = 1;
    const [r, g, b] = heatRgb(t);
    colors[i * 4] = r;
    colors[i * 4 + 1] = g;
    colors[i * 4 + 2] = b;
    colors[i * 4 + 3] = 1;
  }
  return { count: n, matrices, colors, baseScales, centers };
}

/** Rewrite each instance's scale diagonal as `baseScale * zoom` (translation untouched). */
export function applyMarkerZoom(buffers: VoxelBuffers, zoom: number): void {
  const { matrices, baseScales, count } = buffers;
  for (let i = 0; i < count; i++) {
    const s = baseScales[i]! * zoom;
    const o = i * 16;
    matrices[o] = s;
    matrices[o + 5] = s;
    matrices[o + 10] = s;
  }
}

/** Cheap identity for the proxy backdrop, so a data refresh doesn't rebuild it. */
export const proxySignature = (proxies: readonly SceneProxyMesh[]): string =>
  proxies.map((m) => `${m.name}:${m.aabb.join(",")}`).join("|");

/** One unit-box instance matrix per proxy AABB (scaled to its extent, at its center). */
export function buildProxyMatrices(proxies: readonly SceneProxyMesh[]): Float32Array {
  const out = new Float32Array(proxies.length * 16);
  for (let i = 0; i < proxies.length; i++) {
    const a = proxies[i]!.aabb;
    const o = i * 16;
    out[o] = Math.max(a[3] - a[0], 1e-3);
    out[o + 5] = Math.max(a[4] - a[1], 1e-3);
    out[o + 10] = Math.max(a[5] - a[2], 1e-3);
    out[o + 12] = (a[0] + a[3]) / 2;
    out[o + 13] = (a[1] + a[4]) / 2;
    out[o + 14] = (a[2] + a[5]) / 2;
    out[o + 15] = 1;
  }
  return out;
}

/** Scene clear color (linear RGBA) for both backends. */
export const CLEAR_RGBA = [0.04, 0.05, 0.07, 1] as const;
/** Proxy wireframe color (emissive RGB) and its alpha over the clear color. */
export const PROXY_RGB = [0.32, 0.4, 0.52] as const;
export const PROXY_ALPHA = 0.35;
