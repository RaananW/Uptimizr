// Engine-agnostic CPU ray picking against panel data.
//
// The 3D panels draw simple, data-derived shapes: markers at known centers and
// boxes at known AABBs. Picking those analytically, against the panel's own data
// rather than through the engine, keeps hover and double-click focus synchronous
// and identical on both render backends. That matters for Babylon Lite, whose
// only mesh picker is an async GPU readback that a software WebGPU adapter may
// not support.

/** A world-space ray: origin plus a unit direction. */
export interface PickRay {
  origin: readonly [number, number, number];
  direction: readonly [number, number, number];
}

/**
 * Distance along `ray` to the first hit with a sphere, or `null` on a miss. A
 * ray starting inside the sphere hits its far side.
 */
export function raySphere(
  ray: PickRay,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
): number | null {
  const [ox, oy, oz] = ray.origin;
  const [dx, dy, dz] = ray.direction;
  const lx = ox - cx;
  const ly = oy - cy;
  const lz = oz - cz;
  const b = lx * dx + ly * dy + lz * dz;
  const c = lx * lx + ly * ly + lz * lz - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const t0 = -b - sq;
  if (t0 >= 0) return t0;
  const t1 = -b + sq;
  return t1 >= 0 ? t1 : null;
}

/**
 * Distance along `ray` to the first hit with an axis-aligned box given as
 * `[minX, minY, minZ, maxX, maxY, maxZ]`, or `null` on a miss. A ray starting
 * inside the box hits its far face, like picking a box mesh from inside.
 */
export function rayAabb(ray: PickRay, aabb: readonly number[]): number | null {
  let tmin = -Infinity;
  let tmax = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const o = ray.origin[axis]!;
    const d = ray.direction[axis]!;
    const lo = aabb[axis]!;
    const hi = aabb[axis + 3]!;
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return null;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmin >= 0) return tmin;
  return tmax >= 0 ? tmax : null;
}

/** The nearest pick across every candidate set, or `null` when nothing was hit. */
export interface RayHit<K extends string> {
  /** Which candidate set was hit (e.g. `"voxel"` or `"proxy"`). */
  kind: K;
  /** Index within that set. */
  index: number;
  /** Distance along the ray. */
  t: number;
  /** World-space hit point. */
  point: [number, number, number];
}

/** World-space point at distance `t` along `ray`. */
export function pointAt(ray: PickRay, t: number): [number, number, number] {
  return [
    ray.origin[0] + ray.direction[0] * t,
    ray.origin[1] + ray.direction[1] * t,
    ray.origin[2] + ray.direction[2] * t,
  ];
}
