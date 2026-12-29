import { describe, expect, it } from "vitest";

import type { FlowLink, SceneProxyMesh } from "../../../../api";
import type { TwoStageGraph } from "../../../lib/flowGraph";
import { aggregateContent, ALL, frameAggregate, sourceKey, twoStageContent } from "../model";

const links: FlowLink[] = [
  { azimuth_bin: 0, elevation_bin: 1, mesh: "door", count: 6 },
  { azimuth_bin: 2, elevation_bin: 1, mesh: "door", count: 2 },
  { azimuth_bin: 2, elevation_bin: 1, mesh: "lamp", count: 3 },
];
const proxies: SceneProxyMesh[] = [{ name: "door", aabb: [3, 0, -1, 5, 2, 1] }];
const meshCounts: [string, number][] = [
  ["door", 8],
  ["lamp", 3],
];

describe("flow model — aggregate", () => {
  const framing = frameAggregate(proxies, meshCounts);
  const base = {
    links,
    proxies,
    meshCounts,
    gridSize: 4,
    sourceFocus: ALL,
    meshFocus: ALL,
    selectedStandpoint: null,
  };

  it("frames on the mesh targets and scales up for large scenes", () => {
    expect(framing.sizeScale).toBeGreaterThanOrEqual(1);
    expect(framing.home.radius).toBeCloseTo(((framing.sourceRadius - 1) / 0.75) * 3.4);
  });

  it("draws one node per source and target, and one tube per link", () => {
    const content = aggregateContent(framing, base);
    expect(content.tubes).toHaveLength(3);
    // Two direction sources (unlabelled) + two mesh targets (labelled).
    expect(content.nodes.filter((n) => n.label === null)).toHaveLength(2);
    expect(content.nodes.filter((n) => n.label !== null).map((n) => n.label)).toEqual([
      "door",
      "lamp",
    ]);
    // The door target sits at its proxy's center.
    expect(content.nodes.find((n) => n.label === "door")?.pos).toEqual([4, 1, 0]);
    // Each tube runs from its source to its target.
    const door = content.tubes[0]!;
    expect(door.path.at(-1)).toEqual([4, 1, 0]);
  });

  it("dims everything outside the focus", () => {
    const content = aggregateContent(framing, { ...base, meshFocus: "lamp" });
    expect(content.tubes.find((t) => t.label === "door")?.alpha).toBeCloseTo(0.08);
    expect(content.nodes.find((n) => n.label === "door")?.alpha).toBeCloseTo(0.22);
    expect(content.nodes.find((n) => n.label === "lamp")?.alpha).toBe(1);
  });

  it("pins the selected standpoint with a stem to the flow's center height", () => {
    const content = aggregateContent(framing, {
      ...base,
      selectedStandpoint: { key: "sp", voxel: [0, 0, 0], count: 1, origin: [1, 3, 2] },
    });
    expect(content.stems).toEqual([
      { from: [1, 3, 2], to: [1, framing.center[1], 2], rgb: [0.95, 0.45, 0.95] },
    ]);
  });
});

describe("flow model — two-stage", () => {
  const graph: TwoStageGraph = {
    standpoints: [
      { id: "sp", kind: "standpoint", pos: [-2, 0, 0], count: 4, label: "SP", isOther: false },
    ],
    gazes: [{ id: "g", kind: "gaze", pos: [0, 0, 0], count: 4, label: "G", isOther: false }],
    meshes: [{ id: "m", kind: "mesh", pos: [2, 0, 0], count: 4, label: "Door", isOther: false }],
    ribbons: [
      { standpointId: "sp", gazeId: "g", meshId: "m", azimuthBin: 1, elevationBin: 1, count: 4 },
    ],
    maxCount: 4,
  };

  it("draws every node and one tube through all three columns", () => {
    const content = twoStageContent(graph, { standpoint: ALL, source: ALL, mesh: ALL });
    expect(content.nodes.map((n) => n.label)).toEqual(["SP", "G", "Door"]);
    expect(content.tubes).toHaveLength(1);
    const path = content.tubes[0]!.path;
    expect(path[0]).toEqual([-2, 0, 0]);
    expect(path.at(-1)).toEqual([2, 0, 0]);
    expect(content.tubes[0]!.label).toBe("Door");
  });

  it("fades a ribbon outside the focus", () => {
    const content = twoStageContent(graph, {
      standpoint: ALL,
      source: sourceKey(0, 0),
      mesh: ALL,
    });
    expect(content.tubes[0]!.alpha).toBeCloseTo(0.06);
    expect(content.nodes[0]!.alpha).toBeCloseTo(0.2);
  });
});
