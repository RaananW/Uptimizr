import type { Vector3 } from "@babylonjs/core";
import { toCanonicalPosition } from "@uptimizr/sdk-core";
import type { CoordinateHandedness } from "@uptimizr/schema";

/**
 * Handedness of a Babylon scene's world frame. Callers read it for every sample instead
 * of once at start, because an app may set `useRightHandedSystem` after tracking started.
 */
export function sceneHandedness(scene: object | null | undefined): CoordinateHandedness {
  return (scene as { useRightHandedSystem?: boolean } | null | undefined)?.useRightHandedSystem ===
    true
    ? "right"
    : "left";
}

/** Convert a Babylon `Vector3` (or any `{x,y,z}`) into a plain `[x, y, z]` tuple. */
export function toVec3(v: Vector3 | { x: number; y: number; z: number }): [number, number, number] {
  return [v.x, v.y, v.z];
}

/**
 * Convert a world-space position or direction from the scene's frame into a canonical
 * `[x, y, z]` tuple (ADR 0018). A left-handed scene is already canonical.
 */
export function toWorldVec3(
  v: { x: number; y: number; z: number },
  handedness: CoordinateHandedness,
): [number, number, number] {
  return toCanonicalPosition(toVec3(v), handedness);
}

/** Convert a Babylon `Vector2` (or any `{x,y}`) into a plain `[x, y]` tuple. */
export function toVec2(v: { x: number; y: number }): [number, number] {
  return [v.x, v.y];
}

/**
 * Convert a Babylon `Quaternion` (or any `{x,y,z,w}`) into a plain `[x, y, z, w]`
 * tuple, in the scene's own frame.
 */
export function toQuat(q: {
  x: number;
  y: number;
  z: number;
  w: number;
}): [number, number, number, number] {
  return [q.x, q.y, q.z, q.w];
}

/** Clamp a value into the `[0, 1]` range (for normalized screen coordinates). */
export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}
