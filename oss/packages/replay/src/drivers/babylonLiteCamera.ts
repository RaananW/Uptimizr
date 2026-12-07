// Lite's cameras are plain objects without a type tag, so their members tell them apart.

interface LiteVector {
  x: number;
  y: number;
  z: number;
}

/** What a replay sets on an `ArcRotateCamera`, which has no position of its own. */
export interface LiteReplayArcCamera {
  alpha: number;
  beta: number;
  radius: number;
  target: LiteVector;
  /** Vertical field of view in radians, as in the events. */
  fov?: number;
}

/** What a replay sets on a `FreeCamera`. */
export interface LiteReplayFreeCamera {
  readonly position: LiteVector;
  readonly target: LiteVector;
  /** Vertical field of view in radians, as in the events. */
  fov?: number;
}

export type LiteReplayCamera = LiteReplayArcCamera | LiteReplayFreeCamera;

/** Whether a replay can move this camera. Lite's `GeospatialCamera` is one that it can't. */
export function isReplayCamera(camera: object): camera is LiteReplayCamera {
  const { alpha, position, target } = camera as Partial<LiteReplayArcCamera & LiteReplayFreeCamera>;
  return !!target && (typeof alpha === "number" || !!position);
}

/** What an `ArcRotateCamera` still has to turn and glide. */
const MOMENTUM = [
  "inertialAlphaOffset",
  "inertialBetaOffset",
  "inertialRadiusOffset",
  "inertialPanningX",
  "inertialPanningY",
];
/** The view itself. The controls of a `FreeCamera` keep the direction in `_yaw` and `_pitch` as well. */
const POSE = ["fov", "alpha", "beta", "radius", "_yaw", "_pitch", "position", "target", "parent"];

/** A camera that only the replay can move. */
export interface TakenLiteCamera {
  /** Runs a function that may move the camera. */
  move(run: () => void): void;
  /** Gives the camera back, with the view it had when it was taken. */
  giveBack(): void;
}

/**
 * Stop everything in the host from moving the camera.
 *
 * Controls can only be detached with the function that `attachControl()` returned to the host, and
 * auto-rotation in an app's own loop writes to the camera directly. So the controls stay attached, and
 * the camera ignores whatever is written to its view. It also leaves its parent, since events hold
 * world positions.
 */
export function takeBabylonLiteCamera(camera: LiteReplayCamera): TakenLiteCamera {
  let locked = false;
  let givenBack = false;
  const isLocked = (): boolean => locked;
  const write = (key: string, value: unknown): void => {
    if (key in camera) Reflect.set(camera, key, value);
  };

  for (const key of MOMENTUM) write(key, 0);
  const unlock = [...POSE, ...MOMENTUM]
    .filter((key) => key in camera)
    .map((key) => lock(camera, key, isLocked));
  if ("position" in camera) unlock.push(lockVector(camera.position, isLocked));
  unlock.push(lockVector(camera.target, isLocked));
  write("parent", null);
  locked = true;

  return {
    move(run) {
      locked = false;
      try {
        run();
      } finally {
        locked = !givenBack;
      }
    },
    giveBack() {
      givenBack = true;
      locked = false;
      for (const restore of unlock) restore();
    },
  };
}

/**
 * Makes a property ignore what is written to it while it is locked. Returns a function that puts it back
 * as it was, with the value it has now.
 */
function lock(object: object, key: string, isLocked: () => boolean): () => void {
  const own = Object.getOwnPropertyDescriptor(object, key);
  const source = own ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(object), key);
  const before: unknown = Reflect.get(object, key);
  let value = before;
  const get = (): unknown => (source?.get ? source.get.call(object) : value);
  Object.defineProperty(object, key, {
    configurable: true,
    enumerable: own?.enumerable,
    get,
    set(next: unknown) {
      if (isLocked()) return;
      if (source?.set) source.set.call(object, next);
      else value = next;
    },
  });

  return () => {
    // A second replay may have locked it after us. That one puts ours back, which is harmless by then.
    if (Object.getOwnPropertyDescriptor(object, key)?.get === get) {
      if (own) Object.defineProperty(object, key, own);
      else Reflect.deleteProperty(object, key);
    }
    Reflect.set(object, key, before);
  };
}

function lockVector(vector: LiteVector, isLocked: () => boolean): () => void {
  const unlock = ["x", "y", "z"].map((key) => lock(vector, key, isLocked));
  // The vector's own `set()` writes past the three.
  Object.defineProperty(vector, "set", {
    configurable: true,
    value: (x: number, y: number, z: number) => void Object.assign(vector, { x, y, z }),
  });
  return () => {
    Reflect.deleteProperty(vector, "set");
    for (const restore of unlock) restore();
  };
}
