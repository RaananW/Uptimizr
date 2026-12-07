import { Camera as BabylonCamera } from "@babylonjs/core/Cameras/camera.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Matrix, Vector3 as BabylonVector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { fromCanonicalPosition } from "@uptimizr/sdk-core";
import {
  AppBase,
  AppOptions,
  CameraComponentSystem,
  Entity,
  NullGraphicsDevice,
  PROJECTION_ORTHOGRAPHIC,
  RESOLUTION_FIXED,
  Vec3 as PlayCanvasVec3,
  Vec4,
} from "playcanvas";
import {
  OrthographicCamera,
  PerspectiveCamera,
  Scene as ThreeScene,
  Vector3 as ThreeVector3,
  Vector4,
  WebGPUCoordinateSystem,
} from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBabylonProjector } from "../projectors/babylon.js";
import { createPlayCanvasProjector } from "../projectors/playcanvas.js";
import { createThreeProjector } from "../projectors/three.js";
import type { ScreenPoint } from "../types.js";
import { makeCanvas, setBox } from "./helpers.js";

type Vec3 = [number, number, number];

const WIDTH = 800;
const HEIGHT = 400;
// One canonical (left-handed) view, used in both engines. It is off-axis in x, y and z on purpose, so
// a wrong sign anywhere moves the point.
const EYE: Vec3 = [3, 4, -10];
const TARGET: Vec3 = [1, 0.5, 2];
const POINT: Vec3 = [4.5, 1.25, 1];
const BEHIND: Vec3 = [5, 7.5, -22];
const FOV = 0.9;
const NEAR = 0.5;
const FAR = 100;

/** The canonical point `distance` in front of the camera, at the center of the view. */
function ahead(distance: number): Vec3 {
  const forward = TARGET.map((t, i) => t - EYE[i]!);
  return EYE.map((e, i) => e + (forward[i]! * distance) / Math.hypot(...forward)) as Vec3;
}
/** Distance of `POINT` along the view direction, computed without any engine. */
const POINT_DEPTH = ahead(1).reduce((sum, a, i) => sum + (a - EYE[i]!) * (POINT[i]! - EYE[i]!), 0);

const engines: NullEngine[] = [];
const apps: AppBase[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  for (const app of apps.splice(0)) app.destroy();
});

function setupBabylon({ scaling = 1, rightHanded = false } = {}) {
  const engine = new NullEngine({
    renderWidth: WIDTH / scaling,
    renderHeight: HEIGHT / scaling,
    textureSize: 512,
    deterministicLockstep: false,
    lockstepMaxSteps: 1,
  });
  engines.push(engine);
  const canvas = makeCanvas(WIDTH, HEIGHT);
  vi.spyOn(engine, "getRenderingCanvas").mockReturnValue(canvas);
  const scene = new BabylonScene(engine);
  scene.useRightHandedSystem = rightHanded;
  const native = (p: Vec3) =>
    new BabylonVector3(...fromCanonicalPosition(p, rightHanded ? "right" : "left"));
  const addCamera = (eye: Vec3) => {
    const camera = new FreeCamera("camera", native(eye), scene);
    camera.fov = FOV;
    camera.minZ = NEAR;
    camera.maxZ = FAR;
    camera.setTarget(native(TARGET));
    return camera;
  };
  return { engine, canvas, scene, native, addCamera, camera: addCamera(EYE) };
}

function place<T extends PerspectiveCamera | OrthographicCamera>(camera: T): T {
  camera.position.set(...fromCanonicalPosition(EYE, "right"));
  camera.lookAt(...fromCanonicalPosition(TARGET, "right"));
  return camera;
}

