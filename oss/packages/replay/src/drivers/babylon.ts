import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Camera, Scene } from "@babylonjs/core";
import { createBabylonProjector } from "@uptimizr/overlay/babylon";
import type { AnyEvent } from "@uptimizr/schema";
import {
  fromCanonicalDirection,
  fromCanonicalPosition,
  fromCanonicalQuat,
} from "@uptimizr/sdk-core";
import {
  createReplaySession,
  warnInConsole,
  type ReplaySession,
  type ReplaySessionOptions,
} from "../session.js";
import type { ReplayDriver } from "../types.js";
import { createFrameReader } from "../worldFrame.js";
import { takeBabylonCamera, takenCameras, viewCamera } from "./babylonCamera.js";
import { notifyHost, type ReplayCallbackOptions } from "./callbacks.js";

export { loadSceneBackdrop } from "./babylonBackdrop.js";
export type { LoadBabylonBackdropOptions } from "./babylonBackdrop.js";
export type { BackdropAssetContainer, SceneBackdrop } from "./backdrop.js";

export interface BabylonReplayDriverOptions extends ReplayCallbackOptions {
  /** Scene to re-drive. */
  scene: Scene;
  /**
   * Camera to move. Defaults to the one the scene renders with: the first of `scene.activeCameras` if
   * there are any, else `scene.activeCamera`.
   */
  camera?: Camera;
  /**
   * Scene-actor resolvers for `node_transform` drive-back (ADR 0027). Maps a
   * recorded `nodeId` to the live Babylon node to re-drive — a direct
   * `TransformNode`/`AbstractMesh` or a `() => node` resolver (robust to load
   * order). Tier-1 samples set the node's world transform; Tier-2 samples
   * (`boneId` present) set the matching skeleton bone's local transform.
   */
  nodes?: Record<string, BabylonReplayNode | (() => BabylonReplayNode | null | undefined)>;
}

interface SettableCamera {
  position: { set(x: number, y: number, z: number): void };
  setTarget?: (target: Vector3) => void;
  /**
   * Present on `ArcRotateCamera`: back-computes alpha/beta/radius from a world
   * position. Required because ArcRotate recomputes `position` from those each
   * frame, so a direct `position.set` is immediately overwritten.
   */
  setPosition?: (position: Vector3) => void;
  /** Vertical field of view in radians, as in the events. */
  fov?: number;
}

/** A Babylon node a replay can drive (a `TransformNode` or `AbstractMesh`). */
export type BabylonReplayNode = object;

/** Structural view of the Babylon node members the node driver writes. */
interface DrivableNode {
  name?: string;
  position?: { set(x: number, y: number, z: number): void };
  rotationQuaternion?: Quaternion | null;
  scaling?: { set(x: number, y: number, z: number): void };
  setAbsolutePosition?: (position: Vector3) => void;
  /** `Node.getChildren()` — direct children, walked to resolve a `childPath` (ADR 0033). */
  getChildren?: () => DrivableNode[];
  skeleton?: { bones?: DrivableBone[] } | null;
}

/** Structural view of a Babylon `Bone` whose local pose the Tier-2 driver writes. */
interface DrivableBone {
  name?: string;
  position?: { set(x: number, y: number, z: number): void };
  rotationQuaternion?: Quaternion | null;
  scaling?: { set(x: number, y: number, z: number): void };
  markAsDirty?: () => void;
}

/** Resolve a node entry (direct ref or `() => node`) to a live node, or `null`. */
function resolveReplayNode(
  entry: BabylonReplayNode | (() => BabylonReplayNode | null | undefined) | undefined,
): DrivableNode | null {
  if (!entry) return null;
  if (typeof entry === "function") {
    return (entry() as DrivableNode | null | undefined) ?? null;
  }
  return entry as DrivableNode;
}

/**
 * Walk a `/`-separated {@link NodeTransformEvent.childPath} from a resolved root
 * actor to the descendant node, matching each segment against direct children by
 * `name` (ADR 0033). Returns `null` if any segment is missing.
 */
function resolveChildByPath(root: DrivableNode, childPath: string): DrivableNode | null {
  let cur: DrivableNode | null = root;
  for (const segment of childPath.split("/")) {
    if (!segment) continue;
    const children: DrivableNode[] | undefined = cur?.getChildren?.();
    if (!Array.isArray(children)) return null;
    cur = children.find((c: DrivableNode) => c.name === segment) ?? null;
    if (!cur) return null;
  }
  return cur;
}

