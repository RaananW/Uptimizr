import type { AppBase, Entity } from "playcanvas";
import type { SceneProjector } from "../types.js";
import { createViewTracker } from "./view.js";

export interface PlayCanvasProjectorOptions {
  app: AppBase;
  /** The entity with the camera component to project with. */
  camera: Entity;
}

/**
 * Projector for a PlayCanvas app. It only reads the scene, and imports no engine code.
 *
 * It follows `postrender`, which comes after each render. `frameend` also comes when an app with
 * `autoRender` off has moved the camera but not rendered it.
 */
export function createPlayCanvasProjector(options: PlayCanvasProjectorOptions): SceneProjector {
  const { app, camera } = options;
  const { canvas } = app.graphicsDevice;
  if (!camera.camera) {
    throw new Error(`@uptimizr/overlay: the entity "${camera.name}" has no camera component.`);
  }

  const tracker = createViewTracker(canvas);
  const listeners = new Set<() => void>();

  function read(): void {
    if (!camera.camera) return; // removed, or the entity was destroyed
    const { rect, projectionMatrix } = camera.camera; // rect: x, y from the bottom, width, height
    tracker.update({
      view: viewMatrix(camera),
      projection: projectionMatrix.data,
      viewport: [rect.x, 1 - rect.y - rect.w, rect.z, rect.w],
      rightHanded: true,
      halfZRange: false, // also with WebGPU, for which the renderer converts it later
    });
  }

  function afterRender(): void {
    read();
    for (const cb of listeners) cb();
  }
  app.on("postrender", afterRender);
  read(); // an app that renders on demand may not render again soon

  return {
    canvas,
    project: tracker.project,
    viewVersion: tracker.version,
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      app.off("postrender", afterRender);
      listeners.clear();
    },
  };
}

/**
 * World to view, from the position and the direction only, as the renderer does it. The camera's own
 * `viewMatrix` (and with it `worldToScreen`) also has the scale of its parents.
 */
function viewMatrix(camera: Entity): number[] {
  const { right: r, up: u, forward: f } = camera;
  const p = camera.getPosition();
  return [
    ...[r.x, u.x, -f.x, 0],
    ...[r.y, u.y, -f.y, 0],
    ...[r.z, u.z, -f.z, 0],
    ...[-r.dot(p), -u.dot(p), f.dot(p), 1],
  ];
}