/** A renderer as far as the projector can see, with the differences between the two real ones. */
function setupThree({
  webgpu = false,
  camera = place(new PerspectiveCamera((FOV * 180) / Math.PI, WIDTH / HEIGHT, NEAR, FAR)) as
    PerspectiveCamera | OrthographicCamera,
} = {}) {
  const viewport = new Vector4(0, 0, WIDTH, HEIGHT);
  let target: object | null = null;
  const renderer = {
    domElement: makeCanvas(WIDTH, HEIGHT),
    isWebGLRenderer: webgpu ? undefined : true,
    getSize: (out: { set(x: number, y: number): unknown }) => out.set(WIDTH, HEIGHT),
    getViewport: (out: { copy(v: Vector4): unknown }) => out.copy(viewport),
    getRenderTarget: () => target,
  };
  const scene = new ThreeScene();
  /** What `renderer.render(scene, camera)` does around its draw calls. */
  const render = ({
    used = camera,
    by = renderer as object,
    into = null as object | null,
  } = {}) => {
    target = into;
    if (webgpu && used.coordinateSystem !== WebGPUCoordinateSystem) {
      used.coordinateSystem = WebGPUCoordinateSystem;
      used.updateProjectionMatrix();
    }
    scene.updateMatrixWorld();
    used.updateMatrixWorld();
    // With tone mapping, WebGPURenderer passes its internal target even when drawing to the canvas.
    const args = webgpu ? [by, scene, used, { internal: true }] : [by, scene, used];
    (scene.onAfterRender as (...args: unknown[]) => void)(...args);
    target = null;
  };
  return { viewport, render, camera, options: { scene, camera, renderer } };
}

/** `parent` puts the camera, which keeps its place in the world, on a turned and scaled entity. */
function setupPlayCanvas({ pixelRatio = 1, parent = false } = {}) {
  const canvas = makeCanvas(WIDTH, HEIGHT);
  const app = new AppBase(canvas);
  apps.push(app);
  const options = new AppOptions();
  options.graphicsDevice = new NullGraphicsDevice(canvas);
  options.componentSystems = [CameraComponentSystem];
  options.resourceHandlers = [];
  app.init(options);
  app.setCanvasResolution(RESOLUTION_FIXED, WIDTH * pixelRatio, HEIGHT * pixelRatio);
  const root = new Entity("rig");
  app.root.addChild(root);
  if (parent) {
    root.setLocalPosition(5, -3, 2);
    root.setLocalEulerAngles(20, 70, -40);
    root.setLocalScale(3, 3, 3);
  }
  const camera = new Entity("camera");
  root.addChild(camera);
  camera.addComponent("camera", {
    fov: (FOV * 180) / Math.PI,
    nearClip: NEAR,
    farClip: FAR,
    orthoHeight: HEIGHT / 100,
  });
  camera.setPosition(...fromCanonicalPosition(EYE, "right"));
  camera.lookAt(...fromCanonicalPosition(TARGET, "right"));
  return { app, canvas, camera, component: camera.camera! };
}

function expectSame(actual: ScreenPoint | null, expected: ScreenPoint | null): void {
  for (const key of ["x", "y", "depth"] as const) {
    expect(actual![key]).toBeCloseTo(expected![key], 2);
  }
}

describe("all engines", () => {
  it("put the same canonical point on the same pixel, whatever their handedness", () => {
    const points = [{}, { rightHanded: true }, { scaling: 0.5 }].map((options) => {
      const { scene } = setupBabylon(options);
      const projector = createBabylonProjector({ scene });
      scene.render();
      return projector.project(POINT);
    });
    for (const webgpu of [false, true]) {
      const { render, options } = setupThree({ webgpu });
      const projector = createThreeProjector(options);
      render();
      points.push(projector.project(POINT));
    }
    for (const options of [{}, { pixelRatio: 2 }, { parent: true }]) {
      const { app, camera } = setupPlayCanvas(options);
      const projector = createPlayCanvasProjector({ app, camera });
      app.render();
      points.push(projector.project(POINT));
    }
    expect(points).toHaveLength(8);
    for (const point of points) expectSame(point, points[0]!);
    expect(points[0]!.depth).toBeCloseTo(POINT_DEPTH, 4);
    // From this camera the point is clearly right of the center; mirrored, it would not be.
    expect(points[0]!.x).toBeGreaterThan(WIDTH / 2 + 50);
  });

  it("do so with orthographic cameras too", () => {
    const { scene, camera } = setupBabylon();
    camera.mode = BabylonCamera.ORTHOGRAPHIC_CAMERA;
    Object.assign(camera, { orthoLeft: -8, orthoRight: 8, orthoTop: 4, orthoBottom: -4 });
    const fromBabylon = createBabylonProjector({ scene });
    scene.render();
    expect(fromBabylon.project(BEHIND)).toBeNull();

    for (const webgpu of [false, true]) {
      const { render, options } = setupThree({
        webgpu,
        camera: place(new OrthographicCamera(-8, 8, 4, -4, NEAR, FAR)),
      });
      const fromThree = createThreeProjector(options);
      render();
      expectSame(fromThree.project(POINT), fromBabylon.project(POINT));
      expect(fromThree.project(POINT)!.depth).toBeCloseTo(POINT_DEPTH, 4);
      expect(fromThree.project(BEHIND)).toBeNull();
    }
    for (const parent of [false, true]) {
      const { app, camera, component } = setupPlayCanvas({ parent });
      component.projection = PROJECTION_ORTHOGRAPHIC;
      const fromPlayCanvas = createPlayCanvasProjector({ app, camera });
      app.render();
      expectSame(fromPlayCanvas.project(POINT), fromBabylon.project(POINT));
      expect(fromPlayCanvas.project(BEHIND)).toBeNull();
    }
  });

  it("return null behind the camera and past each side of the frustum", () => {
    const babylon = setupBabylon();
    const projectors = [createBabylonProjector({ scene: babylon.scene })];
    babylon.scene.render();
    for (const webgpu of [false, true]) {
      const { render, options } = setupThree({ webgpu });
      projectors.push(createThreeProjector(options));
      render();
    }
    for (const parent of [false, true]) {
      const { app, camera } = setupPlayCanvas({ parent });
      projectors.push(createPlayCanvasProjector({ app, camera }));
      app.render();
    }
    for (const projector of projectors) {
      for (const point of [TARGET, ahead(NEAR * 1.01), ahead(FAR * 0.99)]) {
        expect(projector.project(point)).not.toBeNull();
      }
      const near = ahead(NEAR * 0.99);
      const far = ahead(FAR * 1.01);
      const sides: Vec3[] = [
        [60, 0, 2],
        [-60, 0, 2],
        [0, 40, 2],
        [0, -40, 2],
      ];
      for (const point of [BEHIND, EYE, near, far, ...sides]) {
        expect(projector.project(point)).toBeNull();
      }
    }
  });
});

