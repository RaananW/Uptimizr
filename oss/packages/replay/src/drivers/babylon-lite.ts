import type { Camera, SceneContext } from "@babylonjs/lite";
import { createBabylonLiteProjector } from "@uptimizr/overlay/babylon-lite";
import { fromCanonicalPosition, fromCanonicalQuat } from "@uptimizr/sdk-core";
import type { AnyEvent, CoordinateHandedness } from "@uptimizr/schema";
import {
  createReplaySession,
  warnInConsole,
  type ReplaySession,
  type ReplaySessionOptions,
} from "../session.js";
import type { ReplayDriver } from "../types.js";
import { createFrameReader } from "../worldFrame.js";
import {
  isReplayCamera,
  takeBabylonLiteCamera,
  type LiteReplayArcCamera,
  type LiteReplayCamera,
  type LiteReplayFreeCamera,
} from "./babylonLiteCamera.js";
import { liteHandedness } from "./babylonLiteHandedness.js";
import { notifyHost, type ReplayCallbackOptions } from "./callbacks.js";

export { loadSceneBackdrop } from "./babylonLiteBackdrop.js";
export type {
  BabylonLiteSceneBackdrop,
  LoadBabylonLiteBackdropOptions,
} from "./babylonLiteBackdrop.js";

/** A Babylon Lite node a replay can drive (a `TransformNode`/mesh). */
export type BabylonLiteReplayNode = object;

/** Structural view of the Lite node members the node driver writes. */
interface DrivableLiteNode {
  position?: { set(x: number, y: number, z: number): void };
  rotationQuaternion?: { set(x: number, y: number, z: number, w: number): void } | null;
  scaling?: { set(x: number, y: number, z: number): void };
}

/** Resolve a node entry (direct ref or `() => node`) to a live node, or `null`. */
function resolveReplayNode(
  entry: BabylonLiteReplayNode | (() => BabylonLiteReplayNode | null | undefined) | undefined,
): DrivableLiteNode | null {
  if (!entry) return null;
  if (typeof entry === "function") {
    return (entry() as DrivableLiteNode | null | undefined) ?? null;
  }
  return entry as DrivableLiteNode;
}

export interface BabylonLiteReplayDriverOptions extends ReplayCallbackOptions {
  /**
   * Camera to move, an `ArcRotateCamera` or a `FreeCamera`. Other kinds can't be placed at a recorded
   * position: the driver warns about them, and the view stays still. Everything else still plays.
   */
  camera?: LiteReplayArcCamera | LiteReplayFreeCamera | { [key: string]: unknown };
  /**
   * Scene-actor resolvers for `node_transform` drive-back (ADR 0027). Maps a
   * recorded `nodeId` to the live Lite node (`TransformNode`/mesh) to re-drive — a
   * direct reference or a `() => node` resolver. The recorded world transform is
   * applied to the node's local `position`/`rotationQuaternion`/`scaling` (correct
   * for root actors). Samples of bones and of an actor's children aren't applied,
   * and only reach `onEvent`.
   */
  nodes?: Record<string, BabylonLiteReplayNode | (() => BabylonLiteReplayNode | null | undefined)>;
}

const CANT_MOVE =
  "a replay can't move this kind of camera, so the view stays still. Use an `ArcRotateCamera` or a " +
  "`FreeCamera`.";

function moveCamera(
  camera: LiteReplayCamera,
  event: Extract<AnyEvent, { type: "camera_sample" }>,
  handedness: CoordinateHandedness,
): void {
  const { position, direction, fov } = event;
  const target = event.target ?? [
    position[0] + direction[0],
    position[1] + direction[1],
    position[2] + direction[2],
  ];
  const [x, y, z] = fromCanonicalPosition(position, handedness);
  const [tx, ty, tz] = fromCanonicalPosition(target, handedness);
  // First, because older versions of Lite only notice it together with a movement.
  if (fov !== undefined) camera.fov = fov;
  Object.assign(camera.target, { x: tx, y: ty, z: tz });
  if (!("alpha" in camera)) {
    Object.assign(camera.position, { x, y, z });
    return;
  }
  // Lite places this camera at target + radius · (cos α · sin β, cos β, sin α · sin β).
  const radius = Math.hypot(x - tx, y - ty, z - tz);
  camera.radius = radius;
  if (radius > 1e-6) {
    camera.beta = Math.acos(Math.min(1, Math.max(-1, (y - ty) / radius)));
    camera.alpha = Math.atan2(z - tz, x - tx);
  }
}

