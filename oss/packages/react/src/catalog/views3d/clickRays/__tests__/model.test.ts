import { describe, expect, it } from "vitest";

import type { ClickRay } from "../../../../api";
import { ALL, eyeCenters, frameRays, gateRays, meshRose, rayLines, voxelKey } from "../model";

const ray = (
  camVoxel: [number, number, number],
  origin: [number, number, number],
  hit: [number, number, number],
  mesh: string,
  count: number,
): ClickRay => ({ camVoxel, origin, hitVoxel: [0, 0, 0], hit, mesh, count });

const rays: ClickRay[] = [
  ray([0, 1, 0], [0.5, 1.5, 0.5], [4, 1, 0], "door", 4),
  ray([0, 1, 0], [0.5, 1.5, 0.5], [0, 1, 4], "lamp", 2),
  ray([2, 1, 0], [2.5, 1.5, 0.5], [4, 1, 0], "door", 1),
];

describe("click rays model", () => {
  it("frames the centroid of every ray end", () => {
    const { center, radius } = frameRays(rays, 1);
    expect(center[0]).toBeCloseTo((0.5 + 4 + 0.5 + 0 + 2.5 + 4) / 6);
    expect(radius).toBeGreaterThanOrEqual(4);
  });

  it("gates rays to one camera voxel", () => {
    expect(gateRays(rays, ALL)).toHaveLength(3);
    expect(gateRays(rays, voxelKey([2, 1, 0]))).toEqual([rays[2]]);
  });

  it("shades ray lines by click volume", () => {
    const lines = rayLines(rays);
    expect(lines.count).toBe(3);
    expect([...lines.points.slice(0, 6)]).toEqual([0.5, 1.5, 0.5, 4, 1, 0]);
    // The busiest ray is opaque, the quietest is the most transparent.
    expect(lines.colors[3]).toBeCloseTo(1);
    expect(lines.colors[2 * 8 + 3]).toBeCloseTo(0.35 + 0.65 * 0.25);
  });

  it("places one eye per distinct camera voxel", () => {
    expect(eyeCenters(rays, 2)).toEqual([
      [1, 3, 1],
      [5, 3, 1],
    ]);
  });

  it("builds a rose at the proxy center pointing back at the viewers", () => {
    const rose = meshRose(rays, "door", [{ name: "door", aabb: [3, 0, -1, 5, 2, 1] }], 2);
    expect(rose?.centroid).toEqual([4, 1, 0]);
    expect(rose?.spokes.count).toBe(2);
    // The busiest spoke reaches the full radius, toward its origin (-x).
    const p = rose!.spokes.points;
    expect(Math.hypot(p[3]! - 4, p[4]! - 1, p[5]! - 0)).toBeCloseTo(2);
    expect(p[3]).toBeLessThan(4);
    expect(meshRose(rays, "missing", [], 2)).toBeNull();
  });
});