describe("Babylon projector", () => {
  it("agrees with Vector3.Project", () => {
    for (const rightHanded of [false, true]) {
      const { scene, native, camera } = setupBabylon({ rightHanded });
      const projector = createBabylonProjector({ scene });
      scene.render();
      const own = BabylonVector3.Project(
        native(POINT),
        Matrix.Identity(),
        camera.getTransformationMatrix(),
        new Viewport(0, 0, WIDTH, HEIGHT),
      );
      const point = projector.project(POINT)!;
      expect(point.x).toBeCloseTo(own.x, 2);
      expect(point.y).toBeCloseTo(own.y, 2);
    }
  });

  it("places points inside a viewport, which is measured from the bottom left", () => {
    const { scene, camera } = setupBabylon();
    const projector = createBabylonProjector({ scene });
    camera.viewport = new Viewport(0.5, 0.5, 0.5, 0.5); // the top right quarter
    scene.render();
    const version = projector.viewVersion();
    expectSame(projector.project(ahead(5)), { x: 600, y: 100, depth: 5 });
    camera.viewport = new Viewport(0, 0, 0.5, 0.5); // the bottom left one
    scene.render();
    expect(projector.viewVersion()).not.toBe(version);
    expectSame(projector.project(ahead(5)), { x: 200, y: 300, depth: 5 });
  });

  it("uses the active camera of the moment, unless it was given one", () => {
    const { scene, camera, addCamera } = setupBabylon();
    const following = createBabylonProjector({ scene });
    const pinned = createBabylonProjector({ scene, camera });
    scene.render();
    const before = following.project(POINT)!;
    const versions = [following.viewVersion(), pinned.viewVersion()];

    const other = addCamera([-6, 2, -4]);
    scene.activeCamera = other;
    scene.render();
    expect(following.viewVersion()).not.toBe(versions[0]);
    expect(Math.abs(following.project(POINT)!.x - before.x)).toBeGreaterThan(10);
    expect(pinned.viewVersion()).toBe(versions[1]);
    expectSame(pinned.project(POINT), before);

    // With several cameras the first is the main one, but Babylon leaves the last one active.
    scene.activeCameras = [camera, other];
    scene.render();
    expect(scene.activeCamera).toBe(other);
    expectSame(following.project(POINT), before);
  });

  it("works before the next render, and reports frames until disposed", () => {
    const { scene, camera } = setupBabylon();
    const projector = createBabylonProjector({ scene });
    expect(projector.project(TARGET)).not.toBeNull();

    const onFrame = vi.fn();
    const off = projector.onFrame(onFrame);
    scene.render();
    const version = projector.viewVersion();
    scene.render();
    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(projector.viewVersion()).toBe(version); // a still view
    camera.position.x += 0.1;
    scene.render();
    expect(projector.viewVersion()).not.toBe(version);

    off();
    scene.render();
    expect(onFrame).toHaveBeenCalledTimes(3);
    projector.onFrame(onFrame);
    projector.dispose();
    scene.render();
    expect(onFrame).toHaveBeenCalledTimes(3);
    expect(scene.onAfterRenderObservable.hasObservers()).toBe(false);
  });

  it("changes version with the canvas size, and then projects onto the new size", () => {
    const { scene, canvas } = setupBabylon();
    const projector = createBabylonProjector({ scene });
    const version = projector.viewVersion();
    const before = projector.project(POINT)!;
    setBox(canvas, { clientWidth: WIDTH / 2, clientHeight: HEIGHT / 2 });
    expect(projector.viewVersion()).not.toBe(version);
    expect(projector.project(POINT)!.x).toBeCloseTo(before.x / 2, 4);
  });

  it("explains a missing canvas", () => {
    const { engine, scene } = setupBabylon();
    vi.mocked(engine.getRenderingCanvas).mockReturnValue(null);
    expect(() => createBabylonProjector({ scene })).toThrow(/no rendering canvas/);
  });
});

