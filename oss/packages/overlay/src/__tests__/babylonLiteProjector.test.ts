import { FreeCamera as CoreFreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Camera as CoreCamera } from "@babylonjs/core/Cameras/camera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene as CoreScene } from "@babylonjs/core/scene.js";
import {
  attachControl,
  createArcRotateCamera,
  createFreeCamera,
  createNullEngine,
  createSceneContext,
  enableOrthographicCamera,
  stepScene,
} from "@babylonjs/lite";
import { describe, expect, it, vi } from "vitest";
import { createBabylonProjector } from "../projectors/babylon.js";
import { createBabylonLiteProjector } from "../projectors/babylon-lite.js";
import type { ScreenPoint } from "../types.js";
import { makeCanvas, setBox } from "./helpers.js";

type Vec3 = [number, number, number];

const WIDTH = 800;
const HEIGHT = 400;
// Off-axis in x, y and z, so that a wrong sign anywhere moves the point.
const EYE: Vec3 = [3, 4, -10];
const TARGET: Vec3 = [1, 0.5, 2];
const POINT: Vec3 = [4.5, 1.25, 1];
const BEHIND: Vec3 = [5, 7.5, -22];
const LENS = { fov: 0.9, near: 0.5, far: 100 };
/**
 * From canonical coordinates to the engine's. This file runs twice, with Lite's left-handed and with its
 * right-handed build (see `vitest.config.ts`).
 */
const rightHanded = process.env.LITE_HANDEDNESS === "right";
const xyz = ([x, y, z]: Vec3) => ({ x, y, z: rightHanded ? -z : z });

/** A scene on the engine's own headless mode, which runs everything but the GPU work. */
function setup() {
  const canvas = makeCanvas(WIDTH, HEIGHT);
  Object.assign(canvas, { width: WIDTH * 2, height: HEIGHT * 2 }); // a high-DPI backing store
  const engine = Object.assign(createNullEngine(), { canvas });
  const scene = createSceneContext(engine, { defaultRenderTask: false });
  const addCamera = (eye: Vec3) => {
    const camera = createFreeCamera(xyz(eye), xyz(TARGET));
    return Object.assign(camera, { fov: LENS.fov, nearPlane: LENS.near, farPlane: LENS.far });
  };
  const camera = addCamera(EYE);
  scene.camera = camera;
  /** A frame, and the microtasks after it. */
  const render = async () => {
    stepScene(engine, scene, 16);
    await Promise.resolve();
  };
  return { canvas, engine, scene, camera, addCamera, render };
}

/** What the Babylon.js projector says about the same view. */
function inBabylonJs(orthographic = false) {
  const engine = new NullEngine({
    renderWidth: WIDTH,
    renderHeight: HEIGHT,
    textureSize: 512,
    deterministicLockstep: false,
    lockstepMaxSteps: 1,
  });
  vi.spyOn(engine, "getRenderingCanvas").mockReturnValue(makeCanvas(WIDTH, HEIGHT));
  const scene = new CoreScene(engine);
  const camera = new CoreFreeCamera("camera", new Vector3(...EYE), scene);
  Object.assign(camera, { fov: LENS.fov, minZ: LENS.near, maxZ: LENS.far });
  camera.setTarget(new Vector3(...TARGET));
  if (orthographic) {
    camera.mode = CoreCamera.ORTHOGRAPHIC_CAMERA;
    Object.assign(camera, { orthoLeft: -8, orthoRight: 8, orthoTop: 4, orthoBottom: -4 });
  }
  scene.render();
  const { project } = createBabylonProjector({ scene });
  engine.dispose();
  return project;
}

function expectSame(actual: ScreenPoint | null, expected: ScreenPoint | null): void {
  for (const key of ["x", "y", "depth"] as const) {
    expect(actual![key]).toBeCloseTo(expected![key], 2);
  }
}

