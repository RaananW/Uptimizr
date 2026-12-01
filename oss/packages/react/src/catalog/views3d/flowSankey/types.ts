// The contract between the flow view and its two render backends.
// Type-only: importing this file loads no engine.

import type { FlowLink, SceneProxyMesh } from "../../../api";
import type { FlowStandpoint, TwoStageGraph } from "../../lib/flowGraph";
import type { OrbitPanelScene, PanelSceneInputsBase } from "../../render/panelTypes";

/** The latest links, graph and gates, read through refs so changes never rebuild the scene. */
export interface FlowData {
  links: readonly FlowLink[];
  twoStage: TwoStageGraph;
  proxyMeshes: readonly SceneProxyMesh[];
  meshCounts: readonly (readonly [string, number])[];
  meshFocus: string;
  sourceFocus: string;
  standpointFocus: string;
  selectedStandpoint: FlowStandpoint | null;
}

/** What a backend needs to build the scene. `twoStage` and `gridSize` are structural. */
export interface FlowSceneInputs extends PanelSceneInputsBase {
  twoStage: boolean;
  gridSize: number;
  data: () => FlowData;
}

/** A backend module's entry point. */
export type BuildFlowScene = (inputs: FlowSceneInputs) => Promise<OrbitPanelScene>;