describe("three.js projector", () => {
  it("agrees with Vector3.project", () => {
    for (const webgpu of [false, true]) {
      const { render, camera, options } = setupThree({ webgpu });
      const projector = createThreeProjector(options);
      render();
      const own = new ThreeVector3(...fromCanonicalPosition(POINT, "right")).project(camera);
      const point = projector.project(POINT)!;
      expect(point.x).toBeCloseTo(((own.x + 1) / 2) * WIDTH, 6);
      expect(point.y).toBeCloseTo(((1 - own.y) / 2) * HEIGHT, 6);
    }
  });

  it("reads the viewport from the bottom in WebGL and from the top in WebGPU", () => {
    for (const webgpu of [false, true]) {
      const { render, viewport, options } = setupThree({ webgpu });
      const projector = createThreeProjector(options);
      render();
      const version = projector.viewVersion();
      viewport.set(400, 0, 400, 200);
      render();
      expect(projector.viewVersion()).not.toBe(version);
      expectSame(projector.project(ahead(5)), { x: 600, y: webgpu ? 100 : 300, depth: 5 });
    }
  });

  it("counts only renders of its camera by its renderer to the canvas", () => {
    for (const webgpu of [false, true]) {
      const { render, viewport, options } = setupThree({ webgpu });
      const projector = createThreeProjector(options);
      const onFrame = vi.fn();
      const off = projector.onFrame(onFrame);
      render();
      const version = projector.viewVersion();

      viewport.set(0, 0, 100, 100); // as a split view leaves it for the other camera
      render({ used: new PerspectiveCamera() });
      render({ by: {} });
      render({ into: {} });
      expect(onFrame).toHaveBeenCalledTimes(1);
      expect(projector.viewVersion()).toBe(version);
      off();
      render();
      expect(onFrame).toHaveBeenCalledTimes(1);
    }
  });

  it("still follows the camera when the scene is only rendered into a target", () => {
    const { render, camera, options } = setupThree();
    const projector = createThreeProjector(options);
    render({ into: {} });
    const version = projector.viewVersion();
    expect(projector.viewVersion()).toBe(version);
    camera.position.x += 1;
    render({ into: {} });
    expect(projector.viewVersion()).not.toBe(version);
    const own = new ThreeVector3(...fromCanonicalPosition(POINT, "right")).project(camera);
    expect(projector.project(POINT)!.x).toBeCloseTo(((own.x + 1) / 2) * WIDTH, 6);
  });

  describe("the host's own callback", () => {
    it("is called as before and put back", () => {
      const { render, options } = setupThree();
      const { scene, camera, renderer } = options;
      const host = vi.fn();
      scene.onAfterRender = host;
      const projector = createThreeProjector(options);
      render();
      expect(host).toHaveBeenCalledExactlyOnceWith(renderer, scene, camera);
      expect(host.mock.contexts[0]).toBe(scene);
      projector.dispose();
      expect(scene.onAfterRender).toBe(host);
    });

    it("leaves no trace when there was none", () => {
      const { options } = setupThree();
      const projector = createThreeProjector(options);
      expect(Object.hasOwn(options.scene, "onAfterRender")).toBe(true);
      projector.dispose();
      projector.dispose();
      expect(Object.hasOwn(options.scene, "onAfterRender")).toBe(false);
    });

    it("stays in place when it was set after ours, which it may still call", () => {
      const { render, options } = setupThree();
      const { scene } = options;
      const first = vi.fn();
      scene.onAfterRender = first;
      const projector = createThreeProjector(options);
      const onFrame = vi.fn();
      projector.onFrame(onFrame);

      const ours = scene.onAfterRender as (...args: unknown[]) => void;
      const second = (...args: unknown[]) => ours.apply(scene, args);
      scene.onAfterRender = second;
      render();
      expect(onFrame).toHaveBeenCalledTimes(1);

      projector.dispose();
      expect(scene.onAfterRender).toBe(second);
      render();
      expect(first).toHaveBeenCalledTimes(2);
      expect(onFrame).toHaveBeenCalledTimes(1);
    });

    it("survives two projectors disposed in either order", () => {
      for (const [early, late] of [
        [0, 1],
        [1, 0],
      ] as const) {
        const { render, options } = setupThree();
        const host = vi.fn();
        options.scene.onAfterRender = host;
        const pair = [0, 1].map(() => {
          const projector = createThreeProjector(options);
          const onFrame = vi.fn();
          projector.onFrame(onFrame);
          return { projector, onFrame };
        });
        pair[early]!.projector.dispose();
        render();
        expect(pair[early]!.onFrame).not.toHaveBeenCalled();
        expect(pair[late]!.onFrame).toHaveBeenCalledTimes(1);
        pair[late]!.projector.dispose();
        render();
        expect(host).toHaveBeenCalledTimes(2);
        expect(pair[late]!.onFrame).toHaveBeenCalledTimes(1);
      }
    });
  });
});

