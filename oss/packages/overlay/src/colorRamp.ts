/**
 * Maps an intensity from 0 (coldest) to 1 (hottest) to an RGB triple, each channel from 0 to 1.
 * `@uptimizr/heatmap` uses the same type and default ramp.
 */
export type ColorRamp = (t: number) => readonly [r: number, g: number, b: number];

const STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [0.0, 0.1, 0.9], // cold blue
  [0.0, 0.85, 1.0], // cyan
  [0.1, 0.9, 0.2], // green
  [1.0, 0.85, 0.0], // yellow
  [1.0, 0.15, 0.0], // red
  [1.0, 1.0, 1.0], // white-hot
];

/** Default ramp: blue, cyan, green, yellow, red, then white for the hottest spots. */
export function defaultColorRamp(t: number): readonly [number, number, number] {
  const scaled = (t > 0 ? Math.min(t, 1) : 0) * (STOPS.length - 1);
  const i = Math.min(Math.floor(scaled), STOPS.length - 2);
  const a = STOPS[i]!;
  const b = STOPS[i + 1]!;
  const f = scaled - i;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
