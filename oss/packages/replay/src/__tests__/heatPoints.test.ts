import { describe, expect, it } from "vitest";
import { createHeatPoints } from "../overlay/heatPoints.js";

type Point = [number, number, number];

/** A repeatable spread of points on the floor of a 10 x 10 room. */
const room = (count: number): Point[] =>
  Array.from({ length: count }, (_, i) => [(i * 0.618034 * 10) % 10, 0, (i * 0.414214 * 10) % 10]);

function collect(limit: number, input: Point[]): { point: Point; weight: number }[] {
  const points = createHeatPoints(limit);
  for (const point of input) points.add(point);
  const out: { point: Point; weight: number }[] = [];
  points.forEach((point, weight) => out.push({ point: [...point], weight }));
  return out;
}

const total = (points: { weight: number }[]): number =>
  points.reduce((sum, p) => sum + p.weight, 0);

describe("createHeatPoints", () => {
  it("keeps every position apart up to the limit, and adds up repeats", () => {
    expect(
      collect(3, [
        [1, 2, 3],
        [1, 2, 3.001],
        [1, 2, 3],
        [0, 0, 0],
      ]),
    ).toEqual([
      { point: [1, 2, 3], weight: 2 },
      { point: [1, 2, 3.001], weight: 1 },
      { point: [0, 0, 0], weight: 1 },
    ]);
  });

  it("merges neighbors beyond it without losing weight or moving them far", () => {
    const input = room(20_000);
    const merged = collect(2000, input);
    expect(merged.length).toBeLessThanOrEqual(2000);
    expect(merged.length).toBeGreaterThan(500);
    expect(total(merged)).toBe(20_000);
    // A sample, because comparing all of them takes seconds on a busy machine.
    const distances = input
      .filter((_, i) => i % 20 === 0)
      .map((p) =>
        Math.min(...merged.map(({ point }) => Math.hypot(p[0] - point[0], p[2] - point[2]))),
      );
    expect(Math.max(...distances)).toBeLessThan(0.5);
  });

  it("is not thrown off by one far-away hit", () => {
    const merged = collect(2000, [[0, 90_000, 0], ...room(20_000)]);
    expect(merged.length).toBeGreaterThan(500);
    expect(total(merged)).toBe(20_001);
  });

  it("gives the same result after clear()", () => {
    const points = createHeatPoints(50);
    const run = (count: number): string => {
      for (const point of room(count)) points.add(point);
      const out: unknown[] = [];
      points.forEach((point, weight) => out.push([...point, weight]));
      points.clear();
      return JSON.stringify(out);
    };
    const first = run(300);
    run(1000);
    expect(run(300)).toBe(first);
  });

  it("survives positions that are no use", () => {
    const broken: Point[] = Array.from({ length: 20 }, (_, i) => [NaN, i, Infinity]);
    expect(total(collect(5, [...broken, ...room(20)]))).toBe(40);
    expect(
      total(
        collect(
          2,
          [0, 1, 2].map((i): Point => [i * Number.MIN_VALUE, 0, 0]),
        ),
      ),
    ).toBe(3);
  });
});
