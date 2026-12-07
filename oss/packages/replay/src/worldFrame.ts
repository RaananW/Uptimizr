import { toCanonicalAabb, toCanonicalPosition, toCanonicalQuat } from "@uptimizr/sdk-core";
import type { AnyEvent } from "@uptimizr/schema";

type Fields = Record<string, unknown>;

/** Event fields with a world-space position or direction. Both convert the same way. */
const VECTORS = ["position", "direction", "target", "hitPoint", "point", "origin"];

/** Turns an event between the right-handed and the canonical frame. */
function flip(event: AnyEvent): AnyEvent;
function flip(fields: Fields): Fields;
function flip(fields: object): object {
  const flipped: Fields = { ...fields };
  for (const key of VECTORS) {
    const value = flipped[key];
    if (Array.isArray(value)) {
      flipped[key] = toCanonicalPosition(value as [number, number, number], "right");
    }
  }
  const { rotation, bounds, ray } = flipped;
  if (rotation) flipped.rotation = toCanonicalQuat(rotation as never, "right");
  if (bounds) flipped.bounds = toCanonicalAabb(bounds as never, "right");
  if (ray) flipped.ray = flip(ray as Fields);
  return flipped;
}

/** Passes the events of a session through, all of them in the canonical frame (ADR 0018). */
export interface FrameReader {
  (event: AnyEvent): AnyEvent;
  reset(): void;
}

/**
 * Events are canonical, with one exception: before it marked its sessions with
 * `connector.worldFrame`, `@uptimizr/babylon` recorded a scene with `useRightHandedSystem` as it
 * was. Such a session is recognized by its `session_start`, and its events are converted.
 *
 * The result carries the marker, so reading a session twice converts it once.
 */
export function createFrameReader(): FrameReader {
  let rightHanded = false;

  const read = (event: AnyEvent): AnyEvent => {
    if (event.type === "session_start") {
      const { connector } = event;
      rightHanded =
        connector?.name === "babylon" &&
        connector.coordinateSystem?.handedness === "right" &&
        connector.worldFrame !== "canonical";
      return rightHanded
        ? ({ ...event, connector: { ...connector, worldFrame: "canonical" } } as AnyEvent)
        : event;
    }
    return rightHanded ? flip(event) : event;
  };
  return Object.assign(read, {
    reset() {
      rightHanded = false;
    },
  });
}
