// The contract between the world heatmap view and its two render backends.
// Type-only: importing this file loads no engine.

import type { SceneProxyMesh, WorldHeatmapBin } from "../../../api";
import type { HoverTip } from "../../lib/sceneHover";
import type { MarkerShape } from "./model";

/** The latest panel data, read through refs so live refreshes never rebuild the scene. */
export interface WorldHeatmapData {
  voxels: readonly WorldHeatmapBin[];
  proxyMeshes: readonly SceneProxyMesh[];
  voxelLabels: readonly (string | null)[] | undefined;
}

/** What a backend needs to build the scene. */
export interface WorldHeatmapSceneInputs {
  canvas: HTMLCanvasElement;
  /** The panel's wrapping element (input there starts frames). */
  inputTarget: HTMLElement;
  cellSize: number;
  markerShape: MarkerShape;
  data: () => WorldHeatmapData;
  onHover: (tip: HoverTip | null) => void;
}

/** A built world heatmap scene, whichever engine draws it. */
export interface WorldHeatmapScene {
  /** Repaint voxels (and rebuild the proxy backdrop if the scene changed) in place. */
  sync(): void;
  zoom(factor: number): void;
  resetView(): void;
  dispose(): void;
}

/** A backend module's entry point. */
export type BuildWorldHeatmapScene = (
  inputs: WorldHeatmapSceneInputs,
) => Promise<WorldHeatmapScene>;
