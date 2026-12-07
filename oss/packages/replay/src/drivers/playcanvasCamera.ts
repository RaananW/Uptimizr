import type { Entity } from "playcanvas";

/** What moves the camera: a script, a `script` component with all its scripts, or your own object. */
export interface PlayCanvasReplayControls {
  enabled: boolean;
}

/**
 * Turn off what moves the host's camera. Returns a function that turns it on again, with the view the
 * camera has now.
 */
export function takePlayCanvasCamera(
  camera: Entity,
  controls: PlayCanvasReplayControls | readonly PlayCanvasReplayControls[] = [],
): () => void {
  const position = camera.getLocalPosition().clone();
  const rotation = camera.getLocalRotation().clone();
  const { fov, orthoHeight } = camera.camera ?? {};
  // Not those that are off: a script also says so when its entity is, and would then stay off.
  const held = [controls].flat().filter((control) => control.enabled);
  const restore = held.flatMap(scriptsOf).map(rememberState);
  for (const control of held) control.enabled = false;

  return () => {
    // Local: a camera that rides on something is back where it was on it.
    camera.setLocalPosition(position);
    camera.setLocalRotation(rotation);
    if (camera.camera) Object.assign(camera.camera, { fov, orthoHeight });
    for (const restoreState of restore) restoreState();
    for (const control of held) control.enabled = true;
  };
}

function scriptsOf(control: PlayCanvasReplayControls & { scripts?: object[] }): object[] {
  return control.scripts ?? [control];
}

type Fields = Record<string, unknown>;

/**
 * Remembers where a script thinks the camera is. Camera scripts keep it in numbers and vectors of their
 * own, and their input listeners also change it while the script is off: `orbit-camera.js` would jump
 * to where the user dragged it meanwhile. Flags stay as they are now, e.g. which button is down.
 */
function rememberState(script: object): () => void {
  const fields = script as Fields;
  const numbers: Fields = {};
  const vectors: [vector: object, values: object][] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (key.startsWith("__")) continue; // the engine's, such as the execution order
    if (typeof value === "number") numbers[key] = value;
    else if (isVector(value)) vectors.push([value, { ...value }]);
  }

  return () => {
    Object.assign(fields, numbers);
    for (const [vector, values] of vectors) Object.assign(vector, values);
    for (const value of Object.values(fields)) dropInput(value);
  };
}

/** A `Vec2`, `Vec3`, `Vec4` or `Quat`. */
function isVector(value: unknown): value is object {
  return typeof value === "object" && value !== null && "x" in value && "y" in value;
}

/**
 * The engine's input sources, such as `KeyboardMouseSource`, add up the movement until their script reads
 * it. Not through `source.read()`, which would also forget that a key was released.
 */
function dropInput(source: unknown): void {
  const { deltas } = (source ?? {}) as { deltas?: Record<string, { read?: () => unknown }> };
  for (const delta of Object.values(deltas ?? {})) delta.read?.();
}
