import {
  getEffectiveAspectRatio,
  getProjectionMatrix,
  getViewMatrix,
  onBeforeRender,
} from "@babylonjs/lite";
import type { Camera, SceneContext } from "@babylonjs/lite";
import type { SceneProjector } from "../types.js";
import { createViewTracker } from "./view.js";

export interface BabylonLiteProjectorOptions {
  scene: SceneContext;
  /** Camera to project with. Defaults to `scene.camera`, looked up on every frame. */
  camera?: Camera;
}

/** What to call after each render of a scene that has our callback. */
const renderListeners = new WeakMap<SceneContext, Set<() => void>>();

/**
 * Lite's only frame hook runs before the render, ahead of the camera controls, and can't be removed. So
 * a scene gets one callback for good, which holds nothing but its listeners. They are called from
 * a microtask, which runs once Lite has submitted the frame.
 */
function listenToRenders(scene: SceneContext): Set<() => void> {
  const listeners = new Set<() => void>();
  const notify = (): void => listeners.forEach((listener) => listener());
  onBeforeRender(scene, () => {
    if (listeners.size > 0) queueMicrotask(notify);
  });
  renderListeners.set(scene, listeners);
  return listeners;
}

const FULL_VIEWPORT = { x: 0, y: 0, width: 1, height: 1 };

/** Projector for a Babylon Lite scene. It only reads the scene. */
export function createBabylonLiteProjector(options: BabylonLiteProjectorOptions): SceneProjector {
  const { scene } = options;
  const { canvas } = scene.surface;
  if (!("clientWidth" in canvas)) {
    throw new Error("@uptimizr/overlay: the scene renders to an OffscreenCanvas, not to the page.");
  }

  const tracker = createViewTracker(canvas);
  const view = new Float64Array(16);
  const listeners = new Set<() => void>();
  let disposed = false;

  function read(): void {
    const camera = options.camera ?? scene.camera;
    if (disposed || !camera) return;
    // With `useFloatingOrigin` the view matrix leaves out where the camera is, so it is put in here.
    const world = camera.worldMatrix as unknown as ArrayLike<number>;
    view.set(getViewMatrix(camera) as unknown as ArrayLike<number>);
    for (let row = 0; row < 3; row++) {
      let moved = 0;
      for (let axis = 0; axis < 3; axis++) moved -= view[axis * 4 + row]! * world[12 + axis]!;
      view[12 + row] = moved;
    }
    // A right-handed build (`babylon-lite-rh`) negates the forward row of the view matrix. Marks are
    // left-handed, so the mirror goes into the matrix. View space looks down +Z in both builds.
    const forward = view[2]! * world[8]! + view[6]! * world[9]! + view[10]! * world[10]!;
    if (forward < 0) for (let row = 0; row < 3; row++) view[8 + row] = -view[8 + row]!;
    const aspect = getEffectiveAspectRatio(camera, canvas.width, canvas.height);
    // Viewports are fractions measured from the bottom left, as in Babylon.js.
    const { x, y, width, height } = camera.viewport ?? FULL_VIEWPORT;
    tracker.update({
      view,
      projection: getProjectionMatrix(camera, aspect) as unknown as ArrayLike<number>,
      viewport: [x, 1 - y - height, width, height],
      rightHanded: false, // not any more, see above
      halfZRange: true,
    });
  }

  function afterRender(): void {
    read();
    for (const cb of listeners) cb();
  }
  const sceneListeners = renderListeners.get(scene) ?? listenToRenders(scene);
  sceneListeners.add(afterRender);
  read(); // an app that renders on demand may not render again soon

  return {
    canvas,
    project: tracker.project,
    viewVersion() {
      read();
      return tracker.version();
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      disposed = true;
      sceneListeners.delete(afterRender);
      listeners.clear();
    },
  };
}