/**
 * Babylon Lite replay driver. Re-drives camera pose and scene actors, and passes every event to the
 * host's callbacks.
 *
 * Events are in the canonical left-handed frame (ADR 0018), which is also Lite's. For a right-handed
 * build (`babylon-lite-rh`) they are converted.
 *
 * It only reads/writes the scene — it never emits analytics events (ADR 0006).
 */
export function createBabylonLiteReplayDriver(
  options: BabylonLiteReplayDriverOptions,
): ReplayDriver {
  const read = createFrameReader();
  const handedness = liteHandedness();
  if (options.camera && !isReplayCamera(options.camera)) warnInConsole(CANT_MOVE);

  function applyToScene(event: AnyEvent): void {
    if (event.type === "camera_sample") {
      const { camera } = options;
      if (camera && isReplayCamera(camera)) moveCamera(camera, event, handedness);
    } else if (event.type === "node_transform") {
      if (event.boneId !== undefined || event.childPath !== undefined) return;
      const node = resolveReplayNode(options.nodes?.[event.nodeId]);
      node?.position?.set(...fromCanonicalPosition(event.position, handedness));
      node?.rotationQuaternion?.set(...fromCanonicalQuat(event.rotation, handedness));
      if (event.scale) node?.scaling?.set(...event.scale);
    }
  }

  return {
    reset() {
      // Camera state is fully determined by the next camera_sample, so there is
      // nothing to restore; host-rendered markers are the host's responsibility.
      read.reset();
    },
    apply(recorded: AnyEvent) {
      const event = read(recorded);
      applyToScene(event);
      notifyHost(options, event, handedness);
    },
  };
}

/**
 * The options of `createReplaySession`, without the two parts that `replaySession` builds, and those of
 * the driver. `onError` is the session's: following failed for good. An error that was recorded in the
 * session arrives in `onEvent`, as a `runtime_error`.
 */
export interface BabylonLiteReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<BabylonLiteReplayDriverOptions, "onError" | "camera"> {
  /** Scene to re-drive. */
  scene: SceneContext;
  /** Camera to move, an `ArcRotateCamera` or a `FreeCamera`. Defaults to `scene.camera`. */
  camera?: Camera;
}

/**
 * Load a session and play it in your Babylon Lite scene, starting right away.
 *
 * The camera belongs to the replay until `dispose()`: controls and your own code can't move it, and it has
 * no parent. `dispose()` puts back all of that and the view your user had before.
 *
 * Rejects when the session can't be loaded. The camera has been given back by then.
 */
export async function replaySession(
  options: BabylonLiteReplaySessionOptions,
): Promise<ReplaySession> {
  const { scene, onError, ...rest } = options;
  // Looked up once, so that the same camera is moved, followed by the overlay and given back.
  const viewed = options.camera ?? scene.camera ?? undefined;
  const camera = viewed && isReplayCamera(viewed) ? viewed : undefined;
  if (!camera) {
    (options.onWarning ?? warnInConsole)(
      viewed
        ? CANT_MOVE
        : "the scene has no camera, so the view won't move. Pass a `camera`, or set `scene.camera` " +
            "before replaying.",
    );
  }
  const projector = options.overlay && createBabylonLiteProjector({ scene, camera: viewed });
  const driver = createBabylonLiteReplayDriver({ ...rest, camera });
  const taken = camera && takeBabylonLiteCamera(camera);
  return createReplaySession({
    ...rest,
    onError,
    projector,
    driver: taken
      ? {
          ...driver,
          apply: (event) => taken.move(() => driver.apply(event)),
          dispose: taken.giveBack,
        }
      : driver,
  });
}
