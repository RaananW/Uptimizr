import { CreateSphereVertexData } from "@babylonjs/core/Meshes/Builders/sphereBuilder.js";
import { createSphereData } from "@babylonjs/lite";
import { describe, expect, it } from "vitest";

import { binDirection, domeEquirect, domeMarkers, horizonPoints } from "../model";

describe("dome model", () => {
  it("maps a bin to the unit look-direction at its center", () => {
    // 4×4 grid: azimuth bin 2 starts at 0 rad, elevation bin 2 at the horizon.
    const [x, y, z] = binDirection({ azimuth_bin: 2, elevation_bin: 2, count: 1 }, 4);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1);
    expect(y).toBeGreaterThan(0);
    expect(x).toBeGreaterThan(0);
  });

  it("sizes and labels one marker per bin, its box centered on the direction", () => {
    const markers = domeMarkers(
      [
        { azimuth_bin: 0, elevation_bin: 1, count: 10 },
        { azimuth_bin: 3, elevation_bin: 2, count: 5 },
      ],
      4,
    );
    expect(markers.count).toBe(2);
    expect(markers.labels).toEqual(["dir (0, 1) · 10", "dir (3, 2) · 5"]);
    // The busiest bin gets the largest marker.
    expect(markers.matrices[0]).toBeCloseTo(0.15);
    expect(markers.matrices[16]).toBeCloseTo(0.09);
    const box = markers.boxes[0]!;
    const center = binDirection({ azimuth_bin: 0, elevation_bin: 1, count: 10 }, 4);
    expect((box[0]! + box[3]!) / 2).toBeCloseTo(center[0]);
    expect(box[3]! - box[0]!).toBeCloseTo(0.15);
  });

  it("closes the horizon ring", () => {
    const ring = horizonPoints(8);
    expect(ring).toHaveLength(9);
    expect(ring[8]![0]).toBeCloseTo(ring[0]![0]);
  });

  const sphere = { diameter: 2, segments: 48 };
  it.each([
    ["Babylon core", CreateSphereVertexData(sphere)],
    ["Babylon Lite", createSphereData(sphere)],
  ])("puts the skydome's heat where the marker is on the sphere of %s", (_, data) => {
    const positions = data.positions!;
    const uvs = data.uvs!;
    // Off every axis, so that a mirrored or turned texture misses it.
    const bin = { azimuth_bin: 9, elevation_bin: 9, count: 3 };
    const [x, y, z] = binDirection(bin, 16);
    const { width, height, rgba } = domeEquirect([bin], 16);

    let hottest = { alpha: -1, towards: 0 };
    for (let i = 0; i < positions.length / 3; i++) {
      const column = Math.floor(uvs[i * 2]! * width) % width;
      const row = Math.min(height - 1, Math.floor(uvs[i * 2 + 1]! * height));
      const alpha = rgba[(row * width + column) * 4 + 3]!;
      const towards = positions[i * 3]! * x + positions[i * 3 + 1]! * y + positions[i * 3 + 2]! * z;
      if (alpha > hottest.alpha) hottest = { alpha, towards };
    }
    expect(hottest.alpha).toBeGreaterThan(200);
    expect(hottest.towards).toBeGreaterThan(0.99);
  });
});
