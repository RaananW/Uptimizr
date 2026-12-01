// What both flow backends share above the engine: the framing for the current
// mode, and the content of one repaint. Engine-free.

import {
  aggregateContent,
  frameAggregate,
  TWO_STAGE_HOME,
  twoStageContent,
  type AggregateFraming,
  type FlowContent,
  type FlowHome,
} from "./model";
import type { FlowData } from "./types";

/** The frozen framing of one scene build. */
export interface FlowFraming {
  home: FlowHome;
  /** Aggregate mode only: the source dome and size scale. */
  aggregate: AggregateFraming | null;
}

export function frameFlow(twoStage: boolean, data: FlowData): FlowFraming {
  if (twoStage) return { home: TWO_STAGE_HOME, aggregate: null };
  const aggregate = frameAggregate(data.proxyMeshes, data.meshCounts);
  return { home: aggregate.home, aggregate };
}

export function flowContent(framing: FlowFraming, gridSize: number, data: FlowData): FlowContent {
  if (!framing.aggregate) {
    return twoStageContent(data.twoStage, {
      standpoint: data.standpointFocus,
      source: data.sourceFocus,
      mesh: data.meshFocus,
    });
  }
  return aggregateContent(framing.aggregate, {
    links: data.links,
    proxies: data.proxyMeshes,
    meshCounts: data.meshCounts,
    gridSize,
    sourceFocus: data.sourceFocus,
    meshFocus: data.meshFocus,
    selectedStandpoint: data.selectedStandpoint,
  });
}
