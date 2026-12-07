import { createRippleLayer, type RippleLayerOptions } from "@uptimizr/overlay";
import type { PointerEvent, ReplayClock, ReplayLayer } from "./replayLayer.js";
import type { VisitorView } from "./visitorView.js";

/**
 * A ripple for each click that has just played.
 *
 * A seek, or the jump to the live edge, plays everything before it at once. So a click gets
 * its ripple only if normal playback would still be showing it: if the playhead passed it
 * less than one ripple ago, at the current speed.
 */
export function createClickLayer(
  view: VisitorView,
  clock: ReplayClock,
  options: RippleLayerOptions = {},
): ReplayLayer {
  const { durationMs = 700 } = options;
  const ripples = createRippleLayer({ ...options, durationMs });
  /** Applied since the last draw. */
  let played: PointerEvent[] = [];
  /** Where the playhead was at the last draw. */
  let drawnTs = -Infinity;

  return {
    apply(event) {
      if (event.type === "pointer_click") played.push(event);
    },
    reset() {
      played = [];
      ripples.clear();
    },
    isDirty: (nowMs) => played.length > 0 || ripples.isDirty!(nowMs),
    draw(ctx, projector, nowMs) {
      const oldest = clock.ts - durationMs * clock.speed;
      if (drawnTs < oldest) ripples.clear(); // jumped ahead, past every click on show
      drawnTs = clock.ts;
      for (const click of played) {
        const at = click.ts > oldest && view.inScene(click, projector.canvas);
        if (at) ripples.add(at);
      }
      played = [];
      ripples.draw(ctx, projector, nowMs);
    },
  };
}
