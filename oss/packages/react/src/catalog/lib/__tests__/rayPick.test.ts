import { describe, expect, it } from "vitest";
import {
  NearestHit,
  pickProxies,
  pointAt,
  rayAabb,
  raySegment,
  raySphere,
  type PickRay,
} from "../rayPick";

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

describe("NearestHit", () => {
  it("keeps the closest candidate and lets an unlabelled one occlude", () => {
    const ray = alongZ;
    const nearest = new NearestHit();
    pickProxies(
      ray,
      [
        { name: "far", aabb: [-1, -1, 4, 1, 1, 6] },
        { name: "near", aabb: [-1, -1, -1, 1, 1, 1] },
        { name: "off", aabb: [5, 5, 5, 6, 6, 6] },
      ],
      nearest,
    );
    expect(nearest.hit).toBe(true);
    expect(nearest.label).toBe("near");
    nearest.consider(2, null);
    expect(nearest.label).toBeNull();
    expect(nearest.t).toBe(2);
  });

  it("reports a miss", () => {
    expect(new NearestHit().hit).toBe(false);
  });
});

describe("raySegment", () => {
  it("hits a segment the ray passes within the radius of", () => {
    // Segment along x at z = 0, offset 0.05 in y from the ray's path.
    const t = raySegment(alongZ, [-1, 0.05, 0], [1, 0.05, 0], 0.1);
    expect(t).toBeCloseTo(10);
  });

  it("misses when the ray passes farther than the radius", () => {
    expect(raySegment(alongZ, [-1, 0.5, 0], [1, 0.5, 0], 0.1)).toBeNull();
  });

  it("clamps to the segment's ends", () => {
    // The infinite line would pass through the ray; the segment stops short of it.
    expect(raySegment(alongZ, [2, 0, 0], [3, 0, 0], 0.1)).toBeNull();
  });
});