describe("Babylon Lite projector", () => {
  it("runs with the build it was meant for", () => {
    const { worldMatrix } = createFreeCamera({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    expect((worldMatrix as unknown as number[])[10]).toBe(rightHanded ? -1 : 1);
  });

  it("puts a canonical point on the same pixel as in Babylon.js", () => {
    const { scene, camera } = setup();
    const { project, viewVersion } = createBabylonLiteProjector({ scene });
    expectSame(project(POINT), inBabylonJs()(POINT));
    expect(project(BEHIND)).toBeNull();
    expect(project([60, 0, 2])).toBeNull();

    const version = viewVersion();
    enableOrthographicCamera(camera, { halfHeight: 4 });
    expect(viewVersion()).not.toBe(version);
    expectSame(project(POINT), inBabylonJs(true)(POINT));
    expect(project(BEHIND)).toBeNull();
  });

  it("does so when the engine renders relative to the camera", async () => {
    const { engine, scene, render } = setup();
    Object.assign(engine, { useFloatingOrigin: true });
    await render();
    const { project } = createBabylonLiteProjector({ scene });
    expectSame(project(POINT), inBabylonJs()(POINT));
  });

  it("places points inside a viewport, which is measured from the bottom left", () => {
    const { scene, camera } = setup();
    const { project, viewVersion } = createBabylonLiteProjector({ scene });
    camera.viewport = { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }; // the top right quarter
    viewVersion();
    expect(project(TARGET)).toMatchObject({ x: expect.closeTo(600), y: expect.closeTo(100) });
    camera.viewport = { x: 0, y: 0, width: 0.5, height: 0.5 };
    viewVersion();
    expect(project(TARGET)).toMatchObject({ x: expect.closeTo(200), y: expect.closeTo(300) });
  });

  it("uses the scene's camera of the moment, unless it was given one", () => {
    const { scene, camera, addCamera } = setup();
    const following = createBabylonLiteProjector({ scene });
    const pinned = createBabylonLiteProjector({ scene, camera });
    const before = following.project(POINT)!;
    const version = pinned.viewVersion();
    scene.camera = addCamera([-6, 2, -4]);
    following.viewVersion();
    expect(Math.abs(following.project(POINT)!.x - before.x)).toBeGreaterThan(10);
    expect(pinned.viewVersion()).toBe(version);
    expectSame(pinned.project(POINT), before);
  });

  it("reports each frame with the camera it was rendered with", async () => {
    const { scene, canvas, render } = setup();
    const camera = createArcRotateCamera(1, 1, 10, xyz(TARGET));
    scene.camera = camera;
    const detach = attachControl(camera, canvas, scene);
    const projector = createBabylonLiteProjector({ scene });
    camera.inertialAlphaOffset = 0.2; // the controls turn the camera within the frame
    const alphas: number[] = [];
    projector.onFrame(() => {
      alphas.push(camera.alpha);
      expectSame(projector.project(POINT), createBabylonLiteProjector({ scene }).project(POINT));
    });
    await render();
    expect(alphas).toEqual([rightHanded ? 0.8 : 1.2]); // the controls turn it the other way
    detach();
    camera.inertialAlphaOffset = 0;
    const version = projector.viewVersion();
    await render();
    expect(alphas).toHaveLength(2);
    expect(projector.viewVersion()).toBe(version); // a still view
  });

  it("leaves one idle callback in the scene, however many there were", async () => {
    const { scene, render } = setup();
    const callbacks = (scene as unknown as { _beforeRender: unknown[] })._beforeRender;
    const onFrame = vi.fn();
    const first = createBabylonLiteProjector({ scene });
    const second = createBabylonLiteProjector({ scene });
    first.onFrame(onFrame);
    const off = second.onFrame(onFrame);
    await render();
    expect(onFrame).toHaveBeenCalledTimes(2);
    off();
    first.dispose();
    second.dispose();
    const queued = vi.spyOn(globalThis, "queueMicrotask");
    await render();
    expect(queued).not.toHaveBeenCalled();
    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(callbacks).toHaveLength(1);
    queued.mockRestore();
  });

  it("changes version with the canvas size, and then projects onto the new size", () => {
    const { scene, canvas } = setup();
    const projector = createBabylonLiteProjector({ scene });
    const version = projector.viewVersion();
    const before = projector.project(POINT)!;
    setBox(canvas, { clientWidth: WIDTH / 2, clientHeight: HEIGHT / 2 });
    expect(projector.viewVersion()).not.toBe(version);
    expect(projector.project(POINT)!.x).toBeCloseTo(before.x / 2, 4);
  });

  it("works without a camera yet, and explains an OffscreenCanvas", () => {
    const { engine, scene, addCamera } = setup();
    scene.camera = null;
    const projector = createBabylonLiteProjector({ scene });
    expect(projector.project(POINT)).toBeNull();
    scene.camera = addCamera(EYE);
    projector.viewVersion();
    expect(projector.project(POINT)).not.toBeNull();

    Object.assign(engine, { canvas: { width: 1, height: 1 } });
    expect(() => createBabylonLiteProjector({ scene })).toThrow(/OffscreenCanvas/);
  });
});
