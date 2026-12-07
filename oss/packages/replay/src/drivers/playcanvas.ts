import type { AppBase, Entity } from "playcanvas";
import { createPlayCanvasProjector } from "@uptimizr/overlay/playcanvas";
import type { AnyEvent, CameraSampleEvent } from "@uptimizr/schema";
import {
  fromCanonicalDirection,
  fromCanonicalPosition,
  fromCanonicalQuat,
} from "@uptimizr/sdk-core";
import { createReplaySession, type ReplaySession, type ReplaySessionOptions } from "../session.js";
import type { ReplayDriver } from "../types.js";
import { createFrameReader } from "../worldFrame.js";
import { notifyHost, type ReplayCallbackOptions } from "./callbacks.js";
import { takePlayCanvasCamera, type PlayCanvasReplayControls } from "./playcanvasCamera.js";

export type { PlayCanvasReplayControls } from "./playcanvasCamera.js";

/**
 * Structural view of the PlayCanvas objects this driver writes to. Kept minimal and
 * structural so `playcanvas` stays an **optional peer dependency** — the driver
 * never imports PlayCanvas at runtime; the host page owns the app and the real
 * Entity.
 */
interface PlayCanvasReplayCamera {
  /** `Entity.setPosition(x, y, z)` — world-space move. */
  setPosition(x: number, y: number, z: number): void;
  /** `Entity.lookAt` — orients the entity's forward axis at the point. */
  lookAt(x: number, y: number, z: number, ux?: number, uy?: number, uz?: number): void;
  /** The camera component. `fov` is in **degrees**, and vertical unless `horizontalFov` is set. */
  camera?: { fov?: number; horizontalFov?: boolean; aspectRatio?: number };
}

/** A PlayCanvas node a replay can drive (an `Entity`). */
export type PlayCanvasReplayNode = object;

/**
 * Structural view of a PlayCanvas skeleton bone (a `GraphNode`). Replay sets the
 * bone's parent-relative **local** pose via the `setLocal*` setters, matching the
 * local TRS the collector captured (ADR 0027 Tier 2).
 */
interface DrivableBoneNode {
  name?: string;
  setLocalPosition?: (x: number, y: number, z: number) => void;
  setLocalRotation?: (x: number, y: number, z: number, w: number) => void;
  setLocalScale?: (x: number, y: number, z: number) => void;
}

/** Structural view of the PlayCanvas Entity members the node driver writes. */
interface DrivableEntity {
  name?: string;
  setPosition?: (x: number, y: number, z: number) => void;
  setRotation?: (x: number, y: number, z: number, w: number) => void;
  setLocalScale?: (x: number, y: number, z: number) => void;
  /** Child entities, walked to resolve a Tier-1 subtree `childPath` (ADR 0033). */
  children?: DrivableEntity[];
  /** Mesh-instance skins carrying the bones for Tier-2 drive-back. */
  render?: {
    meshInstances?: Array<{ skinInstance?: { bones?: DrivableBoneNode[] | null } | null }> | null;
  } | null;
  model?: {
    meshInstances?: Array<{ skinInstance?: { bones?: DrivableBoneNode[] | null } | null }> | null;
  } | null;
}

/** Find a skeleton bone of `entity` by name across its mesh-instance skins, or `null`. */
function findEntityBone(entity: DrivableEntity, boneId: string): DrivableBoneNode | null {
  const instances = [
    ...(entity.render?.meshInstances ?? []),
    ...(entity.model?.meshInstances ?? []),
  ];
  for (const mi of instances) {
    const bone = mi.skinInstance?.bones?.find((b) => b?.name === boneId);
    if (bone) return bone;
  }
  return null;
}

/** Resolve a node entry (direct ref or `() => node`) to a live Entity, or `null`. */
function resolveReplayNode(
  entry: PlayCanvasReplayNode | (() => PlayCanvasReplayNode | null | undefined) | undefined,
): DrivableEntity | null {
  if (!entry) return null;
  if (typeof entry === "function") {
    return (entry() as DrivableEntity | null | undefined) ?? null;
  }
  return entry as DrivableEntity;
}

/**
 * Walk a `/`-separated {@link NodeTransformEvent.childPath} from a resolved root
 * actor to the descendant entity, matching each segment against direct children
 * by `name` (ADR 0033). Returns `null` if any segment is missing.
 */
function resolveChildByPath(root: DrivableEntity, childPath: string): DrivableEntity | null {
  let cur: DrivableEntity | null = root;
  for (const segment of childPath.split("/")) {
    if (!segment) continue;
    const children: DrivableEntity[] | undefined = cur?.children;
    if (!Array.isArray(children)) return null;
    cur = children.find((c: DrivableEntity) => c.name === segment) ?? null;
    if (!cur) return null;
  }
  return cur;
}

export interface PlayCanvasReplayDriverOptions extends ReplayCallbackOptions {
  /**
   * Camera Entity to move. PlayCanvas has no single active camera, so the one to
   * re-drive is required. (Read/write only — the driver never emits analytics.)
   */
  camera: PlayCanvasReplayCamera;
  /**
   * Scene-actor resolvers for `node_transform` drive-back (ADR 0027). Maps a
   * recorded `nodeId` to the live PlayCanvas `Entity` to re-drive — a direct
   * reference or a `() => entity` resolver. Tier-1 (world-frame) samples are
   * converted canonical → PlayCanvas and applied via `setPosition`/`setRotation`.
   * Tier-2 bone samples drive the matching named bone of the entity's skin in its
   * local frame.
   */
  nodes?: Record<string, PlayCanvasReplayNode | (() => PlayCanvasReplayNode | null | undefined)>;
}

