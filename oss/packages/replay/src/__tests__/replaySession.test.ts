// @vitest-environment jsdom
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode.js";
import { Scene } from "@babylonjs/core/scene.js";
import {
  attachControl,
  attachFreeControl,
  createArcRotateCamera,
  createFreeCamera,
  createGeospatialCamera,
  createNullEngine,
  createSceneContext,
  createTransformNode,
  onBeforeRender,
  runHeadlessSteps,
  setCameraLimits,
  type Camera as LiteCamera,
  type ObservableVec3,
} from "@babylonjs/lite";
import type { AnyEvent } from "@uptimizr/schema";
import * as pc from "playcanvas";
// @ts-expect-error the scripts of the engine have no types
import { CameraControls } from "playcanvas/scripts/esm/camera-controls.mjs";
import { PerspectiveCamera, Scene as ThreeScene, Vector3 as ThreeVector3 } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaySession as replayInBabylon } from "../drivers/babylon.js";
import { replaySession as replayInLite } from "../drivers/babylon-lite.js";
import { replaySession as replayInPlayCanvas } from "../drivers/playcanvas.js";
import { replaySession as replayInThree } from "../drivers/three.js";
import type { ReplaySession } from "../session.js";
import type { ReplaySource } from "../source/types.js";

type Vec3 = [number, number, number];

const WIDTH = 800;
const HEIGHT = 400;

/** An event `at` ms into the session. */
const event = (at: number, type: string, fields = {}): AnyEvent =>
  ({ type, ts: 1_000 + at, projectId: "p", sessionId: "s", sdkVersion: "1", ...fields }) as never;

function sourceOf(...events: AnyEvent[]): ReplaySource {
  return {
    async *backfill() {
      yield* events;
    },
    isLive: async () => false,
    follow: () => () => {},
  };
}
const failing = (): ReplaySource => ({
  // eslint-disable-next-line require-yield
  async *backfill() {
    throw new Error("refused");
  },
  isLive: async () => false,
  follow: () => () => {},
});

/** In the canonical frame, off-axis so that a wrong sign anywhere shows. */
const EYE: Vec3 = [3, 4, -10];
const LOOKED_AT: Vec3 = [1, 0.5, 2];
const FOV = 0.6;
const view = event(0, "camera_sample", {
  position: EYE,
  direction: normalize(LOOKED_AT.map((v, i) => v - EYE[i]!)),
  target: LOOKED_AT,
  fov: FOV,
  aspect: 2,
});
const withoutTarget = { ...view, target: undefined } as AnyEvent;

function normalize(v: number[]): number[] {
  return v.map((n) => n / Math.hypot(...v));
}
/** In the frame of three.js and PlayCanvas. */
const rightHanded = ([x, y, z]: number[]): number[] => [x!, y!, -z!];
/** Turned around the y-axis, clockwise from above in a left-handed world. */
function rotateY([x, y, z]: Vec3, angle: number): Vec3 {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [x * cos + z * sin, y, z * cos - x * sin];
}
function expectNear(actual: ArrayLike<number>, expected: ArrayLike<number>): void {
  expect(actual).toHaveLength(expected.length);
  Array.from(expected).forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 4));
}

function makeCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  Object.defineProperty(canvas, "clientWidth", { value: WIDTH });
  Object.defineProperty(canvas, "clientHeight", { value: HEIGHT });
  canvas.setPointerCapture = canvas.releasePointerCapture = () => {}; // missing in jsdom
  document.body.append(canvas);
  return canvas;
}

/** Centers of the circles drawn since the last clear. */
let marks: [number, number][] = [];
let cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  marks = [];
  const context = {
    clearRect: () => (marks = []),
    arc: (x: number, y: number) => marks.push([x, y]),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    new Proxy(context, {
      get: (target, key) => Reflect.get(target, key) ?? (() => {}),
      set: () => true,
    }) as never,
  );
});
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** Ends the replay after the test, whatever the test did. */
function track(replay: ReplaySession): ReplaySession {
  cleanups.push(() => replay.dispose());
  return replay;
}

