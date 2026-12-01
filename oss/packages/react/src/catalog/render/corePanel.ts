// Shared Babylon core (WebGL) host for a 3D dashboard panel: the fallback
// counterpart of `./litePanel` (ADR 0056).
//
// Owns what every core panel needs: the engine on the panel's canvas, a scene
// with a hemispheric light, an orbit camera with the dashboard's control
// conventions (no wheel zoom, double-click focus), render-on-demand, resize, mesh
// hover labels, and teardown. A panel adds its own meshes to `scene` and calls
// `invalidate()` when it repaints data.
//
// Only ever loaded through a dynamic import, and only when the panel falls back to
// core, so core never reaches a WebGPU browser or the initial bundle.

import { Engine } from "@babylonjs/core/Engines/engine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { Vector3, Color4 } from "@babylonjs/core/Maths/math.js";
// Side-effect: augments Mesh.prototype with thinInstance* methods.
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
// Side-effect: registers Babylon's `Ray` so `scene.pick()` (hover overlay)
// works; deep imports tree-shake it out otherwise.
import "@babylonjs/core/Culling/ray.js";

import { PANEL_ENGINE_OPTIONS } from "../lib/engineOptions";
import { attachDoubleClickFocus, disableWheelZoom, resetFocus, stepZoom } from "../lib/orbitZoom";
import { CLEAR_RGBA } from "../lib/panelScene";
import { renderOnDemand } from "../lib/renderOnDemand";
import { attachMeshHover, type HoverTip } from "../lib/sceneHover";

/** Orbit pose: what the camera starts at and what "reset view" returns to. */
export interface CoreOrbitPose {
  target: readonly [number, number, number];
  alpha: number;
  beta: number;
  radius: number;
}

/** Options for {@link createCorePanel}. */
export interface CorePanelOptions {
  canvas: HTMLCanvasElement;
  /** The panel's wrapping element (input there starts frames). */
  inputTarget: HTMLElement;
  home: CoreOrbitPose;
  /** Camera/light name prefix, for debugging. */
  name: string;
  /** Hemispheric light direction (default `[0.4, 1, 0.3]`). */
  lightDirection?: [number, number, number];
  /** Orbit radius limits `[lower, upper]` (default: none). */
  radiusLimits?: readonly [number, number];
  onHover: (tip: HoverTip | null) => void;
}

/** A running core panel scene. */
export interface CorePanel {
  readonly engine: Engine;
  readonly scene: Scene;
  readonly camera: ArcRotateCamera;
  invalidate(): void;
  zoom(factor: number): void;
  resetView(): void;
  dispose(): void;
}

/** Start a core panel on `options.canvas`. */
export function createCorePanel(options: CorePanelOptions): CorePanel {
  const { canvas, inputTarget, home, name, onHover } = options;
  const engine = new Engine(canvas, true, PANEL_ENGINE_OPTIONS);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(...CLEAR_RGBA);

  const target = new Vector3(...home.target);
  const camera = new ArcRotateCamera(
    `${name}-cam`,
    home.alpha,
    home.beta,
    home.radius,
    target,
    scene,
  );
  camera.attachControl(canvas, true);
  if (options.radiusLimits) {
    camera.lowerRadiusLimit = options.radiusLimits[0];
    camera.upperRadiusLimit = options.radiusLimits[1];
  }
  disableWheelZoom(camera);
  const homePose = { target, alpha: home.alpha, beta: home.beta, radius: home.radius };
  new HemisphericLight(
    `${name}-light`,
    new Vector3(...(options.lightDirection ?? [0.4, 1, 0.3])),
    scene,
  );

  const rendering = renderOnDemand(engine, scene, inputTarget);
  const onResize = () => engine.resize();
  window.addEventListener("resize", onResize);
  const detachHover = attachMeshHover(scene, canvas, onHover);
  const detachFocus = attachDoubleClickFocus(scene, canvas, camera);

  return {
    engine,
    scene,
    camera,
    invalidate: () => rendering.invalidate(),
    zoom: (factor) => stepZoom(camera, factor),
    resetView: () => resetFocus(camera, homePose),
    dispose() {
      window.removeEventListener("resize", onResize);
      detachHover();
      detachFocus();
      scene.dispose();
      rendering.dispose();
      engine.dispose();
    },
  };
}
