import { createArcRotateCamera, createFreeCamera, createTransformNode } from "@babylonjs/lite";
import type { Camera, SceneContext } from "@babylonjs/lite";
import type { AnyEvent, CoordinateHandedness, Quat, Vec3 } from "@uptimizr/schema";
import {
  createAggregator,
  fromCanonicalAabb,
  fromCanonicalPosition,
  fromCanonicalQuat,
  type AggregatorConfig,
  type CollectorContext,
  type EventInput,
  type Snapshot,
} from "@uptimizr/sdk-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liteCollector } from "../collector.js";
import { readConnector } from "../connector.js";
import { liteHandedness } from "../handedness.js";
import { scanSceneProxy } from "../proxy.js";

/**
 * Runs twice, with Lite's left-handed and with its right-handed build (see `vitest.config.ts`). One
 * physical scene is described in canonical coordinates and built in the engine's own frame. Whatever
 * the connector sends must be the same for both.
 */
const BUILD = (process.env.LITE_HANDEDNESS ?? "left") as CoordinateHandedness;

const EYE: Vec3 = [2, 3, -6];
const TARGET: Vec3 = [1.2, 0.6, 2];
const HIT: Vec3 = [1, 0.5, 1.5];
const CRATE: Vec3 = [1, 0.5, 2];
const TURN: Quat = [0.1, 0.5, -0.3, Math.sqrt(1 - 0.35)];
const BOX = [0.5, 0, 1.5, 1.5, 1, 2.5] as const;

const own = (point: Vec3): Vec3 => fromCanonicalPosition(point, BUILD) as Vec3;
const xyz = (point: Vec3) => {
  const [x, y, z] = own(point);
  return { x, y, z };
};
const near = (values: readonly number[]) => values.map((value) => expect.closeTo(value, 4));
const direction = TARGET.map((value, i) => value - EYE[i]!);
const LOOKS = near(direction.map((value) => value / Math.hypot(...direction)));

function orbitCamera(eye: Vec3, target: Vec3) {
  const [x, y, z] = own(eye).map((value, i) => value - own(target)[i]!) as Vec3;
  const radius = Math.hypot(x, y, z);
  return createArcRotateCamera(Math.atan2(z, x), Math.acos(y / radius), radius, xyz(target));
}

