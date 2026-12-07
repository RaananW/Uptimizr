export { defaultColorRamp, type ColorRamp } from "@uptimizr/overlay";

/** Clamp a number into the inclusive `[0, 1]` range. */
export function clamp01(t: number): number {
  if (Number.isNaN(t)) return 0;
  if (t < 0) return 0;
  if (t > 1) return 1;
  return t;
}