describe("Babylon.js", () => {
  function setup({ rightHanded = false } = {}) {
    const engine = new NullEngine({
      renderWidth: WIDTH,
      renderHeight: HEIGHT,
      textureSize: 512,
      deterministicLockstep: false,
      lockstepMaxSteps: 1,
    });
    cleanups.push(() => engine.dispose());
    vi.spyOn(engine, "getRenderingCanvas").mockReturnValue(makeCanvas());
    const scene = new Scene(engine);
    scene.useRightHandedSystem = rightHanded;
    const frames = (n: number): void => {
      for (let i = 0; i < n; i++) scene.render();
    };
    const orbit = () => new ArcRotateCamera("orbit", 1, 1.2, 10, new Vector3(1, 2, 3), scene);
    const free = () => {
      const camera = new UniversalCamera("free", new Vector3(5, 2, -8), scene);
      camera.setTarget(new Vector3(0, 1, 4));
      return camera;
    };
    return { scene, frames, orbit, free };
  }
  const look = (camera: Camera) => [...camera.getViewMatrix(true).asArray(), camera.fov];

  it("takes an orbit camera over and gives it back as it was", async () => {
    const { scene, frames, orbit } = setup();
    const camera = orbit();
    camera.attachControl(false, false, 1);
    camera.useAutoRotationBehavior = true;
    camera.autoRotationBehavior!.idleRotationWaitTime = -1e6; // rotates from the first frame
    camera.fov = 0.9;
    camera.targetScreenOffset.x = 0.5;
    frames(1);
    const before = look(camera);
    const { alpha, beta, radius } = camera;

    const replay = track(await replayInBabylon({ scene, source: sourceOf(view) }));
    expect(camera.inputs.attachedToElement).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    vi.setSystemTime(Date.now() + 1000);
    frames(3);
    expectNear(camera.position.asArray(), EYE);
    expectNear(camera.target.asArray(), LOOKED_AT);
    expect(camera.fov).toBe(FOV);

    replay.dispose();
    expectNear(look(camera), before);
    expect(camera).toMatchObject({ alpha, beta, radius });
    expectNear(camera.target.asArray(), [1, 2, 3]);
    expect(camera.inputs.attachedToElement).toBe(true);
    expect(camera.inputs.noPreventDefault).toBe(false);
    expect(camera._useCtrlForPanning).toBe(false);
    expect(camera._panningMouseButton).toBe(1);
    expect(camera.autoRotationBehavior!.attachedNode).toBe(camera);
  });

  it("gives back a target that moves with a mesh, and a locked one", async () => {
    const { scene, frames, orbit, free } = setup();
    const node = new TransformNode("car", scene);
    node.position.set(2, 0, 2);
    const orbiting = orbit();
    orbiting.setTarget(node as never);
    const locked = free();
    locked.lockedTarget = node as never;
    scene.activeCameras = [orbiting, locked];
    frames(1);

    for (const camera of [orbiting, locked]) {
      const before = look(camera);
      const replay = track(await replayInBabylon({ scene, camera, source: sourceOf(view) }));
      await vi.advanceTimersByTimeAsync(100);
      frames(1);
      expectNear(camera.position.asArray(), EYE);
      expectNear(camera.getDirection(Vector3.Forward()).asArray(), (view as never)["direction"]);
      replay.dispose();
      expectNear(look(camera), before);
    }
    node.position.x = 9;
    frames(1);
    expect(orbiting.target.x).toBe(9);
    expect(locked.getTarget().x).toBeCloseTo(9);
  });

  it("stops a first-person camera that still glides, and gives back its view", async () => {
    const { scene, frames, free } = setup();
    const camera = free();
    camera.attachControl(true);
    camera.cameraRotation.y = 0.1;
    camera.cameraDirection.x = 1;
    frames(1);
    const before = look(camera);

    const replay = track(await replayInBabylon({ scene, source: sourceOf(withoutTarget) }));
    frames(2);
    expectNear(look(camera), before);
    await vi.advanceTimersByTimeAsync(100);
    frames(1);
    expectNear(camera.position.asArray(), EYE);
    expectNear(camera.getDirection(Vector3.Forward()).asArray(), (view as never)["direction"]);

    replay.dispose();
    frames(2);
    expectNear(look(camera), before);
    expect(camera.inputs.attachedToElement).toBe(true);
    expect(camera.inputs.noPreventDefault).toBe(true);
  });

  it("leaves controls off that were off, and everything alone when the load fails", async () => {
    const { scene, frames, orbit } = setup();
    const camera = orbit();
    frames(1);
    track(await replayInBabylon({ scene, source: sourceOf(view) })).dispose();
    expect(camera.inputs.attachedToElement).toBe(false);

    camera.attachControl(true);
    const loading = replayInBabylon({ scene, source: failing(), overlay: { cursor: true } });
    expect(camera.inputs.attachedToElement).toBe(false);
    await expect(loading).rejects.toThrow("refused");
    expect(camera.inputs.attachedToElement).toBe(true);
    expect(document.querySelector("[data-uptimizr-overlay]")).toBeNull();
  });

  it("moves the camera that is rendered, and draws through it", async () => {
    const { scene, frames, orbit } = setup();
    const rendered = orbit();
    const other = orbit();
    scene.activeCameras = [rendered];
    scene.activeCamera = other;
    const click = event(0, "pointer_click", { hitPoint: LOOKED_AT, button: 0 });
    track(
      await replayInBabylon({ scene, source: sourceOf(view, click), overlay: { clicks: true } }),
    );
    await vi.advanceTimersByTimeAsync(20);
    frames(1);
    expectNear(rendered.position.asArray(), EYE);
    expect(other.radius).toBe(10);
    expectNear(marks.at(-1)!, [WIDTH / 2, HEIGHT / 2]);
  });

  it("turns an orbit camera that stays where it is, also within one seek", async () => {
    const { scene, frames, orbit } = setup();
    const camera = orbit();
    const turned = { ...view, target: [9, 4, -10] } as AnyEvent;
    const replay = track(await replayInBabylon({ scene, source: sourceOf(view, turned) }));
    replay.seek(0);
    frames(1);
    expectNear(camera.position.asArray(), EYE);
    expectNear(camera.target.asArray(), [9, 4, -10]);
  });

  it("warns without a camera, and still calls onEvent for every event", async () => {
    const { scene } = setup();
    const onWarning = vi.fn();
    const onEvent = vi.fn();
    track(await replayInBabylon({ scene, source: sourceOf(view), onWarning, onEvent }));
    expect(onWarning.mock.calls).toEqual([[expect.stringContaining("no active camera")]]);
    await vi.advanceTimersByTimeAsync(100);
    expect(onEvent.mock.calls).toEqual([[view]]);

    const inConsole = vi.spyOn(console, "warn").mockImplementation(() => {});
    track(await replayInBabylon({ scene, source: sourceOf(view) }));
    expect(inConsole).toHaveBeenCalledOnce();
  });

  it("keeps a recorded error apart from a failure to follow", async () => {
    const { scene, orbit } = setup();
    orbit();
    const onError = vi.fn();
    const onEvent = vi.fn();
    const crash = event(0, "runtime_error", { kind: "error", message: "boom" });
    track(await replayInBabylon({ scene, source: sourceOf(view, crash), onError, onEvent }));
    await vi.advanceTimersByTimeAsync(100);
    expect(onEvent).toHaveBeenCalledWith(crash);
    expect(onError).not.toHaveBeenCalled();
  });

  // What a session holds for the same view: `raw` is the right-handed data that older versions
  // of @uptimizr/babylon recorded.
  const started = (handedness: string, extra = {}) =>
    event(0, "session_start", {
      connector: { name: "babylon", coordinateSystem: { handedness }, ...extra },
    });
  const flip = ([x, y, z]: Vec3): Vec3 => [x, y, -z];
  const raw = { ...view, position: flip(EYE), target: flip(LOOKED_AT) } as AnyEvent;
  it.each([
    ["a left-handed scene", false, started("left"), view],
    ["a right-handed scene", true, started("right", { worldFrame: "canonical" }), view],
    ["a right-handed scene, before the marker", true, started("right"), raw],
    ["a right-handed scene, before the marker", false, started("right"), raw],
    ["a left-handed scene", true, started("left"), view],
    ["an unknown scene", true, undefined, view],
  ])("replays %s in one with rightHanded=%s", async (_, rightHanded, start, sample) => {
    const { scene, frames, orbit } = setup({ rightHanded });
    const camera = orbit();
    const hitPoint = sample === raw ? flip(LOOKED_AT) : LOOKED_AT;
    const click = event(50, "pointer_click", { hitPoint, button: 0 });
    const onEvent = vi.fn();
    const onPointer = vi.fn();
    const replay = track(
      await replayInBabylon({
        scene,
        source: sourceOf(...(start ? [start] : []), sample, click),
        overlay: { clicks: true },
        onEvent,
        onPointer,
      }),
    );
    for (const at of [50, 0, 50]) {
      replay.seek(at); // a seek back resets the driver
      frames(1);
      expectNear(camera.position.asArray(), rightHanded ? flip(EYE) : EYE);
      expectNear(camera.target.asArray(), rightHanded ? flip(LOOKED_AT) : LOOKED_AT);
    }
    expectNear(marks.at(-1)!, [WIDTH / 2, HEIGHT / 2]);
    expectNear(onEvent.mock.lastCall![0].hitPoint, LOOKED_AT);
    expectNear(onPointer.mock.lastCall![1], rightHanded ? flip(LOOKED_AT) : LOOKED_AT);
  });
});

