import { describe, expect, it } from "vitest";

import { wireframeSegments } from "../wireframe";

/** A unit cube with split normals: 24 vertices (4 per face), 12 triangles. */
function splitCube(): { positions: number[]; indices: number[] } {
  const faces: [number, number, number][][] = [
    [
      [-1, -1, 1],
      [1, -1, 1],
      [1, 1, 1],
      [-1, 1, 1],
    ],
    [
      [1, -1, -1],
      [-1, -1, -1],
      [-1, 1, -1],
      [1, 1, -1],
    ],
    [
      [1, -1, 1],
      [1, -1, -1],
      [1, 1, -1],
      [1, 1, 1],
    ],
    [
      [-1, -1, -1],
      [-1, -1, 1],
      [-1, 1, 1],
      [-1, 1, -1],
    ],
    [
      [-1, 1, 1],
      [1, 1, 1],
      [1, 1, -1],
      [-1, 1, -1],
    ],
    [
      [-1, -1, -1],
      [1, -1, -1],
      [1, -1, 1],
      [-1, -1, 1],
    ],
  ];
  const positions: number[] = [];
  const indices: number[] = [];
  faces.forEach((quad, f) => {
    for (const [x, y, z] of quad) positions.push(x * 0.5, y * 0.5, z * 0.5);
    const o = f * 4;
    indices.push(o, o + 1, o + 2, o, o + 2, o + 3);
  });
  return { positions, indices };
}

const segmentCount = (s: Float32Array) => s.length / 6;

describe("wireframeSegments", () => {
  it("draws a split-normal cube as its 12 edges", () => {
    const { positions, indices } = splitCube();
    const segments = wireframeSegments(positions, indices);
    expect(segmentCount(segments)).toBe(12);
    // Every edge runs along one axis and has length 1.
    for (let i = 0; i < segments.length; i += 6) {
      const d = [0, 1, 2].map((k) => Math.abs(segments[i + 3 + k]! - segments[i + k]!));
      expect(d.filter((v) => v > 1e-6)).toHaveLength(1);
      expect(Math.max(...d)).toBeCloseTo(1);
    }
  });

  it("keeps the face diagonals for core's triangle wireframe", () => {
    const { positions, indices } = splitCube();
    expect(segmentCount(wireframeSegments(positions, indices, { keepCoplanarEdges: true }))).toBe(
      18,
    );
  });

  it("draws a lone triangle's three edges", () => {
    expect(segmentCount(wireframeSegments([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]))).toBe(3);
  });

  it("keeps a fold between two non-coplanar triangles", () => {
    // Two triangles sharing the edge (0,0,0)-(1,0,0), bent 90°.
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
    expect(segmentCount(wireframeSegments(positions, [0, 1, 2, 1, 0, 3]))).toBe(5);
    // Flattened into one plane, the shared edge becomes an inner diagonal.
    const flat = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, -1, 0];
    expect(segmentCount(wireframeSegments(flat, [0, 1, 2, 1, 0, 3]))).toBe(4);
  });

  it("skips degenerate triangles", () => {
    expect(wireframeSegments([0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2])).toHaveLength(0);
  });
});
