import { createDotLayer, type DotLayerOptions } from "@uptimizr/overlay";
import { isPointerEvent, type PointerEvent, type ReplayLayer } from "./replayLayer.js";
import type { VisitorView } from "./visitorView.js";

/** The visitor's pointer, where the newest pointer event put it. */
export function createCursorLayer(view: VisitorView, options?: DotLayerOptions): ReplayLayer {
  const dot = createDotLayer(options);
  let pointer: PointerEvent | undefined;
  let dirty = false;

  return {
    apply(event) {
      if (!isPointerEvent(event)) return;
      pointer = event;
      dirty = true;
    },
    reset() {
      pointer = undefined;
      dirty = true;
    },
    isDirty: () => dirty,
    draw(ctx, projector, nowMs) {
      dirty = false;
      // Resolved on every draw, because the viewer's canvas can change its shape.
      const at = pointer && view.onCanvas(pointer, projector.canvas);
      if (at) dot.set(at);
      else dot.clear();
      dot.draw(ctx, projector, nowMs);
    },
  };
}