/** Show what a (canonical) sample shows. The setters take world coordinates, whatever the parent. */
function moveCamera(entity: PlayCanvasReplayCamera, sample: CameraSampleEvent): void {
  const [x, y, z] = fromCanonicalPosition(sample.position, "right");
  const [dx, dy, dz] = fromCanonicalDirection(sample.direction, "right");
  const [tx, ty, tz] = sample.target
    ? fromCanonicalPosition(sample.target, "right")
    : [x + dx, y + dy, z + dz];
  entity.setPosition(x, y, z);
  if (Math.hypot(tx - x, tz - z) > 1e-6 * Math.abs(ty - y)) {
    entity.lookAt(tx, ty, tz);
  } else {
    // Straight down or up, where `lookAt` would need another up vector than its default.
    entity.lookAt(tx, ty, tz, 0, 0, Math.sign(ty - y));
  }

  const { camera } = entity;
  if (!camera || sample.fov === undefined) return;
  // Events have the vertical field of view in radians. PlayCanvas takes degrees, and some cameras,
  // such as those of `orbit-camera.js` on a phone, the horizontal one.
  const halfFov = camera.horizontalFov
    ? Math.atan(Math.tan(sample.fov / 2) * (camera.aspectRatio ?? 1))
    : sample.fov / 2;
  camera.fov = (halfFov * 360) / Math.PI;
}

/**
 * PlayCanvas replay driver. Re-drives camera pose and scene actors, and passes every
 * event to the host's callbacks.
 *
 * ## Coordinate frame (canonical → PlayCanvas)
 * Events arrive in the canonical **left-handed, y-up** frame (ADR 0018); PlayCanvas
 * is **right-handed**, so world-space data is converted back with the shared
 * `fromCanonical*` helpers (the Z-negation reflection is its own inverse). Camera
 * orientation is applied via `camera.lookAt(target)` — `lookAt` resolves
 * PlayCanvas' forward-axis convention internally, so the driver does **not**
 * re-derive a forward axis from the recorded direction (avoiding the orientation
 * trap documented in sdk-core `coordinates.ts`).
 *
 * It only reads/writes the scene — it never emits analytics events (ADR 0006).
 */
export function createPlayCanvasReplayDriver(options: PlayCanvasReplayDriverOptions): ReplayDriver {
  const read = createFrameReader();

  function applyToScene(event: AnyEvent): void {
    if (event.type === "camera_sample") {
      if (options.camera) moveCamera(options.camera, event);
    } else if (event.type === "node_transform") {
      const node = resolveReplayNode(options.nodes?.[event.nodeId]);
      if (!node) return;
      const position = fromCanonicalPosition(event.position, "right");
      const rotation = fromCanonicalQuat(event.rotation, "right");
      if (event.boneId !== undefined) {
        // Tier 2: drive the named bone's parent-relative LOCAL pose. The
        // canonical reflection conjugates a local transform the same way it
        // does a world one, so the same convert applies (ADR 0027).
        const bone = findEntityBone(node, event.boneId);
        bone?.setLocalPosition?.(...position);
        bone?.setLocalRotation?.(...rotation);
        if (event.scale) bone?.setLocalScale?.(...event.scale);
        return;
      }
      // Tier 1: the declared root (no childPath) or a subtree child resolved
      // by its relative path (ADR 0033). Both carry a world-frame pose;
      // `setPosition`/`setRotation` are world setters, correct for either.
      const target =
        event.childPath === undefined ? node : resolveChildByPath(node, event.childPath);
      target?.setPosition?.(...position);
      target?.setRotation?.(...rotation);
      if (event.scale) target?.setLocalScale?.(...event.scale);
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
export interface PlayCanvasReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<PlayCanvasReplayDriverOptions, "onError"> {
  app: AppBase;
  /** The entity with the camera component your app renders with. */
  camera: Entity;
  /**
   * What moves the camera in your app, on this or another entity: one or more scripts, or an object of
   * your own with an `enabled` flag. It is off until `dispose()`, and then continues from where it was.
   * Without it the replay still shows the right view, but your script may jump to another one afterwards.
   */
  controls?: PlayCanvasReplayControls | readonly PlayCanvasReplayControls[];
}

/**
 * Load a session and play it in your PlayCanvas app, starting right away.
 *
 * The camera belongs to the replay until `dispose()`, which puts back the controls and the view your user
 * had before.
 *
 * Rejects when the session can't be loaded. The camera has been given back by then.
 */
export async function replaySession(
  options: PlayCanvasReplaySessionOptions,
): Promise<ReplaySession> {
  const { app, onError, controls, ...rest } = options;
  const { camera } = options;
  const projector = options.overlay && createPlayCanvasProjector(options);
  const giveBack = takePlayCanvasCamera(camera, controls);
  const driver = createPlayCanvasReplayDriver(rest);

  // Applied again before each render: a moving parent takes the camera along between two samples, and so
  // does a script that isn't in `controls`.
  let sample: CameraSampleEvent | undefined;
  const holdView = (): void => {
    if (sample) moveCamera(camera, sample);
  };
  app.on("prerender", holdView);

  return createReplaySession({
    ...rest,
    onError,
    projector,
    driver: {
      ...driver,
      apply(event) {
        if (event.type === "camera_sample") sample = event;
        driver.apply(event);
      },
      dispose() {
        app.off("prerender", holdView);
        giveBack();
      },
    },
  });
}