/**
 * Babylon replay driver. Re-drives camera pose and scene actors, and passes every event to the
 * host's callbacks.
 *
 * Events are in the canonical left-handed frame (ADR 0018), which is also Babylon's default. For a
 * scene with `useRightHandedSystem` they are converted.
 *
 * It only reads/writes the scene — it never emits analytics events (ADR 0006).
 */
export function createBabylonReplayDriver(options: BabylonReplayDriverOptions): ReplayDriver {
  const { scene } = options;
  const read = createFrameReader();
  const position = new Vector3();

  function applyToScene(event: AnyEvent, frame: "left" | "right"): void {
    if (event.type === "camera_sample") {
      const cam = (options.camera ?? viewCamera(scene)) as unknown as SettableCamera | null;
      if (!cam) return;
      const [x, y, z] = fromCanonicalPosition(event.position, frame);
      // A new one each time: ArcRotateCamera keeps it, and ignores a target equal to its own.
      const target = event.target
        ? new Vector3(...fromCanonicalPosition(event.target, frame))
        : new Vector3(...fromCanonicalDirection(event.direction, frame)).addInPlaceFromFloats(
            x,
            y,
            z,
          );
      if (typeof cam.setPosition === "function") {
        // ArcRotateCamera derives alpha, beta and radius from the target, so that comes first.
        cam.setTarget?.(target);
        cam.setPosition(position.set(x, y, z));
      } else {
        // Other cameras turn towards the target from where they are.
        cam.position.set(x, y, z);
        cam.setTarget?.(target);
      }
      if (event.fov !== undefined) cam.fov = event.fov;
    } else if (event.type === "node_transform") {
      const node = resolveReplayNode(options.nodes?.[event.nodeId]);
      if (!node) return;
      const [x, y, z] = fromCanonicalPosition(event.position, frame);
      const rotation = new Quaternion(...fromCanonicalQuat(event.rotation, frame));
      if (event.boneId !== undefined) {
        // Tier 2: drive the matching skeleton bone's LOCAL pose.
        const bone = node.skeleton?.bones?.find((b) => b.name === event.boneId);
        if (!bone) return;
        bone.position?.set(x, y, z);
        bone.rotationQuaternion = rotation;
        if (event.scale) bone.scaling?.set(...event.scale);
        bone.markAsDirty?.();
        return;
      }
      // Tier 1: the declared root (no childPath) or a subtree child resolved
      // by its relative path (ADR 0033). Both carry a world-frame pose;
      // `setAbsolutePosition` honours any parent, a plain root falls back
      // to `position`.
      const target =
        event.childPath === undefined ? node : resolveChildByPath(node, event.childPath);
      if (!target) return;
      if (typeof target.setAbsolutePosition === "function") {
        target.setAbsolutePosition(new Vector3(x, y, z));
      } else {
        target.position?.set(x, y, z);
      }
      // Babylon ignores `rotation` (Euler) once a quaternion is present;
      // assign a fresh one so the world orientation is applied verbatim.
      target.rotationQuaternion = rotation;
      if (event.scale) target.scaling?.set(...event.scale);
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
      const frame = scene.useRightHandedSystem ? "right" : "left";
      applyToScene(event, frame);
      notifyHost(options, event, frame);
    },
  };
}

/**
 * The options of `createReplaySession`, without the two parts that `replaySession` builds, and those of
 * the driver. `onError` is the session's: following failed for good. An error that was recorded in the
 * session arrives in `onEvent`, as a `runtime_error`.
 */
export interface BabylonReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<BabylonReplayDriverOptions, "onError"> {}

/**
 * Load a session and play it in your Babylon.js scene, starting right away.
 *
 * The camera belongs to the replay until `dispose()`: its controls are detached, and its behaviors and
 * locked target are off. `dispose()` puts back all of that and the view your user had before.
 *
 * Rejects when the session can't be loaded. The camera has been given back by then.
 */
export async function replaySession(options: BabylonReplaySessionOptions): Promise<ReplaySession> {
  const { scene, onError, ...rest } = options;
  // Looked up once, so that the same camera is moved, followed by the overlay and given back.
  const camera = options.camera ?? viewCamera(scene) ?? undefined;
  if (!camera) {
    (options.onWarning ?? warnInConsole)(
      "the scene has no active camera, so the view won't move. Pass a `camera`, or set " +
        "`scene.activeCamera` before replaying.",
    );
  }
  const projector = options.overlay && createBabylonProjector({ scene, camera });
  const taken = camera && takeBabylonCamera(camera);
  const session = await createReplaySession({
    ...rest,
    onError,
    projector,
    driver: { ...createBabylonReplayDriver({ ...rest, scene, camera }), dispose: taken?.giveBack },
  });
  if (taken) takenCameras.set(session, taken);
  return session;
}
