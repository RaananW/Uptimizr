import { describe, expect, it } from "vitest";

import type { SceneProxyMesh } from "../../../../api";
import {
  actorTracks,
  Bounds,
  cameraPose,
  coneTransform,
  declutterLabels,
  extractTracks,
  findActorPos,
  findCameraAt,
  GLOW_MS,
  labelMatches,
  markerSizing,
  movingActorFilter,
  orbitFraming,
  overlayAt,
  persistentMarks,
  ProxySet,
  quatYTo,
  TRAIL_MS,
  type InteractionRay,
  type ReplayEventLike,
} from "../model";

const ev = (type: string, ts: number, extra: Record<string, unknown> = {}): ReplayEventLike => ({
  type,
  ts,
  ...extra,
});

/** Rotate `v` by the unit quaternion `q` (x, y, z, w). */
function rotate(q: readonly number[], v: readonly number[]): number[] {
  const [x, y, z, w] = q as [number, number, number, number];
  const [vx, vy, vz] = v as [number, number, number];
  // t = 2 * (q.xyz × v); v' = v + w t + q.xyz × t
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

describe("extractTracks", () => {
  it("returns null when nothing is replayable", () => {
    expect(extractTracks([])).toBeNull();
    expect(extractTracks([ev("frame_perf", 1), ev("custom", 2)])).toBeNull();
  });

  it("sorts events and keeps camera samples, rays and actor tracks", () => {
    const tracks = extractTracks([
      ev("pointer_click", 300, { hitPoint: [1, 0, 1], hitMesh: "Door" }),
      ev("camera_sample", 100, { position: [0, 2, 0], direction: [0, 0, 1], fov: 1 }),
      ev("mesh_interaction", 400, { point: [2, 0, 2], mesh: "Box" }),
      ev("node_transform", 200, { nodeId: "npc", position: [5, 0, 5] }),
      ev("node_transform", 250, { nodeId: "npc", childPath: "arm", position: [5, 1, 5] }),
      ev("node_transform", 260, { nodeId: "npc", boneId: "b1", position: [9, 9, 9] }),
    ])!;
    expect(tracks.baseTs).toBe(100);
    expect(tracks.cameraSamples).toEqual([
      { at: 0, position: [0, 2, 0], direction: [0, 0, 1], fov: 1 },
    ]);
    // A click without its own ray starts at the latest camera; a pick always does.
    expect(tracks.rays).toEqual([
      { at: 200, type: "pointer_click", origin: [0, 2, 0], hit: [1, 0, 1], mesh: "Door" },
      { at: 300, type: "mesh_interaction", origin: [0, 2, 0], hit: [2, 0, 2], mesh: "Box" },
    ]);
    // Bone samples are skipped; a subtree child tracks under its own key.
    expect([...tracks.actorSamples.keys()]).toEqual(["npc", "npc/arm"]);
  });

  it("drops a pick that comes before any camera sample", () => {
    const tracks = extractTracks([
      ev("mesh_interaction", 1, { point: [0, 0, 0] }),
      ev("node_transform", 2, { nodeId: "a", position: [0, 0, 0] }),
    ])!;
    expect(tracks.rays).toEqual([]);
  });
});

describe("findCameraAt / findActorPos", () => {
  const samples = [
    { at: 0, position: [0, 0, 0] as [number, number, number] },
    { at: 100, position: [10, 0, 0] as [number, number, number] },
  ];

  it("returns the latest camera sample at the playhead", () => {
    const cams = samples.map((s) => ({ ...s, direction: [0, 0, 1] as [number, number, number] }));
    expect(findCameraAt(cams, -1)).toBeNull();
    expect(findCameraAt(cams, 99)!.at).toBe(0);
    expect(findCameraAt(cams, 100)!.at).toBe(100);
  });

  it("interpolates actor positions and hides them before the first sample", () => {
    expect(findActorPos(samples, -1)).toBeNull();
    expect(findActorPos(samples, 50)).toEqual([5, 0, 0]);
    expect(findActorPos(samples, 500)).toEqual([10, 0, 0]);
  });
});

describe("actorTracks", () => {
  it("drives each root by its bare track, else its richest child", () => {
    const s = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        at: i,
        position: [0, 0, 0] as [number, number, number],
      }));
    const tracks = actorTracks(
      new Map([
        ["hero", s(1)],
        ["hero/arm", s(5)],
        ["npc/leg", s(2)],
        ["npc/head", s(3)],
      ]),
    );
    expect(tracks.map((t) => [t.root, t.driveKey])).toEqual([
      ["hero", "hero"],
      ["npc", "npc/head"],
    ]);
  });
});

describe("movingActorFilter / ProxySet", () => {
  const proxy = (name: string, path?: string): SceneProxyMesh =>
    ({ name, ...(path ? { path } : {}), aabb: [0, 0, 0, 1, 1, 1] }) as SceneProxyMesh;

  it("skips moving actors by path suffix or leaf name", () => {
    const moving = movingActorFilter(["npc", "car/wheel"]);
    expect(moving(proxy("Body", "world/npc"))).toBe(true);
    expect(moving(proxy("wheel"))).toBe(true);
    expect(moving(proxy("Wall", "world/wall"))).toBe(false);
  });

  it("keeps one box per proxy key", () => {
    const set = new ProxySet(movingActorFilter(["npc"]));
    expect(set.add(proxy("Wall"))).toBe(true);
    expect(set.add(proxy("Wall"))).toBe(false);
    expect(set.add(proxy("npc"))).toBe(false);
    expect(set.meshes.map((m) => m.name)).toEqual(["Wall"]);
  });
});

