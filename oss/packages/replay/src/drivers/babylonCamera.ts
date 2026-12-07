import type { ArcRotateCamera, Camera, Scene } from "@babylonjs/core";

/**
 * The camera a replay moves and the overlay follows. With several cameras, `activeCamera` need not be
 * one that is rendered.
 */
export function viewCamera(scene: Scene): Camera | null {
  return scene.activeCameras?.[0] ?? scene.activeCamera;
}

/**
 * Stop everything in the host that moves the camera: its inputs and what is left of their
 * movement, behaviors such as auto-rotation, and a locked target. Returns a function that gives the
 * camera back, with the view it has now.
 *
 * The inputs are attached again through `camera.inputs`. `camera.attachControl()` would reset how the
 * host set up panning.
 */
export function takeBabylonCamera(camera: Camera): () => void {
  camera.getViewMatrix(); // brings the position and the target up to date
  // An ArcRotateCamera has all of these members, other cameras some of them.
  const cam = camera as Camera & Partial<ArcRotateCamera>;
  const { fov, inputs, lockedTarget, alpha, beta, radius, targetHost } = cam;
  const position = camera.position.clone();
  const rotation = cam.rotation?.clone();
  const rotationQuaternion = cam.rotationQuaternion?.clone();
  const target = cam.target?.clone();
  const onBoundingCenter = !!targetHost && !target?.equals(targetHost.getAbsolutePosition());

  const attached = inputs?.attachedToElement;
  const noPreventDefault = inputs?.noPreventDefault;
  if (attached) camera.detachControl();
  stopMoving(cam);
  if (lockedTarget) cam.lockedTarget = null;
  const behaviors = [...camera.behaviors];
  for (const behavior of behaviors) behavior.detach();

  return () => {
    if (camera.isDisposed()) return;
    stopMoving(cam);
    camera.fov = fov;
    if (alpha !== undefined) {
      if (targetHost) cam.setTarget?.(targetHost, onBoundingCenter);
      else if (target) cam.setTarget?.(target);
      Object.assign(cam, { alpha, beta, radius });
    } else {
      camera.position.copyFrom(position);
      if (target) cam.setTarget?.(target); // for its distance, which `rotation` doesn't hold
      camera.position.copyFrom(position);
      if (rotation) cam.rotation?.copyFrom(rotation);
      if (rotationQuaternion) cam.rotationQuaternion?.copyFrom(rotationQuaternion);
    }
    if (lockedTarget) cam.lockedTarget = lockedTarget;
    // The client captures again before the next render, and must not see the replayed view.
    camera.getViewMatrix(true);

    for (const behavior of behaviors) {
      if (camera.behaviors.includes(behavior)) behavior.attach(camera);
    }
    if (attached) inputs?.attachElement(noPreventDefault);
  };
}

/** `detachControl()` leaves some cameras gliding. Older Babylon.js versions have neither member. */
function stopMoving(camera: Partial<ArcRotateCamera>): void {
  camera.movement?.resetPanVelocity();
  camera.movement?.resetRotationVelocity();
  camera.movement?.resetZoomVelocity();
  camera.stopInterpolation?.();
}