function record(camera: Camera, meshes: unknown[] = []) {
  const events: EventInput[] = [];
  const listeners: Array<[type: string, listener: (event: unknown) => void]> = [];
  let now = 1000;
  let frame = (_deltaMs: number): void => {};
  const canvas = {
    width: 800,
    height: 400,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.push([type, listener]);
    },
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
  };
  const crate = createTransformNode("crate", ...own(CRATE));
  crate.rotationQuaternion.set(...fromCanonicalQuat(TURN, BUILD));
  crate.scaling.set(1, 2, 1.5);

  const handle = liteCollector({
    scene: { meshes } as unknown as SceneContext,
    camera,
    canvas: canvas as unknown as HTMLCanvasElement,
    picker: { pick: async () => ({ point: own(HIT), mesh: "crate" }), dispose: () => {} },
    frameHook: (_scene, callback) => {
      frame = callback;
    },
    capture: { gaze: true, meshVisibility: true },
    meshVisibility: { boundingBox: true },
    actors: { crate },
    sampling: { nodes: { crate: 1 } },
  }).start({
    config: {},
    sessionId: "s",
    emit: (event: EventInput) => events.push(event),
    track: () => {},
    setScene: () => {},
    setPositionProvider: () => {},
    createAggregation: (config: AggregatorConfig) => {
      const aggregator = createAggregator({ ...config, emit: (event) => events.push(event) });
      return (snapshot: Snapshot) => aggregator.ingest(snapshot);
    },
    now: () => now,
  } as unknown as CollectorContext)!;

  return {
    handle,
    fire(type: string) {
      const event = { clientX: 400, clientY: 200, button: 0, pointerType: "mouse" };
      for (const [on, listener] of listeners) if (on === type) listener(event);
    },
    step(ms: number) {
      now += ms;
      frame(ms);
      return vi.advanceTimersByTimeAsync(ms);
    },
    sent: (type: AnyEvent["type"]) => events.filter((event) => event.type === type),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe(`a ${BUILD}-handed build of Babylon Lite`, () => {
  it("is recognized, and reported as the engine's frame", () => {
    expect(liteHandedness()).toBe(BUILD);
    expect(readConnector().coordinateSystem).toEqual({
      handedness: BUILD,
      upAxis: "y",
      unitScale: 1,
    });
  });

  it.each([
    ["a first-person camera", () => createFreeCamera(xyz(EYE), xyz(TARGET)), {}],
    ["an orbit camera", () => orbitCamera(EYE, TARGET), { target: near(TARGET) }],
  ])("sends where %s is and looks", (_name, camera, extra) => {
    const { sent, handle } = record(camera());
    expect(sent("camera_sample")[0]).toMatchObject({
      position: near(EYE),
      direction: LOOKS,
      ...extra,
    });
    handle.stop();
  });

  it("sends what the visitor clicked and looked at", async () => {
    const camera = createFreeCamera(xyz(EYE), xyz(TARGET));
    const { sent, handle, fire, step } = record(camera);
    fire("pointerdown");
    fire("pointerup");
    fire("click");
    await step(10);
    expect(sent("pointer_click")[0]).toMatchObject({ hitPoint: near(HIT), hitMesh: "crate" });
    camera.position.x += 1;
    await step(1000);
    expect(sent("camera_sample").at(-1)).toMatchObject({ hitPoint: near(HIT), hitMesh: "crate" });
    handle.stop();
  });

  it("recognizes an orbit by the point the camera keeps looking at", () => {
    const camera = createFreeCamera(xyz(EYE), xyz(TARGET));
    const { sent, handle, fire } = record(camera);
    fire("pointerdown");
    camera.position.x += 3;
    fire("pointerup");
    const [gesture] = sent("camera_gesture");
    expect(gesture).toMatchObject({ kind: "orbit" });
    expect(gesture).not.toHaveProperty("panDist"); // the point is in front of it and stays put
    handle.stop();
  });

  it("sends the transform of a tracked object", () => {
    const { sent, handle } = record(createFreeCamera(xyz(EYE), xyz(TARGET)));
    const [sample] = sent("node_transform") as Array<{ rotation: Quat }>;
    expect(sample).toMatchObject({
      nodeId: "crate",
      position: near(CRATE),
      scale: near([1, 2, 1.5]),
    });
    const alike = sample!.rotation.reduce((sum, value, i) => sum + value * TURN[i]!, 0);
    expect(Math.abs(alike)).toBeCloseTo(1, 4); // q and −q are the same rotation
    handle.stop();
  });

  it("sends which objects were in view, and their boxes", async () => {
    const mesh = (name: string, box: readonly number[]) => {
      const [x0, y0, z0, x1, y1, z1] = fromCanonicalAabb(box as never, BUILD);
      return { name, visible: true, boundMin: [x0, y0, z0], boundMax: [x1, y1, z1] };
    };
    const { sent, handle, step } = record(createFreeCamera(xyz(EYE), xyz(TARGET)), [
      mesh("seen", BOX),
      mesh("behind", [1, 4, -30, 2, 5, -29]),
    ]);
    await step(100);
    handle.stop();
    const seen = sent("mesh_visibility") as Array<Record<string, unknown>>;
    expect(seen.map((event) => event.mesh)).toEqual(["seen"]);
    expect(seen[0]).toMatchObject({ bounds: near(BOX) });
    expect(seen[0]!.centeredMs).toBeGreaterThan(0);

    const proxy = scanSceneProxy({ meshes: [mesh("seen", BOX)] } as never, { sceneId: "room" });
    expect(proxy).toMatchObject({ handedness: BUILD, bounds: near(BOX) });
    expect(proxy.meshes[0]!.aabb).toEqual(near(BOX));
  });
});
