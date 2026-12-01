// Engine-free pieces shared by every 3D panel's render backends (ADR 0056): the
// panel's look (clear color, proxy wireframe color, home orbit angles) and the
// scene-proxy backdrop's instance data. Both Babylon Lite and Babylon core read
// these, so the two backends can't disagree.
//
// Instance matrices are scale + translation only, so the 16-float layout is the
// same for both engines: scale on the diagonal (0/5/10), translation at 12/13/14.

import type { SceneProxyMesh } from "../../api";

/** A world-space point. */
export type Vec3Tuple = [number, number, number];

/** Scene clear color (linear RGBA) for both backends. */
export const CLEAR_RGBA = [0.04, 0.05, 0.07, 1] as const;
/** Proxy wireframe color (emissive RGB) and its alpha over the clear color. */
export const PROXY_RGB = [0.32, 0.4, 0.52] as const;
export const PROXY_ALPHA = 0.35;

/** Home orbit angles shared by the panels. */
export const HOME_ALPHA = Math.PI / 4;
export const HOME_BETA = Math.PI / 3;

/** Cheap identity for the proxy backdrop, so a data refresh doesn't rebuild it. */
export const proxySignature = (proxies: readonly SceneProxyMesh[]): string =>
  proxies.map((m) => `${m.name}:${m.aabb.join(",")}`).join("|");

/** Center of a `[minX, minY, minZ, maxX, maxY, maxZ]` box. */
export const aabbCenter = (a: readonly number[]): Vec3Tuple => [
  (a[0]! + a[3]!) / 2,
  (a[1]! + a[4]!) / 2,
  (a[2]! + a[5]!) / 2,
];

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

/** A translation-only instance matrix written into `out` at instance `i`. */
export function writeTranslation(out: Float32Array, i: number, x: number, y: number, z: number) {
  const o = i * 16;
  out[o] = 1;
  out[o + 5] = 1;
  out[o + 10] = 1;
  out[o + 12] = x;
  out[o + 13] = y;
  out[o + 14] = z;
  out[o + 15] = 1;
}

/** A uniform-scale + translation instance matrix written into `out` at instance `i`. */
export function writeScaleTranslation(
  out: Float32Array,
  i: number,
  s: number,
  x: number,
  y: number,
  z: number,
) {
  const o = i * 16;
  out[o] = s;
  out[o + 5] = s;
  out[o + 10] = s;
  out[o + 12] = x;
  out[o + 13] = y;
  out[o + 14] = z;
  out[o + 15] = 1;
}
