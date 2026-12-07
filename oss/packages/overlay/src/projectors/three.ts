import type { SceneProjector } from "../types.js";
import { createViewTracker } from "./view.js";

// Structural views of the three.js objects, so that `three` stays an optional peer dependency.

/** A `THREE.Scene`. */
export interface ThreeProjectorScene {
  onAfterRender: (...args: never[]) => void;
}

/** A `THREE.PerspectiveCamera` or `THREE.OrthographicCamera`. */
export interface ThreeProjectorCamera {
  readonly matrixWorldInverse: { readonly elements: ArrayLike<number> };
  readonly projectionMatrix: { readonly elements: ArrayLike<number> };
  readonly coordinateSystem?: number;
  readonly reversedDepth?: boolean;
}

/** A `THREE.WebGLRenderer` or `THREE.WebGPURenderer`. */
export interface ThreeProjectorRenderer {
  readonly domElement: HTMLCanvasElement;
  readonly isWebGLRenderer?: boolean;
  getRenderTarget(): object | null;
  getSize(target: SizeTarget): unknown;
  getViewport(target: ViewportTarget): unknown;
}

interface SizeTarget {
  set(width: number, height: number): unknown;
}
interface ViewportTarget {
  /** A `Vector4` holding x, y, width and height. */
  copy(v: { x: number; y: number; z: number; w: number }): unknown;
}

export interface ThreeProjectorOptions {
  scene: ThreeProjectorScene;
  /** The camera the scene is rendered with. three.js does not keep it on the scene. */
  camera: ThreeProjectorCamera;
  renderer: ThreeProjectorRenderer;
}

/** `THREE.WebGPUCoordinateSystem`, whose clip-space depth runs from 0 to 1. */
const WEBGPU_COORDINATE_SYSTEM = 2001;

/**
 * Projector for a three.js scene, for both `WebGLRenderer` and `WebGPURenderer`.
 *
 * Both renderers call `scene.onAfterRender(renderer, scene, camera)` after every render. The
 * projector wraps that callback, calls the host's own one first and puts it back on `dispose()`.
 *
 * Only renders of this camera to the canvas count as frames. A post-processing chain renders the
 * scene into a target instead, and a host can assign `onAfterRender` again and drop the wrapper. So
 * `viewVersion()` also reads the camera, and an overlay, which asks on every animation frame, then
 * follows without a frame callback.
 */
export function createThreeProjector(options: ThreeProjectorOptions): SceneProjector {
  const { scene, camera, renderer } = options;
  const canvas = renderer.domElement;
  const tracker = createViewTracker(canvas);
  const listeners = new Set<() => void>();
  let disposed = false;

  // The two getters write into a Vector2 and a Vector4; these stand in for them.
  const size = {
    width: 0,
    height: 0,
    set(width: number, height: number) {
      Object.assign(size, { width, height });
    },
  };
  const box = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    copy({ x, y, z: width, w: height }: { x: number; y: number; z: number; w: number }) {
      Object.assign(box, { x, y, width, height });
    },
  };
  let viewport: readonly [number, number, number, number] = [0, 0, 1, 1];

  /** Split views change the renderer's viewport between renders, so it is read right after ours. */
  function readViewport(): void {
    renderer.getSize(size);
    renderer.getViewport(box);
    if (!(size.width > 0 && size.height > 0)) return;
    // WebGLRenderer measures y from the bottom, WebGPURenderer from the top.
    const top = renderer.isWebGLRenderer ? size.height - box.y - box.height : box.y;
    viewport = [
      box.x / size.width,
      top / size.height,
      box.width / size.width,
      box.height / size.height,
    ];
  }

  function readCamera(): void {
    tracker.update({
      view: camera.matrixWorldInverse.elements,
      projection: camera.projectionMatrix.elements,
      viewport,
      rightHanded: true,
      halfZRange:
        camera.coordinateSystem === WEBGPU_COORDINATE_SYSTEM || camera.reversedDepth === true,
    });
  }

  const hadOwnCallback = Object.hasOwn(scene, "onAfterRender");
  const hostCallback = scene.onAfterRender;

  function afterRender(this: unknown, ...args: never[]): void {
    hostCallback.apply(this, args);
    const [usedRenderer, , usedCamera] = args as unknown[];
    if (disposed || usedRenderer !== renderer || usedCamera !== camera) return;
    // The fourth argument can't tell: WebGLRenderer omits it, and WebGPURenderer passes its internal
    // target when it applies tone mapping on the way to the canvas.
    if (renderer.getRenderTarget() !== null) return;
    readViewport();
    readCamera();
    for (const cb of listeners) cb();
  }

  scene.onAfterRender = afterRender;
  readViewport();
  readCamera(); // an app that renders on demand may not render again soon

  return {
    canvas,
    project: tracker.project,
    viewVersion() {
      if (!disposed) readCamera();
      return tracker.version();
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      // If someone replaced the callback after us, theirs stays. It may call ours, which from now on
      // only passes the call on to the host's original.
      if (scene.onAfterRender !== afterRender) return;
      if (hadOwnCallback) scene.onAfterRender = hostCallback;
      else Reflect.deleteProperty(scene, "onAfterRender"); // back to the empty prototype method
    },
  };
}
