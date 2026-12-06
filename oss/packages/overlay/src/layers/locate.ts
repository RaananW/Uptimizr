import type { OverlayPoint, SceneProjector } from "../types.js";

/** Resolves a world or screen point to CSS pixels; `null` when it is not visible. */
export function locate(
  point: OverlayPoint,
  projector: SceneProjector,
): { x: number; y: number } | null {
  if (point.length === 3) return projector.project(point);
  const { clientWidth, clientHeight } = projector.canvas;
  return { x: point[0] * clientWidth, y: point[1] * clientHeight };
}
