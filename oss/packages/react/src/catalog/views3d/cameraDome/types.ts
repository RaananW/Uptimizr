// The contract between the view-direction dome view and its two render backends.
// Type-only: importing this file loads no engine.

import type { DirectionBin } from "../../../api";
import type { OrbitPanelScene, PanelSceneInputsBase } from "../../render/panelTypes";
import type { DomeMode } from "./model";

/** The latest bins and mode, read through refs so changes never rebuild the scene. */
export interface DomeData {
  bins: readonly DirectionBin[];
  gridSize: number;
  mode: DomeMode;
}

/** What a backend needs to build the scene. */
export interface DomeSceneInputs extends PanelSceneInputsBase {
  data: () => DomeData;
}

/** A backend module's entry point. */
export type BuildDomeScene = (inputs: DomeSceneInputs) => Promise<OrbitPanelScene>;