describe("PlayCanvas projector", () => {
  it("agrees with worldToScreen, also in a part of the canvas", () => {
    const { app, camera, component } = setupPlayCanvas();
    const projector = createPlayCanvasProjector({ app, camera });
    for (const rect of [new Vec4(0, 0, 1, 1), new Vec4(0.5, 0.25, 0.5, 0.75)]) {
      component.rect = rect; // measured from the bottom left
      app.render();
      const world = new PlayCanvasVec3(...fromCanonicalPosition(POINT, "right"));
      const own = component.worldToScreen(world, undefined, WIDTH, HEIGHT);
      const point = projector.project(POINT)!;
      expect(point.x).toBeCloseTo(own.x, 2);
      expect(point.y).toBeCloseTo(own.y, 2);
    }
    expectSame(projector.project(ahead(5)), { x: 600, y: 150, depth: 5 });
  });

  it("shows the view that was rendered last, and reports frames until disposed", () => {
    const { app, camera } = setupPlayCanvas();
    const projector = createPlayCanvasProjector({ app, camera });
    expect(projector.project(TARGET)).not.toBeNull();

    const onFrame = vi.fn();
    const off = projector.onFrame(onFrame);
    app.render();
    const version = projector.viewVersion();
    const before = projector.project(POINT)!;
    app.render();
    expect(projector.viewVersion()).toBe(version); // a still view

    camera.translate(1, 0, 0);
    app.fire("frameend"); // as after a frame that an app with \`autoRender\` off didn't render
    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(projector.viewVersion()).toBe(version);
    expectSame(projector.project(POINT), before);
    let inCallback = 0;
    onFrame.mockImplementationOnce(() => (inCallback = projector.project(POINT)!.x));
    app.render();
    expect(projector.viewVersion()).not.toBe(version);
    expect(inCallback).toBeLessThan(before.x - 10);

    off();
    app.render();
    expect(onFrame).toHaveBeenCalledTimes(3);
    projector.onFrame(onFrame);
    const last = projector.viewVersion();
    projector.dispose();
    camera.translate(1, 0, 0);
    app.render();
    expect(onFrame).toHaveBeenCalledTimes(3);
    expect(projector.viewVersion()).toBe(last); // reads nothing any more
  });

  it("explains an entity without a camera, and survives one that is destroyed", () => {
    const { app, camera } = setupPlayCanvas();
    expect(() => createPlayCanvasProjector({ app, camera: camera.parent as Entity })).toThrow(
      '"rig" has no camera component',
    );
    createPlayCanvasProjector({ app, camera });
    camera.destroy();
    expect(() => app.render()).not.toThrow();
  });
});
