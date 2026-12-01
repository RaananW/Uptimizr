import { describe, expect, it } from "vitest";

import { divergenceLayers, frameDivergence, markerBaseSize } from "../model";

const gaze = [
  { vx: 0, vy: 0, vz: 0, count: 10 },
  { vx: 1, vy: 0, vz: 0, count: 5 },
];
const clicks = [
  { vx: 1, vy: 0, vz: 0, count: 8 },
  { vx: 2, vy: 0, vz: 0, count: 2 },
];

describe("divergence model", () => {
  it("frames both grids, or the proxies when there are none", () => {
    expect(frameDivergence(gaze, clicks, [], 1).center[0]).toBeCloseTo((0.5 + 1.5 + 1.5 + 2.5) / 4);
    const proxyOnly = frameDivergence([], [], [{ name: "a", aabb: [0, 0, 0, 2, 2, 2] }], 1);
    expect(proxyOnly.center).toEqual([1, 1, 1]);
    expect(proxyOnly.radius).toBe(4);
  });

  it("draws one layer per grid in overlay mode and one in the single modes", () => {
    expect(divergenceLayers("overlay", gaze, clicks, 1, 1).map((l) => l.label)).toEqual([
      "Gaze",
      "Click",
    ]);
    expect(divergenceLayers("gaze", gaze, clicks, 1, 1).map((l) => l.label)).toEqual(["Gaze"]);
    expect(divergenceLayers("click", [], clicks, 1, 1).map((l) => l.label)).toEqual(["Click"]);
  });

  it("splits cells by the dominant signal after normalizing each grid", () => {
    const [warm, cool] = divergenceLayers("divergence", gaze, clicks, 1, 1);
    // Cell 0: gaze only → gaze-heavy. Cell 1: click 1.0 vs gaze 0.5 → click-heavy.
    // Cell 2: click only → click-heavy.
    expect(warm?.label).toBe("Click-heavy");
    expect(warm?.count).toBe(2);
    expect(cool?.label).toBe("Gaze-heavy");
    expect(cool?.count).toBe(1);
  });

  it("records each marker's world center and radius for picking", () => {
    const [layer] = divergenceLayers("gaze", gaze, [], 2, 1);
    expect([...layer!.centers.slice(0, 3)]).toEqual([1, 1, 1]);
    // The busiest cell is drawn at full fit scale.
    expect(layer!.radii[0]).toBeCloseTo(markerBaseSize(2) / 2);
  });
});
