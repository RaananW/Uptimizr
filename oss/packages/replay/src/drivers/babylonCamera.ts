import type { ArcRotateCamera, Camera, Scene } from "@babylonjs/core";
import type { ReplaySession } from "../session.js";

/**
 * The camera a replay moves and the overlay follows. With several cameras, `activeCamera` need not be
 * one that is rendered.
 */
export function viewCamera(scene: Scene): Camera | null {
  return scene.activeCameras?.[0] ?? scene.activeCamera;
}

/** A camera that a replay has taken from the host. */
export interface TakenCamera {
  /** Let the host move the camera from the view it has now, or stop that again. */
  setHostControl(on: boolean): void;
  /** End of the replay: the host moves the camera again, from the view it had when it was taken. */
  giveBack(): void;
}

/** The camera of a running `replaySession`. Not part of its public API. */
export const takenCameras = new WeakMap<ReplaySession, TakenCamera>();

// An ArcRotateCamera has all of these members, other cameras some of them.
type AnyCamera = Camera & Partial<ArcRotateCamera>;

/** Take the camera over, with everything in the host that moves it turned off. */
export function takeBabylonCamera(camera: Camera): TakenCamera {
  camera.getViewMatrix(); // brings the position and the target up to date
  const cam = camera as AnyCamera;
  const { fov, alpha, beta, radius, targetHost } = cam;
  const position = camera.position.clone();
  const rotation = cam.rotation?.clone();
  const rotationQuaternion = cam.rotationQuaternion?.clone();
  const target = cam.target?.clone();
  const onBoundingCenter = !!targetHost && !target?.equals(targetHost.getAbsolutePosition());

  /** Set while the host can't move the camera. */
  let turnOn: (() => void) | undefined = turnOff(cam);

  function setHostControl(on: boolean): void {
    if (on === !turnOn || camera.isDisposed()) return;
    if (turnOn) turnOn();
    turnOn = on ? undefined : turnOff(cam);
  }

  function giveBack(): void {
    if (camera.isDisposed()) return;
    setHostControl(false);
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
    setHostControl(true);
  }

  return { setHostControl, giveBack };
}

/**
 * Stop everything in the host that moves the camera: its inputs and what is left of their movement,
 * behaviors such as auto-rotation, and a locked target. Returns a function that turns them on again.
 *
 * The inputs are attached again through `camera.inputs`. `camera.attachControl()` would reset how the
 * host set up panning.
 */
function turnOff(camera: AnyCamera): () => void {
  const { inputs, lockedTarget } = camera;
  const attached = inputs?.attachedToElement;
  const noPreventDefault = inputs?.noPreventDefault;
  if (attached) camera.detachControl();
  stopMoving(camera);
  if (lockedTarget) camera.lockedTarget = null;
  const behaviors = [...camera.behaviors];
  for (const behavior of behaviors) behavior.detach();

  return () => {
    if (lockedTarget) camera.lockedTarget = lockedTarget;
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
