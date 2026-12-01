import { describe, expect, it } from "vitest";
import { pointAt, rayAabb, raySphere, type PickRay } from "../rayPick";

const alongZ: PickRay = { origin: [0, 0, -10], direction: [0, 0, 1] };

describe("raySphere", () => {
  it("hits the near side of a sphere ahead", () => {
    expect(raySphere(alongZ, 0, 0, 0, 1)).toBeCloseTo(9);
  });

  it("misses a sphere off the ray", () => {
    expect(raySphere(alongZ, 3, 0, 0, 1)).toBeNull();
  });

  it("ignores a sphere behind the origin", () => {
    expect(raySphere(alongZ, 0, 0, -20, 1)).toBeNull();
  });

  it("hits the far side from inside", () => {
    const inside: PickRay = { origin: [0, 0, 0], direction: [0, 0, 1] };
    expect(raySphere(inside, 0, 0, 0, 2)).toBeCloseTo(2);
  });
});

describe("rayAabb", () => {
  const box = [-1, -1, -1, 1, 1, 1];

  it("hits the near face of a box ahead", () => {
    expect(rayAabb(alongZ, box)).toBeCloseTo(9);
  });

  it("misses a box off the ray", () => {
    expect(rayAabb(alongZ, [2, 2, -1, 3, 3, 1])).toBeNull();
  });

  it("handles an axis-parallel ray outside the slab", () => {
    expect(rayAabb({ origin: [5, 0, -10], direction: [0, 0, 1] }, box)).toBeNull();
  });

  it("hits the far face from inside", () => {
    expect(rayAabb({ origin: [0, 0, 0], direction: [1, 0, 0] }, box)).toBeCloseTo(1);
  });

  it("ignores a box behind the origin", () => {
    expect(rayAabb({ origin: [0, 0, 10], direction: [0, 0, 1] }, box)).toBeNull();
  });
});

describe("pointAt", () => {
  it("walks the ray", () => {
    expect(pointAt(alongZ, 4)).toEqual([0, 0, -6]);
  });
});
