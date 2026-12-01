// The contract between a 3D panel's React view and its render backends
// (ADR 0056). Type-only: importing this file loads no engine.

import type { HoverTip } from "../lib/sceneHover";

/** What every backend needs to build a panel scene, besides the panel's own data. */
export interface PanelSceneInputsBase {
  canvas: HTMLCanvasElement;
  /** The panel's wrapping element (input there starts frames). */
  inputTarget: HTMLElement;
  onHover: (tip: HoverTip | null) => void;
}

/** A built orbit-camera panel scene, whichever engine draws it. */
export interface OrbitPanelScene {
  /** Repaint from the latest data in place, without resetting the camera. */
  sync(): void;
  zoom(factor: number): void;
  resetView(): void;
  dispose(): void;
}
