// Shared Babylon Lite host for a 3D dashboard panel.
//
// Owns everything a panel needs that isn't panel-specific: a surface of the
// page's shared WebGPU engine on the panel's canvas (see `./liteEngine`), a
// scene with a hemispheric light, an orbit camera with the
// dashboard's control conventions, render-on-demand, resize, a picking ray, and
// teardown. A panel adds its own meshes to `scene` and calls `invalidate()` when
// it repaints data.
//
// Only ever loaded through a dynamic import (see `./backend`), so Lite stays out
// of the initial bundle.

import {
  addToScene,
  attachControl,
  createArcRotateCamera,
  createHemisphericLight,
  createPickingRay,
  createSceneContext,
  disposeScene,
  getViewProjectionMatrix,
  registerScene,
  renderFrame,
  resizeSurface,
  unregisterScene,
  vec3,
} from "@babylonjs/lite";
import type { ArcRotateCamera, EngineContext, SceneContext, SurfaceContext } from "@babylonjs/lite";

import { ACTIVE_FRAMES, IDLE_RENDER_MS } from "../lib/renderOnDemand";
import type { PickRay } from "../lib/rayPick";
import { acquireLiteSurface } from "./liteEngine";

/** Orbit pose: what the camera starts at and what "reset view" returns to. */
export interface LiteOrbitPose {
  target: readonly [number, number, number];
  alpha: number;
  beta: number;
  radius: number;
}

/** Options for {@link createLitePanel}. */
export interface LitePanelOptions {
  canvas: HTMLCanvasElement;
  /**
   * The panel's wrapping element. Input on it (including the panel's HTML zoom
   * buttons) starts frames, and its capture-phase wheel listener keeps the
   * camera from hijacking page scroll.
   */
  inputTarget: HTMLElement;
  home: LiteOrbitPose;
  clearColor: readonly [number, number, number, number];
  /** Hemispheric light direction (default `[0.4, 1, 0.3]`, as the core panels). */
  lightDirection?: [number, number, number];
  /** Orbit radius limits `[lower, upper]` (default: none). */
  radiusLimits?: readonly [number, number];
}

/** A running Lite panel scene. */
export interface LitePanel {
  readonly engine: EngineContext;
  readonly scene: SceneContext;
  readonly camera: ArcRotateCamera;
  /** Something changed that the host can't see (a data repaint): render it. */
  invalidate(): void;
  /** Run `cb` before every rendered frame (e.g. to rescale markers with zoom). */
  beforeFrame(cb: () => void): void;
  /**
   * Run `cb` on every animation frame, rendered or not, before the render
   * decision. Animated content (a replay playing) calls `invalidate()` from it.
   */
  onTick(cb: (now: number) => void): void;
  /** Run `cb` after every rendered frame (e.g. to place HTML labels). */
  afterRender(cb: () => void): void;
  /** Turn the orbit controls off (another camera is active) or back on. */
  setOrbitControl(enabled: boolean): void;
  /** World ray through a canvas-relative point in CSS pixels. */
  rayAt(x: number, y: number): PickRay | null;
  /** Multiply the orbit radius by `factor`, clamped to the radius limits. */
  zoom(factor: number): void;
  /** Re-pivot the orbit on a world point (double-click focus). */
  setTarget(point: readonly [number, number, number]): void;
  /** Return to the home pose. */
  resetView(): void;
  /** Stop rendering, detach every listener, release the panel's surface. */
  dispose(): void;
}

/**
 * Start a Lite panel on `options.canvas`. Rejects when WebGPU can't produce a
 * device (the caller then falls back to the core backend).
 */
export async function createLitePanel(options: LitePanelOptions): Promise<LitePanel> {
  const lease = await acquireLiteSurface(options.canvas);
  try {
    return await startPanel(lease.engine, lease.surface, lease.release, options);
  } catch (err) {
    lease.release();
    throw err;
  }
}

