// The contract between the click-rays view and its two render backends.
// Type-only: importing this file loads no engine.

import type { ClickRay, SceneProxyMesh } from "../../../api";
import type { OrbitPanelScene, PanelSceneInputsBase } from "../../render/panelTypes";

/** The latest panel data and gates, read through refs so changes never rebuild the scene. */
export interface ClickRaysData {
  rays: readonly ClickRay[];
  proxyMeshes: readonly SceneProxyMesh[];
  /** The viewpoint gate (`ALL` = every viewpoint). */
  focusKey: string;
  /** The mesh whose rose to draw (`ALL` = none). */
  meshFocus: string;
}

/** What a backend needs to build the scene. */
export interface ClickRaysSceneInputs extends PanelSceneInputsBase {
  cellSize: number;
  data: () => ClickRaysData;
}

/** A backend module's entry point. */
export type BuildClickRaysScene = (inputs: ClickRaysSceneInputs) => Promise<OrbitPanelScene>;
