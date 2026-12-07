import {
  createThreeProjector,
  type ThreeProjectorCamera,
  type ThreeProjectorRenderer,
  type ThreeProjectorScene,
} from "@uptimizr/overlay/three";
import type { AnyEvent } from "@uptimizr/schema";
import {
  fromCanonicalDirection,
  fromCanonicalPosition,
  fromCanonicalQuat,
} from "@uptimizr/sdk-core";
import { createReplaySession, type ReplaySession, type ReplaySessionOptions } from "../session.js";
import type { ReplayDriver } from "../types.js";
import { createFrameReader } from "../worldFrame.js";
import { notifyHost, type ReplayCallbackOptions } from "./callbacks.js";
import {
  takeThreeCamera,
  type RestorableThreeCamera,
  type ThreeReplayControls,
} from "./threeCamera.js";

export type { ThreeReplayControls } from "./threeCamera.js";

/**
 * Structural view of the three.js objects this driver writes to. Kept minimal and
 * structural so `three` stays an **optional peer dependency** — the driver never
 * imports three at runtime; the host page owns the scene and the real objects.
 */
interface ThreeReplayCamera {
  position: { set(x: number, y: number, z: number): void };
  /** `Object3D.lookAt(x, y, z)` — for a camera, orients so it looks at the point. */
  lookAt(x: number, y: number, z: number): void;
  /** Present on `PerspectiveCamera`. */
  isPerspectiveCamera?: boolean;
  /** Vertical FOV in **degrees** (three.js convention). */
  fov?: number;
  updateProjectionMatrix?: () => void;
}
/**
 * The three.js `Scene` being replayed into. The driver never reads it (three exposes the active
 * camera per render, not on the scene, so the camera is passed separately), so any object is
 * accepted. An index signature here would reject a real `THREE.Scene`, which has none.
 */
type ThreeReplayScene = object;

/** A three.js node a replay can drive (an `Object3D` — mesh, group, etc.). */
export type ThreeReplayNode = object;

/**
 * Structural view of a three `Bone` (an `Object3D`) the skeleton driver writes.
 * Replay sets the bone's parent-relative **local** pose, matching what the
 * collector captured (ADR 0027 Tier 2).
 */
interface DrivableBone3D {
  name?: string;
  position?: { set(x: number, y: number, z: number): void };
  quaternion?: { set(x: number, y: number, z: number, w: number): void };
  scale?: { set(x: number, y: number, z: number): void };
}

/** Structural view of the three `Object3D` members the node driver writes. */
interface DrivableObject3D {
  name?: string;
  position?: { set(x: number, y: number, z: number): void };
  quaternion?: { set(x: number, y: number, z: number, w: number): void };
  scale?: { set(x: number, y: number, z: number): void };
  /** Direct children, walked to resolve a Tier-1 subtree `childPath` (ADR 0033). */
  children?: DrivableObject3D[];
  /** Present on a `SkinnedMesh`; carries the bones for Tier-2 drive-back. */
  skeleton?: { bones?: DrivableBone3D[] | null } | null;
}

/**
 * Walk a `/`-separated {@link NodeTransformEvent.childPath} from a resolved root
 * actor to the descendant node, matching each segment against direct children by
 * `name` (ADR 0033). Returns `null` if any segment is missing.
 */
function resolveChildByPath(root: DrivableObject3D, childPath: string): DrivableObject3D | null {
  let cur: DrivableObject3D | null = root;
  for (const segment of childPath.split("/")) {
    if (!segment) continue;
    const children: DrivableObject3D[] | undefined = cur?.children;
    if (!Array.isArray(children)) return null;
    cur = children.find((c: DrivableObject3D) => c.name === segment) ?? null;
    if (!cur) return null;
  }
  return cur;
}

/** Resolve a node entry (direct ref or `() => node`) to a live node, or `null`. */
function resolveReplayNode(
  entry: ThreeReplayNode | (() => ThreeReplayNode | null | undefined) | undefined,
): DrivableObject3D | null {
  if (!entry) return null;
  if (typeof entry === "function") {
    return (entry() as DrivableObject3D | null | undefined) ?? null;
  }
  return entry as DrivableObject3D;
}

export interface ThreeReplayDriverOptions extends ReplayCallbackOptions {
  /** Scene to re-drive (read/write only — never emits analytics events). */
  scene: ThreeReplayScene;
  /** Camera to move. three has no `scene.activeCamera`, so this is required. */
  camera: ThreeReplayCamera;
  /**
   * Scene-actor resolvers for `node_transform` drive-back (ADR 0027). Maps a
   * recorded `nodeId` to the live three `Object3D` to re-drive — a direct
   * reference or a `() => node` resolver. Tier-1 (world-frame) samples are
   * converted canonical → three and applied to the node's local transform
   * (correct for root actors). Tier-2 bone samples drive the matching named
   * `Bone` of the node's `skeleton` (a `SkinnedMesh`) in its local frame.
   */
  nodes?: Record<string, ThreeReplayNode | (() => ThreeReplayNode | null | undefined)>;
}

