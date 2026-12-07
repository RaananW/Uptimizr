import { createHeatLayer, type HeatLayerOptions } from "@uptimizr/overlay";
import { createHeatPoints } from "./heatPoints.js";
import type { ReplayLayer } from "./replayLayer.js";

/**
 * Every point is projected again in each frame in which the camera moved, and during a replay
 * that is most of them. This many take about 2 ms.
 */
const MAX_POINTS = 2000;

/**
 * Where the pointer has been up to the playhead: the hit points of moves and clicks. A position
 * without one is left out, since it says nothing about the scene once the camera has moved.
 * `pointer_down` and `pointer_up` are too, or every click would count three times.
 */
export function createHeatSoFarLayer(options?: HeatLayerOptions): ReplayLayer {
  const heat = createHeatLayer(options);
  const points = createHeatPoints(MAX_POINTS);
  let changed = false;

  return {
    apply(event) {
      if (event.type !== "pointer_move" && event.type !== "pointer_click") return;
      if (!event.hitPoint) return;
      points.add(event.hitPoint);
      changed = true;
    },
    reset() {
      points.clear();
      changed = true;
    },
    isDirty: () => changed,
    draw(ctx, projector, nowMs) {
      if (changed) {
        changed = false;
        heat.clear();
        points.forEach((point, weight) => heat.add(point, weight));
      }
      heat.draw(ctx, projector, nowMs);
    },
  };
}
