// Engine-agnostic geometry for the click-rays panel. Both render backends draw
// exactly what these pure functions return, so they can't disagree about
// framing, color or which rays a gate shows.

import type { ClickRay, SceneProxyMesh } from "../../../api";
import { heatRgb } from "../../../heat";
import { aabbCenter, type Vec3Tuple } from "../../lib/panelScene";

/** Sentinel select value meaning "no filter applied". */
export const ALL = "__all__";

export function voxelKey(v: readonly [number, number, number]): string {
  return `${v[0]},${v[1]},${v[2]}`;
}

/** Orbit framing: the centroid of every ray end, and a radius that covers them. */
export function frameRays(
  rays: readonly ClickRay[],
  cellSize: number,
): { center: Vec3Tuple; radius: number } {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let samples = 0;
  for (const r of rays) {
    for (const p of [r.origin, r.hit]) {
      cx += p[0];
      cy += p[1];
      cz += p[2];
      samples++;
    }
  }
  const center: Vec3Tuple = samples > 0 ? [cx / samples, cy / samples, cz / samples] : [0, 0, 0];
  let radius = cellSize * 4;
  for (const r of rays) {
    for (const p of [r.origin, r.hit]) {
      radius = Math.max(radius, Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]));
    }
  }
  return { center, radius };
}

/** The view gate: only rays cast from the focused camera voxel (all when `ALL`). */
export function gateRays(rays: readonly ClickRay[], focusKey: string): readonly ClickRay[] {
  return focusKey === ALL ? rays : rays.filter((r) => voxelKey(r.camVoxel) === focusKey);
}

/** Colored line segments, one per segment: endpoints and an RGBA per endpoint. */
export interface ColoredSegments {
  count: number;
  /** `[x0, y0, z0, x1, y1, z1]` per segment. */
  points: Float32Array;
  /** `[r0, g0, b0, a0, r1, g1, b1, a1]` per segment. */
  colors: Float32Array;
}

/** One line per ray from the camera origin to the hit, shaded by click volume. */
export function rayLines(rays: readonly ClickRay[]): ColoredSegments {
  const n = rays.length;
  const points = new Float32Array(n * 6);
  const colors = new Float32Array(n * 8);
  const maxCount = rays.reduce((m, r) => Math.max(m, r.count), 1);
  for (let i = 0; i < n; i++) {
    const r = rays[i]!;
    const t = r.count / maxCount;
    const [cr, cg, cb] = heatRgb(t);
    const a = 0.35 + 0.65 * t;
    points.set([...r.origin, ...r.hit], i * 6);
    colors.set([cr, cg, cb, a, cr, cg, cb, a], i * 8);
  }
  return { count: n, points, colors };
}

/** World centers of the distinct camera voxels the given rays were cast from. */
export function eyeCenters(rays: readonly ClickRay[], cellSize: number): Vec3Tuple[] {
  const seen = new Map<string, Vec3Tuple>();
  for (const r of rays) {
    const v = r.camVoxel;
    seen.set(voxelKey(v), [
      (v[0] + 0.5) * cellSize,
      (v[1] + 0.5) * cellSize,
      (v[2] + 0.5) * cellSize,
    ]);
  }
  return [...seen.values()];
}

/** Diameter of an eye marker and of the rose hub. */
export const eyeDiameter = (cellSize: number): number => cellSize * 0.6;
export const hubDiameter = (cellSize: number): number => cellSize * 0.8;
/** Eye (camera voxel) and hub colors, unlit. */
export const EYE_RGB: Vec3Tuple = [0.9, 0.95, 1];
export const HUB_RGB: Vec3Tuple = [1, 0.85, 0.4];

/** How far the longest rose spoke reaches. */
export const roseRadius = (cellSize: number, frameRadius: number): number =>
  Math.max(cellSize * 3, frameRadius * 0.18);

/** The per-mesh incoming-direction rose (design §7.3). */
export interface MeshRose {
  centroid: Vec3Tuple;
  spokes: ColoredSegments;
}

/**
 * Spokes from the focused mesh's centroid (its proxy AABB center, else the mean
 * hit point) pointing back toward where its clicks came from; length and color
 * scale with click volume. `null` when the mesh has no rays.
 */
export function meshRose(
  rays: readonly ClickRay[],
  mesh: string,
  proxies: readonly SceneProxyMesh[],
  reachMax: number,
): MeshRose | null {
  const meshRays = rays.filter((r) => r.mesh === mesh);
  if (meshRays.length === 0) return null;
  const proxy = proxies.find((m) => m.name === mesh);
  let centroid: Vec3Tuple;
  if (proxy) {
    centroid = aabbCenter(proxy.aabb);
  } else {
    let hx = 0;
    let hy = 0;
    let hz = 0;
    for (const r of meshRays) {
      hx += r.hit[0];
      hy += r.hit[1];
      hz += r.hit[2];
    }
    centroid = [hx / meshRays.length, hy / meshRays.length, hz / meshRays.length];
  }
  const roseMax = meshRays.reduce((m, r) => Math.max(m, r.count), 1);
  const n = meshRays.length;
  const points = new Float32Array(n * 6);
  const colors = new Float32Array(n * 8);
  for (let i = 0; i < n; i++) {
    const r = meshRays[i]!;
    // Incoming direction: from the hit point back toward the viewer.
    const dx = r.origin[0] - r.hit[0];
    const dy = r.origin[1] - r.hit[1];
    const dz = r.origin[2] - r.hit[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const t = r.count / roseMax;
    const reach = reachMax * (0.4 + 0.6 * t);
    points.set(
      [
        ...centroid,
        centroid[0] + (dx / len) * reach,
        centroid[1] + (dy / len) * reach,
        centroid[2] + (dz / len) * reach,
      ],
      i * 6,
    );
    const [cr, cg, cb] = heatRgb(t);
    colors.set([cr, cg, cb, 0.25, cr, cg, cb, 1], i * 8);
  }
  return { centroid, spokes: { count: n, points, colors } };
}
