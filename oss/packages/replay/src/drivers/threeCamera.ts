/** A three.js camera whose view can be put back. */
export interface RestorableThreeCamera {
  position: { x: number; y: number; z: number; set(x: number, y: number, z: number): unknown };
  quaternion: {
    x: number;
    y: number;
    z: number;
    w: number;
    set(x: number, y: number, z: number, w: number): unknown;
  };
  fov?: number;
  updateProjectionMatrix?: () => void;
}

/** `OrbitControls` or anything else with the members that three.js controls have. */
export interface ThreeReplayControls {
  enabled: boolean;
  update?: (...args: never[]) => unknown;
}

/**
 * Stop the host's controls from moving the camera. Returns a function that gives both back, with the
 * view the camera has now.
 *
 * `enabled` only turns off the input. Orbit controls also place the camera in `update()`, which apps call
 * on every frame: they turn it to their target, rotate it and let it glide. So `update()` does nothing
 * until then. The controls keep their target and everything else they know, and it fits the view again
 * afterwards.
 */
export function takeThreeCamera(
  camera: RestorableThreeCamera,
  controls: ThreeReplayControls | undefined,
): () => void {
  const { x, y, z } = camera.position;
  const { x: qx, y: qy, z: qz, w: qw } = camera.quaternion;
  const { fov } = camera;
  const release = controls && holdControls(controls);

  return () => {
    camera.position.set(x, y, z);
    camera.quaternion.set(qx, qy, qz, qw);
    if (fov !== undefined) {
      camera.fov = fov;
      camera.updateProjectionMatrix?.();
    }
    release?.();
  };
}

function holdControls(controls: ThreeReplayControls): () => void {
  const { enabled, update } = controls;
  const ownUpdate = Object.hasOwn(controls, "update"); // in older three.js versions
  const idle = (): boolean => false;
  controls.enabled = false;
  if (update) controls.update = idle;

  return () => {
    controls.enabled = enabled;
    if (controls.update !== idle) return; // the host replaced it meanwhile
    if (ownUpdate) controls.update = update;
    else delete controls.update;
  };
}