describe("Babylon Lite", () => {
  function setup() {
    const canvas = makeCanvas();
    Object.assign(canvas, { width: WIDTH, height: HEIGHT });
    const engine = Object.assign(createNullEngine(), { canvas });
    const scene = createSceneContext(engine, { defaultRenderTask: false });
    const orbit = () => createArcRotateCamera(1, 1.2, 10, { x: 1, y: 2, z: 3 });
    const free = () => createFreeCamera({ x: 5, y: 2, z: -8 }, { x: 0, y: 1, z: 4 });
    const frames = (n: number): void => runHeadlessSteps(engine, scene, n);
    /** Press at the center and move: every Lite control turns its camera for that. */
    const drag = (): void => {
      for (const [type, clientX] of Object.entries({ pointerdown: 400, pointermove: 500 })) {
        canvas.dispatchEvent(new MouseEvent(type, { clientX, clientY: 200, button: 0 }));
      }
    };
    return { scene, canvas, orbit, free, frames, drag };
  }
  const look = (camera: LiteCamera) => [
    ...(camera.worldMatrix as unknown as Iterable<number>),
    camera.fov,
  ];
  /** From the world matrix, which is what Lite renders with. */
  const expectView = (camera: LiteCamera): void => {
    const world = look(camera);
    expectNear(world.slice(12, 15), EYE);
    expectNear(world.slice(8, 11), (view as never)["direction"]);
    expect(camera.fov).toBe(FOV);
  };

  it("takes an orbit camera over and gives it back as it was", async () => {
    const { scene, canvas, orbit, frames, drag } = setup();
    const camera = (scene.camera = orbit());
    attachControl(camera, canvas, scene);
    onBeforeRender(scene, () => (camera.alpha += 0.01)); // an app's own auto-rotation
    setCameraLimits(camera, { lowerRadiusLimit: 2, upperRadiusLimit: 50 });
    camera.inertialRadiusOffset = 0.5; // still zooming
    frames(1);
    const before = look(camera);
    const properties = () => {
      const { alpha, fov, target, parent } = Object.getOwnPropertyDescriptors(camera);
      return { alpha, fov, target, parent };
    };
    const untouched = properties();
    const { target } = camera;

    const replay = track(
      await replayInLite({ scene, source: sourceOf(view), overlay: { cursor: true } }),
    );
    drag();
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 500 }));
    frames(2);
    expect(look(camera)).toEqual(before);
    await vi.advanceTimersByTimeAsync(100);
    drag();
    target.x = 9;
    (target as ObservableVec3).copyFrom({ x: 9, y: 9, z: 9 });
    camera.target = { x: 9, y: 9, z: 9 };
    frames(3);
    expectView(camera);
    expectNear([camera.target.x, camera.target.y, camera.target.z], LOOKED_AT);

    replay.dispose();
    expect(look(camera)).toEqual(before);
    expect(camera).toMatchObject({ alpha: 1.01, beta: 1.2, inertialRadiusOffset: 0 });
    expect(camera.target).toBe(target);
    expect(Object.getOwnPropertyNames(target)).not.toContain("x");
    expect(properties()).toEqual(untouched);
    frames(1);
    expect(camera.alpha).toBeCloseTo(1.02);
    drag();
    frames(1);
    expect(camera.alpha).toBeLessThan(1);
  });

  it("does the same with a first-person camera, also one with a parent", async () => {
    const { scene, canvas, free, frames, drag } = setup();
    const camera = (scene.camera = free());
    camera.parent = createTransformNode("car", 20, 0, 5);
    attachFreeControl(camera, canvas, scene);
    drag();
    frames(30);
    canvas.dispatchEvent(new MouseEvent("pointerup"));
    frames(60); // comes to rest
    const before = look(camera);

    const replay = track(await replayInLite({ scene, source: sourceOf(withoutTarget) }));
    await vi.advanceTimersByTimeAsync(100);
    drag();
    frames(3);
    expectView(camera);
    canvas.dispatchEvent(new MouseEvent("pointerup"));
    frames(60);

    replay.dispose();
    expect(look(camera)).toEqual(before);
    frames(1);
    expect(look(camera)).toEqual(before);
    // The controls go on from that view, not from where the drag during the replay would have led.
    drag();
    frames(1);
    const turned = look(camera);
    expect(turned).not.toEqual(before);
    expectNear(turned.slice(8, 11), rotateY(before.slice(8, 11) as Vec3, 100 / 2000));
  });

  it("draws through the scene's camera, and gives it back when the load fails", async () => {
    const { scene, orbit, frames } = setup();
    const camera = (scene.camera = orbit());
    const click = event(0, "pointer_click", { hitPoint: LOOKED_AT, button: 0 });
    const replay = track(
      await replayInLite({ scene, source: sourceOf(view, click), overlay: { clicks: true } }),
    );
    await vi.advanceTimersByTimeAsync(20);
    frames(1);
    await vi.advanceTimersByTimeAsync(0);
    expectNear(marks.at(-1)!, [WIDTH / 2, HEIGHT / 2]);
    replay.dispose();

    const loading = replayInLite({ scene, source: failing(), overlay: { cursor: true } });
    camera.alpha = 2;
    expect(camera.alpha).toBe(1);
    await expect(loading).rejects.toThrow("refused");
    camera.alpha = 2;
    expect(camera.alpha).toBe(2);
    expect(document.querySelector("[data-uptimizr-overlay]")).toBeNull();
  });

  it("leaves the camera movable when two replays overlap, or one ends in a callback", async () => {
    const { scene, orbit } = setup();
    const camera = (scene.camera = orbit());
    const first = track(await replayInLite({ scene, source: sourceOf(view) }));
    const onEvent = (): void => second.dispose();
    const second = track(await replayInLite({ scene, source: sourceOf(view), onEvent }));
    first.dispose();
    camera.alpha = 2;
    expect(camera.alpha).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    camera.alpha = 2;
    expect(camera.alpha).toBe(2);
  });

  it("warns once about a missing camera and one it can't move", async () => {
    const { scene } = setup();
    const onWarning = vi.fn();
    const onEvent = vi.fn();
    const source = sourceOf(view);
    track(await replayInLite({ scene, source, onWarning, onEvent }));
    expect(onWarning.mock.calls).toEqual([[expect.stringContaining("no camera")]]);
    await vi.advanceTimersByTimeAsync(100);
    expect(onEvent.mock.calls).toEqual([[view]]);

    const camera = createGeospatialCamera({ planetRadius: 10 });
    const before = look(camera);
    onWarning.mockClear();
    track(await replayInLite({ scene, camera, source, onWarning, overlay: { cursor: true } }));
    await vi.advanceTimersByTimeAsync(100);
    expect(onWarning.mock.calls).toEqual([[expect.stringContaining("can't move this kind")]]);
    expect(look(camera)).toEqual(before);
  });
});

