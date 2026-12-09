# ADR 0060: Mouse-wheel bursts as camera-gesture brackets

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** Project owner

## Context

[ADR 0025](./0025-camera-gesture-navigation-intent.md) defines `camera_gesture`. Each gesture is a
bracket: the connector snapshots the camera at the start and the end of an input gesture, and a
shared classifier types the difference. The connectors opened brackets only on pointer down and
closed them on pointer up.

A mouse wheel has no press and no release. So the most common way to zoom on a desktop was never
reported, and the navigation mix under-counted `dolly` and `zoom` (issue #500). Two more facts shape
the fix:

- Camera controls handle `wheel` in their own listener. three.js `OrbitControls` and many app
  controllers move the camera inside that listener, so a connector that reads the camera after them
  misses the first step.
- three.js and PlayCanvas cameras have no pivot the connector can read. For them, the classifier
  reports a camera that moves without turning as `fly`. A wheel dolly is exactly that motion.

## Decision

**A burst of wheel events is one bracket.** The first `wheel` event snapshots the camera. The burst
ends when no further event arrives for 200 ms (`WHEEL_GESTURE_IDLE_MS`); the camera is snapshotted
again and the pair is classified like any other bracket. `durationMs` runs from the first wheel event
to the last. `createWheelGestureBracket` in `@uptimizr/sdk-core` holds this logic for every connector.

- **Presses win.** A wheel event while a pointer bracket is open is ignored, because that bracket
  already covers the motion. A pointer press closes an open wheel bracket first, so the two are
  reported separately.
- **Read before the controls.** The DOM connectors (three.js, PlayCanvas, Babylon Lite) listen for
  `wheel` in the capture phase, which runs before the canvas's own listeners. The listener is passive,
  so it never delays scrolling. Babylon.js uses its own `onPointerObservable` wheel type; its camera
  inputs only queue the change for the next frame.
- **A wheel only magnifies.** Wheel brackets pass `magnifyOnly: true` to the classifier. For a camera
  with no pivot, a move mostly along the view axis is then a `dolly`, not a `fly`. Such a dolly has no
  `zoomRatio`, because the distance to what the camera looks at is unknown, and no `panDist`, because
  the move is not lateral. Cameras with a pivot (Babylon's `ArcRotateCamera`) keep the distance ratio
  as before.
- A wheel bracket has no `source`. As ADR 0011 defines, absent means `mouse`.
- Stopping the connector drops an open wheel bracket without reporting it, like an open press.

## Consequences

### Positive

- Wheel zoom is reported on Babylon.js, Babylon Lite, three.js, PlayCanvas and the connectors built
  on them (react-three-fiber, A-Frame).
- No schema change: the event, its kinds and its fields are those of ADR 0025.

### Negative / trade-offs

- The end snapshot is taken 200 ms after the last wheel event. A camera with inertia may still be
  moving then, so `zoomRatio` can understate the full zoom. Pointer brackets share this.
- A wheel bracket on a pivot-less camera carries no magnitude, so it adds to the dolly count but not
  to any zoom statistics.
- Some apps use the wheel for something other than the camera. If the camera does not move, the
  classifier returns nothing and no event is emitted. If the app moves the camera another way, the
  move is typed by what it was.

## Alternatives considered

- **One gesture per wheel event.** Simple, but a single scroll is often 5 to 20 events, which would
  inflate counts and make every wheel gesture tiny.
- **A fixed-length window from the first event.** A long scroll would be cut into arbitrary pieces.
- **Classify every pivot-less move along the view axis as `dolly`.** It would also retype XR
  thumbstick locomotion, which ADR 0025 defines as `fly`, so the rule is limited to magnify-only
  inputs.
