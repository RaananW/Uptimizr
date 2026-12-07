import { createLabelLayer, type LabelLayerOptions } from "@uptimizr/overlay";
import { isPointerEvent, type ReplayLayer } from "./replayLayer.js";
import type { PointerPosition, VisitorView } from "./visitorView.js";

/** The name of the mesh the visitor points at, or used last, at the point they touched. */
export function createMeshLabelLayer(view: VisitorView, options?: LabelLayerOptions): ReplayLayer {
  const label = createLabelLayer(options);
  let mesh: string | undefined;
  let position: PointerPosition = {};
  let dirty = false;

  return {
    apply(event) {
      if (isPointerEvent(event)) {
        mesh = event.hitMesh;
        position = event;
      } else if (event.type === "mesh_interaction") {
        mesh = event.mesh;
        // Without a point of its own it happened at the pointer.
        if (event.point) position = { hitPoint: event.point };
      } else {
        return;
      }
      dirty = true;
    },
    reset() {
      mesh = undefined;
      position = {};
      dirty = true;
    },
    isDirty: () => dirty,
    draw(ctx, projector, nowMs) {
      dirty = false;
      const at = mesh && view.inScene(position, projector.canvas);
      if (mesh && at) label.set(at, mesh);
      else label.clear();
      label.draw(ctx, projector, nowMs);
    },
  };
}