describe("three.js", () => {
  function setup() {
    const domElement = makeCanvas();
    const camera = new PerspectiveCamera(50, WIDTH / HEIGHT, 0.1, 100);
    camera.position.set(0, 3, 12);
    const controls = new OrbitControls(camera, domElement);
    controls.target.set(0, 1, 0);
    controls.enableDamping = true;
    controls.autoRotate = true;
    controls.update(0.016);
    const scene = new ThreeScene();
    const renderer = {
      domElement,
      isWebGLRenderer: true,
      getRenderTarget: () => null,
      getSize: (out: { set(x: number, y: number): unknown }) => out.set(WIDTH, HEIGHT),
      getViewport: (out: { copy(v: object): unknown }) =>
        out.copy({ x: 0, y: 0, z: WIDTH, w: HEIGHT }),
    };
    /** Frames of an app that updates its controls in each. */
    const frames = (n: number): void => {
      for (let i = 0; i < n; i++) {
        controls.update(0.016);
        camera.updateMatrixWorld();
        (scene.onAfterRender as (...args: unknown[]) => void)(renderer, scene, camera);
      }
    };
    const look = () => [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.fov];
    return { scene, camera, controls, renderer, frames, look };
  }
  const direction = (camera: PerspectiveCamera): number[] =>
    camera.getWorldDirection(new ThreeVector3()).toArray();

  it("takes camera and orbit controls over and gives them back as they were", async () => {
    const { scene, camera, controls, renderer, frames, look } = setup();
    frames(2);
    const before = look();
    const click = event(0, "pointer_click", { hitPoint: LOOKED_AT, button: 0 });
    const replay = track(
      await replayInThree({
        scene,
        camera,
        renderer,
        controls,
        source: sourceOf(withoutTarget, click),
        overlay: { clicks: true },
      }),
    );
    expect(controls.enabled).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    frames(3);
    expectNear(camera.position.toArray(), rightHanded(EYE));
    expectNear(direction(camera), rightHanded((view as never)["direction"]));
    expect(camera.fov).toBeCloseTo((FOV * 180) / Math.PI);
    expectNear(marks.at(-1)!, [WIDTH / 2, HEIGHT / 2]);

    replay.dispose();
    expect(look()).toEqual(before);
    expect(controls.target.toArray()).toEqual([0, 1, 0]);
    expect(controls.enabled).toBe(true);
    expect(Object.hasOwn(controls, "update")).toBe(false);
    frames(1); // works again: it rotates on, around its own target
    expect(look()).not.toEqual(before);
    expect(camera.position.distanceTo(controls.target)).toBeCloseTo(Math.hypot(2, 12));
  });

  it("puts back controls that were off, with an update() of their own", async () => {
    const { scene, camera, renderer } = setup();
    const update = vi.fn();
    const controls = { enabled: false, update };
    track(
      await replayInThree({ scene, camera, renderer, controls, source: sourceOf(view) }),
    ).dispose();
    expect(controls).toEqual({ enabled: false, update });

    const loading = replayInThree({ scene, camera, renderer, controls, source: failing() });
    expect(controls.update).not.toBe(update);
    await expect(loading).rejects.toThrow("refused");
    expect(controls.update).toBe(update);
  });
});