/**
 * three.js replay driver. Re-drives camera pose and scene actors, and passes every
 * event to the host's callbacks.
 *
 * ## Coordinate frame (canonical → three)
 * Events arrive in the canonical **left-handed, y-up** frame (ADR 0018); three is
 * **right-handed**, so world-space data is converted back with the shared
 * `fromCanonical*` helpers (the Z-negation reflection is its own inverse). Camera
 * orientation is applied via `camera.lookAt(target)` — `lookAt` resolves three's
 * −Z-forward convention internally, so the driver does **not** re-derive a forward
 * axis from the recorded direction (avoiding the orientation trap documented in
 * sdk-core `coordinates.ts`).
 *
 * It only reads/writes the scene — it never emits analytics events (ADR 0006).
 */
export function createThreeReplayDriver(options: ThreeReplayDriverOptions): ReplayDriver {
  const read = createFrameReader();

  function applyToScene(event: AnyEvent): void {
    if (event.type === "camera_sample") {
      const cam = options.camera;
      if (!cam) return;
      // Position: canonical → three (Z-negated).
      const [px, py, pz] = fromCanonicalPosition(event.position, "right");
      cam.position.set(px, py, pz);
      // Look target: an explicit recorded target, else position + direction —
      // both converted to three's frame. lookAt handles the −Z forward axis.
      if (event.target) {
        cam.lookAt(...fromCanonicalPosition(event.target, "right"));
      } else {
        const [dx, dy, dz] = fromCanonicalDirection(event.direction, "right");
        cam.lookAt(px + dx, py + dy, pz + dz);
      }
      // three's perspective FOV is in degrees; the wire carries radians.
      if (cam.isPerspectiveCamera && typeof event.fov === "number") {
        cam.fov = (event.fov * 180) / Math.PI;
        cam.updateProjectionMatrix?.();
      }
    } else if (event.type === "node_transform") {
      const node = resolveReplayNode(options.nodes?.[event.nodeId]);
      if (!node) return;
      // Tier 2 drives the named bone's parent-relative LOCAL pose. The canonical
      // reflection conjugates a local transform the same way it does a world one,
      // so the same convert applies (ADR 0027). Tier 1 is the declared root (no
      // childPath) or a subtree child resolved by its relative path (ADR 0033);
      // both carry a world-frame pose.
      const target =
        event.boneId !== undefined
          ? node.skeleton?.bones?.find((b) => b.name === event.boneId)
          : event.childPath === undefined
            ? node
            : resolveChildByPath(node, event.childPath);
      if (!target) return;
      target.position?.set(...fromCanonicalPosition(event.position, "right"));
      target.quaternion?.set(...fromCanonicalQuat(event.rotation, "right"));
      if (event.scale) target.scale?.set(...event.scale);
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
      notifyHost(options, event, "right");
    },
  };
}

/**
 * The options of `createReplaySession`, without the two parts that `replaySession` builds, and those of
 * the driver. `onError` is the session's: following failed for good. An error that was recorded in the
 * session arrives in `onEvent`, as a `runtime_error`.
 */
export interface ThreeReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<ThreeReplayDriverOptions, "onError"> {
  scene: ThreeProjectorScene;
  /** The camera your app renders with. */
  camera: ThreeReplayCamera & RestorableThreeCamera & ThreeProjectorCamera;
  /** Your `WebGLRenderer` or `WebGPURenderer`. The overlay is drawn over its canvas. */
  renderer: ThreeProjectorRenderer;
  /**
   * What moves the camera in your app, such as `OrbitControls`. It is off until `dispose()`: it ignores
   * input, and its `update()` does nothing. Without it, controls fight the replay for the camera.
   */
  controls?: ThreeReplayControls;
}

/**
 * Load a session and play it in your three.js scene, starting right away.
 *
 * The camera belongs to the replay until `dispose()`, which puts back the controls and the view your user
 * had before.
 *
 * Rejects when the session can't be loaded. The camera has been given back by then.
 */
export async function replaySession(options: ThreeReplaySessionOptions): Promise<ReplaySession> {
  const { onError, controls, ...rest } = options;
  const projector = options.overlay && createThreeProjector(options);
  const giveBack = takeThreeCamera(options.camera, controls);
  return createReplaySession({
    ...rest,
    onError,
    projector,
    driver: { ...createThreeReplayDriver(rest), dispose: giveBack },
  });
}
