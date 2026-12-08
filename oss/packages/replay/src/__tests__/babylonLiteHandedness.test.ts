import { createArcRotateCamera, createFreeCamera, createTransformNode } from "@babylonjs/lite";
import type { Camera } from "@babylonjs/lite";
import type { AnyEvent, CoordinateHandedness, Quat, Vec3 } from "@uptimizr/schema";
import { fromCanonicalPosition, fromCanonicalQuat } from "@uptimizr/sdk-core";
import { describe, expect, it, vi } from "vitest";
import { createBabylonLiteReplayDriver } from "../drivers/babylon-lite.js";

/**
 * Runs twice, with Lite's left-handed and with its right-handed build (see `vitest.config.ts`). Events
 * are canonical, and the scene has to show the same in both.
 */
const BUILD = (process.env.LITE_HANDEDNESS ?? "left") as CoordinateHandedness;

const EYE: Vec3 = [2, 3, -6];
const TARGET: Vec3 = [1.2, 0.6, 2];
const TURN: Quat = [0.1, 0.5, -0.3, Math.sqrt(1 - 0.35)];
const distance = Math.hypot(...TARGET.map((value, i) => value - EYE[i]!));
const DIRECTION = TARGET.map((value, i) => (value - EYE[i]!) / distance) as Vec3;

const own = (point: Vec3): Vec3 => fromCanonicalPosition(point, BUILD) as Vec3;
const near = (values: readonly number[]) => values.map((value) => expect.closeTo(value, 4));
const event = (type: string, fields: object) =>
  ({ projectId: "p", sessionId: "s", ts: 1, sdkVersion: "1.0.0", type, ...fields }) as AnyEvent;

/** From the world matrix, which is what Lite renders with. A right-handed camera looks down −Z. */
function expectView(camera: Camera): void {
  const world = Array.from(camera.worldMatrix as unknown as ArrayLike<number>);
  const forward = world.slice(8, 11).map((value) => (BUILD === "right" ? -value : value));
  expect(world.slice(12, 15)).toEqual(near(own(EYE)));
  expect(forward).toEqual(near(own(DIRECTION)));
}

describe(`in a ${BUILD}-handed build of Babylon Lite`, () => {
  it("runs with the build it was meant for", () => {
    const { worldMatrix } = createFreeCamera({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    expect((worldMatrix as unknown as number[])[10]).toBe(BUILD === "right" ? -1 : 1);
  });

  it.each([
    ["an orbit camera", () => createArcRotateCamera(1, 1.2, 10, { x: 1, y: 2, z: 3 })],
    ["a first-person camera", () => createFreeCamera({ x: 5, y: 2, z: 8 }, { x: 0, y: 1, z: 4 })],
  ])("shows what the visitor saw with %s", (_name, create) => {
    for (const target of [TARGET, undefined]) {
      const camera = create();
      const driver = createBabylonLiteReplayDriver({ camera: camera as never });
      driver.apply(event("camera_sample", { position: EYE, direction: DIRECTION, target }));
      expectView(camera);
    }
  });

  it("moves objects to where they were", () => {
    const crate = createTransformNode("crate");
    const driver = createBabylonLiteReplayDriver({ nodes: { crate } });
    driver.apply(
      event("node_transform", { nodeId: "crate", position: EYE, rotation: TURN, scale: [1, 2, 3] }),
    );
    const { position, rotationQuaternion: turn, scaling } = crate;
    expect([position.x, position.y, position.z]).toEqual(near(own(EYE)));
    expect([turn.x, turn.y, turn.z, turn.w]).toEqual(near(fromCanonicalQuat(TURN, BUILD)));
    expect([scaling.x, scaling.y, scaling.z]).toEqual([1, 2, 3]);
  });

  it("gives callbacks the scene's own coordinates", () => {
    const onPointer = vi.fn();
    const driver = createBabylonLiteReplayDriver({ onPointer });
    driver.apply(
      event("pointer_click", { screen: [0.5, 0.5], hitPoint: TARGET, hitMesh: "crate" }),
    );
    expect(onPointer).toHaveBeenCalledWith([0.5, 0.5], own(TARGET), "crate", "pointer_click");
  });
});
