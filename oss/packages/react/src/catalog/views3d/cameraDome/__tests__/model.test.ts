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

  it("builds an RGBA equirect for the skydome", () => {
    const tex = domeEquirect([{ azimuth_bin: 1, elevation_bin: 1, count: 3 }], 4);
    expect(tex.rgba.length).toBe(tex.width * tex.height * 4);
  });
});