async function startPanel(
  engine: EngineContext,
  surface: SurfaceContext,
  release: () => void,
  options: LitePanelOptions,
): Promise<LitePanel> {
  const { canvas, inputTarget, home } = options;
  const scene = createSceneContext(surface);
  const [r, g, b, a] = options.clearColor;
  scene.clearColor = { r, g, b, a };

  const camera = createArcRotateCamera(
    home.alpha,
    home.beta,
    home.radius,
    vec3(home.target[0], home.target[1], home.target[2]),
  );
  if (options.radiusLimits) {
    camera.lowerRadiusLimit = options.radiusLimits[0];
    camera.upperRadiusLimit = options.radiusLimits[1];
  }
  scene.camera = camera;
  addToScene(scene, camera);
  addToScene(scene, createHemisphericLight(options.lightDirection ?? [0.4, 1, 0.3], 1));
  // Register before attaching any listener, so a failure here leaves nothing behind.
  await registerScene(scene);
  let detachControl: (() => void) | null = attachControl(camera, canvas, scene);

  // --- render on demand -----------------------------------------------------
  // Same policy as `renderOnDemand` for the core panels: render for
  // ACTIVE_FRAMES after any change, and at least every IDLE_RENDER_MS. A change
  // is input on the panel, a resize, a data repaint (`invalidate`), or the
  // camera moving (including inertia still settling after a drag).
  let framesLeft = ACTIVE_FRAMES;
  let lastRender = -Infinity;
  let poseKey = "";
  let raf = 0;
  let disposed = false;
  const before: Array<() => void> = [];
  const ticks: Array<(now: number) => void> = [];
  const after: Array<() => void> = [];
  const invalidate = () => {
    framesLeft = ACTIVE_FRAMES;
  };
  const currentPose = () =>
    `${camera.alpha},${camera.beta},${camera.radius},${camera.target.x},${camera.target.y},${camera.target.z}`;
  const settling = () =>
    camera.inertialAlphaOffset !== 0 ||
    camera.inertialBetaOffset !== 0 ||
    camera.inertialRadiusOffset !== 0 ||
    camera.inertialPanningX !== 0 ||
    camera.inertialPanningY !== 0;

  const tick = (now: number) => {
    if (disposed) return;
    raf = requestAnimationFrame(tick);
    for (const cb of ticks) cb(now);
    const pose = currentPose();
    if (pose !== poseKey || settling()) {
      poseKey = pose;
      framesLeft = ACTIVE_FRAMES;
    }
    if (framesLeft <= 0 && now - lastRender < IDLE_RENDER_MS) return;
    if (framesLeft > 0) framesLeft -= 1;
    // Cap the step so the first frame after an idle stretch doesn't jump.
    const delta = Number.isFinite(lastRender) ? Math.min(now - lastRender, 100) : 0;
    lastRender = now;
    for (const cb of before) cb();
    resizeSurface(surface);
    renderFrame(engine, delta, [surface]);
    for (const cb of after) cb();
  };

  // --- input ------------------------------------------------------------------
  const detach: Array<() => void> = [];
  const listen = <K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
    opts: AddEventListenerOptions,
  ) => {
    target.addEventListener(type, fn, opts);
    detach.push(() => target.removeEventListener(type, fn, opts));
  };
  for (const type of ["pointerdown", "pointermove", "keydown"] as const)
    listen(inputTarget, type, invalidate, { capture: true, passive: true });
  // Lite's orbit controls zoom on wheel and call preventDefault, which would
  // hijack page scroll over every panel. Stop the event at the panel wrapper in
  // the capture phase so it never reaches the canvas; the page still scrolls.
  // Zoom stays on the panel's +/- buttons, as with the core panels.
  listen(
    inputTarget,
    "wheel",
    (e) => {
      if (e.target === canvas) e.stopPropagation();
    },
    { capture: true, passive: true },
  );
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(invalidate);
  resizeObserver?.observe(canvas);

  raf = requestAnimationFrame(tick);

  const setTarget = (p: readonly [number, number, number]) => {
    camera.target.x = p[0];
    camera.target.y = p[1];
    camera.target.z = p[2];
    invalidate();
  };

  return {
    engine,
    scene,
    camera,
    invalidate,
    beforeFrame: (cb) => {
      before.push(cb);
    },
    onTick: (cb) => {
      ticks.push(cb);
    },
    afterRender: (cb) => {
      after.push(cb);
    },
    setOrbitControl(enabled) {
      if (enabled && !detachControl) detachControl = attachControl(camera, canvas, scene);
      else if (!enabled && detachControl) {
        detachControl();
        detachControl = null;
      }
    },
    rayAt(x, y) {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (w === 0 || h === 0) return null;
      const ray = createPickingRay(x, y, getViewProjectionMatrix(camera, w / h), w, h);
      return ray ? { origin: ray.origin, direction: ray.direction } : null;
    },
    zoom(factor) {
      const lo = camera.lowerRadiusLimit ?? 0.01;
      const hi = camera.upperRadiusLimit ?? Number.POSITIVE_INFINITY;
      camera.radius = Math.min(hi, Math.max(lo, camera.radius * factor));
      invalidate();
    },
    setTarget,
    resetView() {
      camera.inertialAlphaOffset = 0;
      camera.inertialBetaOffset = 0;
      camera.inertialRadiusOffset = 0;
      camera.inertialPanningX = 0;
      camera.inertialPanningY = 0;
      setTarget(home.target);
      camera.alpha = home.alpha;
      camera.beta = home.beta;
      camera.radius = home.radius;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      for (const off of detach.splice(0)) off();
      resizeObserver?.disconnect();
      detachControl?.();
      detachControl = null;
      unregisterScene(scene);
      disposeScene(scene);
      release();
    },
  };
}
