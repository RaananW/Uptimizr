// The contract between the gaze-vs-click divergence view and its two render
// backends. Type-only: importing this file loads no engine.

import type { SceneProxyMesh, WorldHeatmapBin } from "../../../api";
import type { OrbitPanelScene, PanelSceneInputsBase } from "../../render/panelTypes";
import type { LayerMode } from "./model";

/** The latest panel data and layer mode, read through refs so changes never rebuild the scene. */
export interface DivergenceData {
  gazeVoxels: readonly WorldHeatmapBin[];
  clickVoxels: readonly WorldHeatmapBin[];
  proxyMeshes: readonly SceneProxyMesh[];
  mode: LayerMode;
}

/** What a backend needs to build the scene. */
export interface DivergenceSceneInputs extends PanelSceneInputsBase {
  cellSize: number;
  data: () => DivergenceData;
}

/** A backend module's entry point. */
export type BuildDivergenceScene = (inputs: DivergenceSceneInputs) => Promise<OrbitPanelScene>;