describe("framing and sizing", () => {
  it("frames the bounds center with a minimum radius", () => {
    const bounds = new Bounds();
    bounds.grow([0, 0, 0]);
    bounds.grow([2, 2, 2]);
    const pose = orbitFraming(bounds);
    expect(pose.target).toEqual([1, 1, 1]);
    expect(pose.radius).toBe(8);
    // Viewed from where the home camera stood: (0, 12·cos 0.22, -12·sin 0.22).
    const home = [0, 12 * Math.cos(0.22), -12 * Math.sin(0.22)];
    const back = [
      Math.cos(pose.alpha) * Math.sin(pose.beta),
      Math.cos(pose.beta),
      Math.sin(pose.alpha) * Math.sin(pose.beta),
    ];
    const toHome = home.map((c, i) => c - pose.target[i]!);
    const len = Math.hypot(...toHome);
    back.forEach((c, i) => expect(c).toBeCloseTo(toHome[i]! / len));
    bounds.grow([100, 0, 0]);
    expect(orbitFraming(bounds).radius).toBeCloseTo(bounds.span * 1.3);
  });

  it("scales the camera marker and cone with the scene", () => {
    const small = markerSizing(1);
    const large = markerSizing(1000);
    expect(small.markerScale).toBeCloseTo(0.45 / 0.35);
    expect(small.coneReach).toBeCloseTo(1.44);
    expect(large.markerScale).toBeGreaterThan(small.markerScale);
    expect(large.coneReach).toBeCloseTo(160);
  });
});

describe("gaze cone", () => {
  it("rotates +Y onto any direction", () => {
    for (const d of [
      [0, 1, 0],
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, -1],
      [0.6, 0, 0.8],
    ] as [number, number, number][]) {
      const r = rotate(quatYTo(d), [0, 1, 0]);
      r.forEach((c, i) => expect(c).toBeCloseTo(d[i]!));
    }
  });

  it("puts the apex on the camera and the base `reach` along the gaze", () => {
    const pose = cameraPose(
      { at: 0, position: [1, 2, 3], direction: [0, 0, 2], fov: Math.PI / 2 },
      4,
    );
    expect(pose.tip).toEqual([1, 2, 7]);
    expect(pose.coneRadius).toBeCloseTo(4);
    const t = coneTransform(pose);
    // The unit cylinder's apex is local (0, 0.5, 0): scaled, rotated, translated.
    const apex = rotate(t.rotation, [0, 0.5 * t.scaling[1], 0]).map((c, i) => c + t.position[i]!);
    apex.forEach((c, i) => expect(c).toBeCloseTo(pose.position[i]!));
    t.scaling.forEach((c, i) => expect(c).toBeCloseTo([8, 4, 8][i]!));
  });
});

describe("overlayAt", () => {
  const rays: InteractionRay[] = [
    { at: 0, type: "pointer_click", origin: [0, 0, 0], hit: [1, 0, 0], mesh: "A" },
    { at: 1000, type: "mesh_interaction", origin: [0, 0, 0], hit: [2, 0, 0], mesh: "B" },
    { at: 5000, type: "pointer_click", origin: [0, 0, 0], hit: [3, 0, 0] },
  ];
  const at = (r: InteractionRay) => r.at;

  it("fades rays within the trail and glows the freshest one", () => {
    const frame = overlayAt(rays, 1200, new Set(), 1, at);
    expect(frame.rays).toHaveLength(2);
    expect(frame.hits).toHaveLength(6);
    expect(frame.rays[1]!.rgba[3]).toBeGreaterThan(frame.rays[0]!.rgba[3]);
    expect(frame.glow!.position).toEqual([2, 0, 0]);
    expect(frame.activeMesh).toBe("B");
    expect(frame.clickStarts).toEqual([0]);
  });

  it("drops expired and hidden rays", () => {
    const frame = overlayAt(rays, 1000 + TRAIL_MS + 1, new Set(["mesh_interaction"]), 1, at);
    expect(frame.rays).toEqual([]);
    expect(frame.glow).toBeNull();
    expect(frame.activeMesh).toBeNull();
    // A click that has played still counts, even once it faded.
    expect(frame.clickStarts).toEqual([0]);
  });

  it("stops glowing after the glow window", () => {
    expect(overlayAt(rays, GLOW_MS + 1, new Set(), 1, at).glow).toBeNull();
  });

  it("marks every visible hit persistently", () => {
    expect(persistentMarks(rays, new Set(), 1)).toHaveLength(9);
    expect(persistentMarks(rays, new Set(["pointer_click"]), 1)).toHaveLength(3);
  });
});

describe("labels", () => {
  it("matches the highlighted mesh by name, leaf or path suffix", () => {
    expect(labelMatches(null, "A")).toBe(false);
    expect(labelMatches("A", "A")).toBe(true);
    expect(labelMatches("root/A", "A")).toBe(true);
    expect(labelMatches("A", "world/A")).toBe(true);
    expect(labelMatches("A", "B")).toBe(false);
  });

  it("stacks overlapping labels, highlighted first", () => {
    const base = { w: 40, h: 10, liftPct: 100 };
    const nudges = declutterLabels([
      { ...base, x: 0, y: 0, highlighted: false },
      { ...base, x: 0, y: 0, highlighted: true },
      { ...base, x: 500, y: 0, highlighted: false },
    ]);
    // The highlighted label keeps its anchor; the other moves below it.
    expect(nudges[1]).toBe(0);
    expect(nudges[0]).toBe(11);
    expect(nudges[2]).toBe(0);
  });
});