describe("PlayCanvas", () => {
  function setup() {
    const canvas = makeCanvas();
    navigator.getGamepads ??= () => []; // missing in jsdom
    vi.stubGlobal("pc", pc); // for `orbit-camera.js`
    cleanups.push(() => vi.unstubAllGlobals());
    const app = new pc.AppBase(canvas);
    const options = new pc.AppOptions();
    options.graphicsDevice = new pc.NullGraphicsDevice(canvas);
    options.componentSystems = [pc.CameraComponentSystem, pc.ScriptComponentSystem];
    options.resourceHandlers = [];
    options.mouse = new pc.Mouse(canvas);
    app.init(options);
    app.setCanvasResolution(pc.RESOLUTION_FIXED, WIDTH, HEIGHT);
    const rig = new pc.Entity("rig");
    app.root.addChild(rig);
    const camera = new pc.Entity("camera");
    rig.addChild(camera);
    camera.addComponent("camera", { fov: 50 });
    camera.addComponent("script");
    camera.setPosition(0, 3, 12);
    camera.lookAt(0, 0, 0);
    app.start();
    cleanups.push(() => app.destroy());

    /** Runs the app's own loop, at 60 frames per second. */
    const frames = (n: number) => vi.advanceTimersByTimeAsync(n * 16);
    const look = () => [
      ...camera.getLocalPosition().toArray(),
      ...camera.getLocalRotation().toArray(),
      camera.camera!.fov,
      camera.camera!.orthoHeight,
    ];
    /** What was on the canvas in each frame since it was last called: position and direction. */
    const seen: number[][] = [];
    app.on("postrender", () =>
      seen.push([...camera.getPosition().toArray(), ...camera.forward.toArray()]),
    );
    const rendered = (): number[][] => seen.splice(0);
    const drag = async () => {
      const at = (type: string, x: number, buttons: number) => {
        const init = { bubbles: true, clientX: x, clientY: 200, screenX: x, screenY: 200, buttons };
        canvas.dispatchEvent(new MouseEvent(`mouse${type}`, init));
        canvas.dispatchEvent(
          new PointerEvent(`pointer${type}`, { ...init, pointerId: 1, pointerType: "mouse" }),
        );
      };
      at("down", 400, 1);
      for (let x = 400; x <= 500; x += 20) {
        at("move", x, 1);
        await frames(1);
      }
      at("up", 500, 0);
      canvas.dispatchEvent(new WheelEvent("wheel", { bubbles: true, clientX: 500, deltaY: 100 }));
    };
    return { app, rig, camera, script: camera.script!, frames, look, rendered, drag };
  }
  const replayed = [
    ...rightHanded(EYE),
    ...rightHanded((view as unknown as { direction: number[] }).direction),
  ];

  /** Adds the engine's own camera scripts, and returns what to pass as `controls`. */
  const cameraScripts = {
    "camera-controls.mjs": async ({ script }: ReturnType<typeof setup>) => {
      const controls = script.create(CameraControls) as pc.Script & { focusPoint: pc.Vec3 };
      controls.focusPoint = new pc.Vec3(0, 0, 0);
      return controls;
    },
    "orbit-camera.js": async ({ script }: ReturnType<typeof setup>) => {
      // @ts-expect-error as above
      await import("playcanvas/scripts/camera/orbit-camera.js");
      const orbit = script.create("orbitCamera", { attributes: { inertiaFactor: 0.05 } });
      script.create("orbitCameraInputMouse");
      Object.assign(orbit!, { distance: 12 });
      return script; // the component, with both of them
    },
  };

  it.each(Object.entries(cameraScripts))(
    "takes %s over and gives it back as it was",
    async (_, addScripts) => {
      const scene = setup();
      const { app, camera, frames, look, rendered, drag } = scene;
      const controls = await addScripts(scene);
      await drag();
      await frames(120); // the last of its movement
      const before = look();

      const click = event(0, "pointer_click", { hitPoint: LOOKED_AT, button: 0 });
      const replay = track(
        await replayInPlayCanvas({
          app,
          camera,
          controls,
          source: sourceOf(withoutTarget, click),
          overlay: { clicks: true },
        }),
      );
      expect(controls.enabled).toBe(false);
      await frames(2);
      expectNear(marks.at(-1)!, [WIDTH / 2, HEIGHT / 2]);
      rendered();
      await drag();
      for (const shown of rendered()) expectNear(shown, replayed);
      expectNear([camera.camera!.fov], [(FOV * 180) / Math.PI]);

      replay.dispose();
      expect(controls.enabled).toBe(true);
      expect(look()).toEqual(before);
      await frames(20); // the drag had no effect on what the script does next
      expectNear(look(), before);
      await drag();
      expect(camera.getLocalPosition().distance(new pc.Vec3(before.slice(0, 3)))).toBeGreaterThan(
        1,
      );
    },
  );

  it("shows the recorded view from a moving parent, against a script it doesn't know", async () => {
    const { app, rig, camera, script, frames, look, rendered } = setup();
    class Sway extends pc.Script {
      static override scriptName = "sway";
      override update(): void {
        this.entity.rotateLocal(0, 5, 0);
        this.entity.camera!.fov += 1;
        rig.rotate(0, 3, 1);
        rig.translate(0.1, 0, 0);
      }
    }
    rig.setLocalScale(2, 2, 2);
    const before = look();
    const replay = track(await replayInPlayCanvas({ app, camera, source: sourceOf(view) }));
    await frames(1);
    script.create(Sway);
    rendered();
    await frames(5);
    const shown = rendered();
    expect(shown.length).toBeGreaterThan(3);
    for (const frame of shown) expectNear(frame, replayed);

    replay.dispose();
    expect(look()).toEqual(before); // its place on the parent
    await frames(1);
    expect(look()).not.toEqual(before);
  });

  it("drops the movement that an input source collects, but not a key that is released", async () => {
    const { app, camera, script, frames } = setup();
    const { canvas } = app.graphicsDevice;
    class FirstPerson extends pc.Script {
      static override scriptName = "firstPerson";
      input = new pc.KeyboardMouseSource();
      yaw = 0;
      forward = 0;
      override initialize(): void {
        this.input.attach(canvas);
        this.on("destroy", () => this.input.destroy());
      }
      override update(): void {
        const { key, mouse } = this.input.read();
        this.yaw += mouse[0]!;
        this.forward += key[pc.KeyboardMouseSource.keyCode.W!]!;
      }
    }
    const controls = script.create(FirstPerson) as FirstPerson;
    const press = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { code: "KeyW" }));
    const pointer = (type: string, screenX: number) =>
      canvas.dispatchEvent(
        new PointerEvent(type, { pointerId: 1, pointerType: "mouse", screenX, clientX: screenX }),
      );
    press("keydown");
    pointer("pointerdown", 0);
    pointer("pointermove", 30);
    await frames(2);
    expect(controls).toMatchObject({ yaw: 30, forward: 1 });

    const replay = track(
      await replayInPlayCanvas({ app, camera, controls, source: sourceOf(view) }),
    );
    pointer("pointermove", 90);
    press("keyup");
    await frames(2);
    replay.dispose();
    await frames(2);
    expect(controls).toMatchObject({ yaw: 30, forward: 0 });
  });

  it("leaves controls off that were off, also when the load fails or is aborted", async () => {
    const { app, camera, frames, look } = setup();
    await frames(1);
    const before = look();
    const on = { enabled: true };
    const off = { enabled: false };
    const options = { app, camera, controls: [on, off], overlay: { cursor: true } };

    const loading = replayInPlayCanvas({ ...options, source: failing() });
    expect([on, off]).toEqual([{ enabled: false }, { enabled: false }]);
    await expect(loading).rejects.toThrow("refused");
    expect([on, off]).toEqual([{ enabled: true }, { enabled: false }]);

    const abort = new AbortController();
    await replayInPlayCanvas({ ...options, source: sourceOf(view), signal: abort.signal });
    await frames(2);
    expect(look()).not.toEqual(before);
    camera.camera!.orthoHeight = 3; // what `orbit-camera.js` does on the wheel, also when it is off
    abort.abort();
    expect([on, off]).toEqual([{ enabled: true }, { enabled: false }]);
    await frames(2);
    expect(look()).toEqual(before);
    expect(document.querySelector("[data-uptimizr-overlay]")).toBeNull();

    const onRig = { ...options, camera: camera.parent as pc.Entity };
    await expect(replayInPlayCanvas({ ...onRig, source: sourceOf(view) })).rejects.toThrow(
      "no camera component",
    );
    expect(on.enabled).toBe(true);
  });

  it("looks straight down, and can be disposed after the camera is gone", async () => {
    const { app, camera, script, frames } = setup();
    const down = { ...view, position: [5, 9, 2], direction: [0, -1, 0], target: undefined };
    const replay = track(
      await replayInPlayCanvas({ app, camera, controls: script, source: sourceOf(down as never) }),
    );
    await frames(2);
    expectNear(camera.forward.toArray(), [0, -1, 0]);
    expectNear(camera.up.toArray(), [0, 0, -1]);

    const onConsole = vi.spyOn(console, "error");
    camera.destroy();
    await frames(1);
    replay.dispose();
    expect(onConsole).not.toHaveBeenCalled();
  });
});
