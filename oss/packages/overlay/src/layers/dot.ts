import type { OverlayLayer, OverlayPoint } from "../types.js";
import { locate } from "./locate.js";

export interface DotLayerOptions {
  /** CSS color. Default `#ff3d71`. */
  color?: string;
  /** Radius in CSS pixels. Default 6. */
  radius?: number;
}

export interface DotLayer extends OverlayLayer {
  set(point: OverlayPoint): void;
  clear(): void;
}

/** One dot that moves, such as a replayed cursor. */
export function createDotLayer(options: DotLayerOptions = {}): DotLayer {
  const { color = "#ff3d71", radius = 6 } = options;
  let point: OverlayPoint | null = null;
  let dirty = false;

  return {
    set(next) {
      point = next;
      dirty = true;
    },
    clear() {
      point = null;
      dirty = true;
    },
    isDirty: () => dirty,
    draw(ctx, projector) {
      dirty = false;
      const at = point && locate(point, projector);
      if (!at) return;
      ctx.beginPath();
      ctx.arc(at.x, at.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#fff"; // readable on any background
      ctx.stroke();
    },
  };
}
