import { fromCanonicalPosition, fromCanonicalQuat } from "@uptimizr/sdk-core";
import type { AnyEvent, CoordinateHandedness, CustomPropValue } from "@uptimizr/schema";

type Vec3 = [number, number, number];

/**
 * The host callbacks every driver takes. `onEvent` gets the event itself (ADR 0058 §9);
 * the others take its fields apart and stay until the next major version.
 */
export interface ReplayCallbackOptions {
  /**
   * Called for each replayed event, after the driver has applied it. The event is the
   * recorded one: positions are in the canonical frame (left-handed, y-up), which is also what
   * `@uptimizr/overlay` takes. Don't change it, a seek replays the same object.
   */
  onEvent?: (event: AnyEvent) => void;
  /** @deprecated Use `onEvent`. Here `hitPoint` is in the engine's own frame. */
  onPointer?: (
    screen: [number, number] | undefined,
    hitPoint: Vec3 | undefined,
    hitMesh: string | undefined,
    type: "pointer_move" | "pointer_click" | "pointer_down" | "pointer_up",
  ) => void;
  /** @deprecated Use `onEvent`. Here `point` is in the engine's own frame. */
  onMeshInteraction?: (mesh: string, kind: string, point: Vec3 | undefined) => void;
  /** @deprecated Use `onEvent`. Here the transform is in the engine's own frame. */
  onNodeTransform?: (
    nodeId: string,
    transform: {
      boneId: string | undefined;
      childPath: string | undefined;
      position: Vec3;
      rotation: [number, number, number, number];
      scale: Vec3 | undefined;
    },
    ts: number,
  ) => void;
  /** @deprecated Use `onEvent`. */
  onCustom?: (name: string, props: Record<string, CustomPropValue> | undefined, ts: number) => void;
  /** @deprecated Use `onEvent`. */
  onInputAction?: (
    input: {
      action: string;
      code: string | undefined;
      button: number | undefined;
      pressed: boolean | undefined;
      source: string | undefined;
    },
    ts: number,
  ) => void;
  /** @deprecated Use `onEvent`. */
  onLifecycle?: (
    event:
      | { type: "viewport_resize"; width: number; height: number; dpr: number | undefined }
      | { type: "visibility_change"; state: "visible" | "hidden" }
      | { type: "focus_change"; focused: boolean }
      | { type: "context_lost" }
      | { type: "context_restored" },
    ts: number,
  ) => void;
  /** @deprecated Use `onEvent`. */
  onError?: (
    error: {
      kind: "error" | "unhandledrejection";
      message: string;
      source: string | undefined;
      lineno: number | undefined;
      colno: number | undefined;
      stack: string | undefined;
    },
    ts: number,
  ) => void;
}

/**
 * Tell the host about an event the driver has applied. `handedness` is the engine's, for the
 * positional callbacks, which take converted coordinates.
 */
export function notifyHost(
  options: ReplayCallbackOptions,
  event: AnyEvent,
  handedness: CoordinateHandedness,
): void {
  callPositional(options, event, handedness);
  options.onEvent?.(event);
}

function callPositional(
  options: ReplayCallbackOptions,
  event: AnyEvent,
  handedness: CoordinateHandedness,
): void {
  const toEngine = (point: Vec3 | undefined): Vec3 | undefined =>
    point && fromCanonicalPosition(point, handedness);

  switch (event.type) {
    case "pointer_move":
    case "pointer_click":
    case "pointer_down":
    case "pointer_up":
      options.onPointer?.(event.screen, toEngine(event.hitPoint), event.hitMesh, event.type);
      break;
    case "mesh_interaction":
      options.onMeshInteraction?.(event.mesh, event.kind, toEngine(event.point));
      break;
    case "node_transform":
      options.onNodeTransform?.(
        event.nodeId,
        {
          boneId: event.boneId,
          childPath: event.childPath,
          position: fromCanonicalPosition(event.position, handedness),
          rotation: fromCanonicalQuat(event.rotation, handedness),
          scale: event.scale,
        },
        event.ts,
      );
      break;
    case "custom":
      options.onCustom?.(event.name, event.props, event.ts);
      break;
    case "input_action": {
      const { action, code, button, pressed, source } = event;
      options.onInputAction?.({ action, code, button, pressed, source }, event.ts);
      break;
    }
    case "viewport_resize": {
      const { type, width, height, dpr } = event;
      options.onLifecycle?.({ type, width, height, dpr }, event.ts);
      break;
    }
    case "visibility_change":
      options.onLifecycle?.({ type: event.type, state: event.state }, event.ts);
      break;
    case "focus_change":
      options.onLifecycle?.({ type: event.type, focused: event.focused }, event.ts);
      break;
    case "context_lost":
    case "context_restored":
      options.onLifecycle?.({ type: event.type }, event.ts);
      break;
    case "runtime_error": {
      const { kind, message, source, lineno, colno, stack } = event;
      options.onError?.({ kind, message, source, lineno, colno, stack }, event.ts);
      break;
    }
    default:
      break;
  }
}
