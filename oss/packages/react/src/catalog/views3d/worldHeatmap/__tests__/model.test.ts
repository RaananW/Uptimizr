import { describe, expect, it } from "vitest";
import type { SceneProxyMesh, WorldHeatmapBin } from "../../../../api";
import {
  applyMarkerZoom,
  buildProxyMatrices,
  buildVoxelBuffers,
  frameHeatmap,
  markerFitScale,
  markerZoom,
  proxySignature,
} from "../model";

const bin = (vx: number, vy: number, vz: number, count: number) =>
  ({ vx, vy, vz, count }) as WorldHeatmapBin;
const proxy = (name: string, aabb: number[]) => ({ name, aabb }) as unknown as SceneProxyMesh;

describe("frameHeatmap", () => {
  it("centers on the voxel centers", () => {
    const f = frameHeatmap([bin(0, 0, 0, 1), bin(2, 0, 0, 1)], [], 1);
    expect(f.center).toEqual([1.5, 0.5, 0.5]);
    expect(f.radius).toBe(4); // floored to four cells
  });

  it("falls back to proxy centers when there are no voxels", () => {
    const f = frameHeatmap(
      [],
      [proxy("a", [0, 0, 0, 2, 2, 2]), proxy("b", [10, 0, 0, 12, 2, 2])],
      1,
    );
    expect(f.center).toEqual([6, 1, 1]);
    expect(f.radius).toBe(5);
  });

  it("stays finite with no data at all", () => {
    expect(frameHeatmap([], [], 1).center).toEqual([0, 0, 0]);
  });
});

describe("buildVoxelBuffers", () => {
  it("writes scale + translation matrices and heat colors", () => {
    const b = buildVoxelBuffers([bin(0, 0, 0, 1), bin(1, 2, 3, 100)], 2, 1);
    expect(b.count).toBe(2);
    const m = Array.from(b.matrices.subarray(16, 32));
    expect(m[12]).toBe(3); // (1 + 0.5) * 2
    expect(m[13]).toBe(5);
    expect(m[14]).toBe(7);
    expect(m[15]).toBe(1);
    expect(m[0]).toBe(m[5]);
    expect(m[5]).toBe(m[10]);
    // Hotter voxel is bigger, and both stay within 50–100% of the fit scale.
    expect(b.baseScales[1]).toBeGreaterThan(b.baseScales[0]!);
    expect(b.baseScales[0]).toBeGreaterThanOrEqual(0.5);
    expect(b.baseScales[1]).toBeLessThanOrEqual(1);
    expect(Array.from(b.centers.subarray(3, 6))).toEqual([3, 5, 7]);
    expect(b.colors[7]).toBe(1); // opaque
  });

  it("is empty for no voxels", () => {
    expect(buildVoxelBuffers([], 1, 1).count).toBe(0);
  });
});

describe("applyMarkerZoom", () => {
  it("rewrites only the scale diagonal", () => {
    const b = buildVoxelBuffers([bin(1, 1, 1, 1)], 1, 1);
    const s = b.baseScales[0]!;
    applyMarkerZoom(b, 2);
    expect(b.matrices[0]).toBeCloseTo(s * 2);
    expect(b.matrices[10]).toBeCloseTo(s * 2);
    expect(b.matrices[12]).toBe(1.5);
  });
});

describe("marker sizing", () => {
  it("scales with the scene, floored to a quarter voxel", () => {
    expect(markerFitScale({ center: [0, 0, 0], radius: 1000 }, 1)).toBeCloseTo(20 / 0.9);
    expect(markerFitScale({ center: [0, 0, 0], radius: 1 }, 1)).toBeCloseTo(0.25 / 0.9);
  });

  it("clamps the zoom factor", () => {
    expect(markerZoom(1, 10)).toBe(0.6);
    expect(markerZoom(1000, 10)).toBe(8);
    expect(markerZoom(20, 10)).toBe(2);
  });
});

describe("proxies", () => {
  it("builds one unit-box matrix per AABB", () => {
    const m = buildProxyMatrices([proxy("a", [0, 0, 0, 2, 4, 6])]);
    expect([m[0], m[5], m[10], m[12], m[13], m[14], m[15]]).toEqual([2, 4, 6, 1, 2, 3, 1]);
  });

  it("signs the geometry so unchanged proxies are not rebuilt", () => {
    const a = [proxy("a", [0, 0, 0, 1, 1, 1])];
    expect(proxySignature(a)).toBe(proxySignature([proxy("a", [0, 0, 0, 1, 1, 1])]));
    expect(proxySignature(a)).not.toBe(proxySignature([proxy("a", [0, 0, 0, 1, 1, 2])]));
  });
});
