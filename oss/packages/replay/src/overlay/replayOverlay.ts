import {
  createScreenOverlay,
  type DotLayerOptions,
  type HeatLayerOptions,
  type LabelLayerOptions,
  type RippleLayerOptions,
  type SceneProjector,
} from "@uptimizr/overlay";
import type { AnyEvent } from "@uptimizr/schema";
import { createClickLayer } from "./clicks.js";
import { createCursorLayer } from "./cursor.js";
import { createHeatSoFarLayer } from "./heat.js";
import { createMeshLabelLayer } from "./meshLabel.js";
import type { ReplayClock, ReplayLayer } from "./replayLayer.js";
import { createVisitorView } from "./visitorView.js";

/** What to draw over the scene. Everything is off by default; `true` uses the default look. */
export interface ReplayOverlayOptions {
  /** A dot at the visitor's pointer. */
  cursor?: boolean | DotLayerOptions;
  /** A ripple at each click. */
  clicks?: boolean | RippleLayerOptions;
  /** The name of the mesh the visitor points at, or used last. */
  meshLabel?: boolean | LabelLayerOptions;
  /** Heat where the pointer has been so far. */
  heat?: boolean | HeatLayerOptions;
}

export interface ReplayOverlay {
  apply(event: AnyEvent): void;
  reset(): void;
  dispose(): void;
}

/** Draws a replay's layers over the scene. The caller keeps the projector. */
export function createReplayOverlay(
  projector: SceneProjector,
  options: ReplayOverlayOptions,
  clock: ReplayClock,
): ReplayOverlay {
  const view = createVisitorView();
  const layers: ReplayLayer[] = []; // from back to front
  const look = <T extends object>(option: true | T): T | undefined =>
    option === true ? undefined : option;

  if (options.heat) layers.push(createHeatSoFarLayer(look(options.heat)));
  if (options.clicks) layers.push(createClickLayer(view, clock, look(options.clicks)));
  if (options.cursor) layers.push(createCursorLayer(view, look(options.cursor)));
  if (options.meshLabel) layers.push(createMeshLabelLayer(view, look(options.meshLabel)));

  const overlay = layers.length > 0 ? createScreenOverlay(projector) : undefined;
  for (const layer of layers) overlay?.addLayer(layer);

  return {
    apply(event) {
      view.apply(event);
      for (const layer of layers) layer.apply(event);
    },
    reset() {
      view.reset();
      for (const layer of layers) layer.reset();
    },
    dispose: () => overlay?.dispose(),
  };
}
