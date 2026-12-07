import type { OverlayLayer } from "@uptimizr/overlay";
import type { AnyEvent } from "@uptimizr/schema";

/**
 * An overlay layer fed by the events of a replay. A seek applies every earlier
 * event again, so `apply()` only remembers; the work happens in `draw()`, once
 * per frame.
 */
export interface ReplayLayer extends OverlayLayer {
  apply(event: AnyEvent): void;
  /** Playback starts over, e.g. for a backward seek. Forget everything. */
  reset(): void;
}

/** Where playback is, for layers that depend on it. */
export interface ReplayClock {
  /** The playhead as an event timestamp. */
  readonly ts: number;
  readonly speed: number;
}

/** The events that carry a pointer position. */
export type PointerEvent = Extract<
  AnyEvent,
  { type: "pointer_move" | "pointer_click" | "pointer_down" | "pointer_up" }
>;

export function isPointerEvent(event: AnyEvent): event is PointerEvent {
  switch (event.type) {
    case "pointer_move":
    case "pointer_click":
    case "pointer_down":
    case "pointer_up":
      return true;
    default:
      return false;
  }
}
