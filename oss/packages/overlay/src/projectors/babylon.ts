import type { Camera, Scene } from "@babylonjs/core";
import type { SceneProjector } from "../types.js";
import { createViewTracker } from "./view.js";

export interface BabylonProjectorOptions {
  scene: Scene;
  /**
   * Camera to project with. Defaults to the camera the scene renders with: the first of
   * `scene.activeCameras` if there are any, else `scene.activeCamera`, looked up on every frame.
   */
  camera?: Camera;
}

/** Projector for a Babylon.js scene. It only reads the scene, and imports no engine code. */
export function createBabylonProjector(options: BabylonProjectorOptions): SceneProjector {
  const { scene } = options;
  const engine = scene.getEngine();
  const canvas = engine.getRenderingCanvas();
  if (!canvas) throw new Error("@uptimizr/overlay: the Babylon engine has no rendering canvas.");

  const tracker = createViewTracker(canvas);
  const listeners = new Set<() => void>();

  function read(): void {
    const camera = options.camera ?? scene.activeCameras?.[0] ?? scene.activeCamera;
    if (!camera) return;
    // Viewports are fractions measured from the bottom left. As fractions of the CSS size they hold
    // whatever the hardware scaling level makes of the render size.
    const { x, y, width, height } = camera.viewport;
    tracker.update({
      view: camera.getViewMatrix().m,
      projection: camera.getProjectionMatrix().m,
      viewport: [x, 1 - y - height, width, height],
      rightHanded: scene.useRightHandedSystem,
      halfZRange: engine.isNDCHalfZRange,
    });
  }

  const observer = scene.onAfterRenderObservable.add(() => {
    read();
    for (const cb of listeners) cb();
  });
  read(); // a scene that renders on demand may not render again soon

  return {
    canvas,
    project: tracker.project,
    viewVersion: tracker.version,
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      scene.onAfterRenderObservable.remove(observer);
      listeners.clear();
    },
  };
}
