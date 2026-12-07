import type { OverlayLayer, OverlayPoint } from "../types.js";
import { locate } from "./locate.js";

export interface LabelLayerOptions {
  /** CSS text color. Default white. */
  color?: string;
  /** CSS background color. Default a translucent near-black. */
  background?: string;
}

export interface LabelLayer extends OverlayLayer {
  set(point: OverlayPoint, text: string): void;
  clear(): void;
}

const HEIGHT = 22;
const PADDING = 8;
/** Space between the point and the label above it. */
const GAP = 12;

/** One line of text above a point, such as the name of the mesh being used. */
export function createLabelLayer(options: LabelLayerOptions = {}): LabelLayer {
  const { color = "#fff", background = "rgba(17, 24, 39, 0.85)" } = options;
  let label: { point: OverlayPoint; text: string } | null = null;
  let dirty = false;

  return {
    set(point, text) {
      label = { point, text };
      dirty = true;
    },
    clear() {
      label = null;
      dirty = true;
    },
    isDirty: () => dirty,
    draw(ctx, projector) {
      dirty = false;
      const at = label && locate(label.point, projector);
      if (!label || !at) return;
      ctx.font = "12px system-ui, sans-serif";
      ctx.textBaseline = "middle";
      const width = ctx.measureText(label.text).width + PADDING * 2;
      // Centered above the point, below it when there is no room, and never past the sides.
      const left = Math.max(0, Math.min(at.x - width / 2, projector.canvas.clientWidth - width));
      const above = at.y - GAP - HEIGHT;
      const top = above >= 0 ? above : at.y + GAP;
      ctx.fillStyle = background;
      ctx.beginPath();
      ctx.roundRect(left, top, width, HEIGHT, 4);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.fillText(label.text, left + PADDING, top + HEIGHT / 2);
    },
  };
}
