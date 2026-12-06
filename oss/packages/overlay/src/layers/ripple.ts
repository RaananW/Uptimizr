import type { OverlayLayer, OverlayPoint } from "../types.js";
import { locate } from "./locate.js";

export interface RippleLayerOptions {
  /** CSS color. Default `#ff3d71`. */
  color?: string;
  /** Final radius in CSS pixels. Default 28. */
  radius?: number;
  /** How long a ripple lasts. Default 700. */
  durationMs?: number;
}

export interface RippleLayer extends OverlayLayer {
  /** Starts a ripple now. */
  add(point: OverlayPoint): void;
  clear(): void;
}

/** Rings that grow and fade, such as replayed clicks. */
export function createRippleLayer(options: RippleLayerOptions = {}): RippleLayer {
  const { color = "#ff3d71", radius = 28, durationMs = 700 } = options;
  let ripples: { point: OverlayPoint; startMs: number }[] = [];
  let dirty = false;

  const dropFinished = (nowMs: number): void => {
    ripples = ripples.filter(({ startMs }) => nowMs - startMs < durationMs);
  };

  return {
    add(point) {
      const startMs = performance.now();
      dropFinished(startMs); // a hidden overlay does not draw, so it would not drop them
      ripples.push({ point, startMs });
    },
    clear() {
      if (ripples.length > 0) dirty = true;
      ripples = [];
    },
    // Still true on the frame after the last ripple ends, which wipes it.
    isDirty: () => dirty || ripples.length > 0,
    draw(ctx, projector, nowMs) {
      dirty = false;
      dropFinished(nowMs);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      for (const { point, startMs } of ripples) {
        const at = locate(point, projector);
        if (!at) continue;
        const t = Math.max(0, (nowMs - startMs) / durationMs);
        ctx.globalAlpha = 1 - t;
        ctx.beginPath();
        ctx.arc(at.x, at.y, radius * (1 - (1 - t) ** 2), 0, Math.PI * 2); // ease out
        ctx.stroke();
      }
    },
  };
}
