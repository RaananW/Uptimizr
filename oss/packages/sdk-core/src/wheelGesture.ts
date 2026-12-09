/**
 * Mouse-wheel brackets for camera gestures (ADR 0025, ADR 0060).
 *
 * A pointer gesture is bracketed by its press and release. A wheel has neither:
 * it is a burst of `wheel` events. This helper turns a burst into one bracket. The
 * first event of a burst snapshots the camera, and the burst ends when no further
 * event arrives for {@link WHEEL_GESTURE_IDLE_MS}. The camera is then snapshotted
 * again and the pair is handed to the connector, which classifies it like any
 * other bracket.
 *
 * Connectors listen for `wheel` in the capture phase, so the start snapshot is
 * taken before the app's camera controls apply the first step.
 */

/**
 * How long a wheel burst may pause before it counts as finished, in ms. Long
 * enough to join the separate events of one notch-by-notch scroll or one trackpad
 * swipe, short enough that the end snapshot is taken while the camera is still
 * near where the user left it.
 */
export const WHEEL_GESTURE_IDLE_MS = 200;

/** See {@link createWheelGestureBracket}. */
export interface WheelGestureBracketOptions<S> {
  /** Snapshot the camera. Called once when a burst starts and once when it ends. */
  read(): S;
  /** The clock the connector timestamps events with. */
  now(): number;
  /**
   * Called when a burst ends with the start and end snapshots. `durationMs` runs
   * from the first wheel event to the last one, the wheel's equivalent of the time
   * from press to release.
   */
  close(start: S, end: S, durationMs: number): void;
  /** Override {@link WHEEL_GESTURE_IDLE_MS}. */
  idleMs?: number;
}

/** A wheel bracket. See {@link createWheelGestureBracket}. */
export interface WheelGestureBracket {
  /** Record a wheel event: opens a bracket, or extends the open one. */
  wheel(): void;
  /**
   * Close the open bracket now and report it. Call it when a pointer press starts,
   * so the wheel burst and the drag that follows are reported separately.
   */
  flush(): void;
  /** Drop the open bracket without reporting it. Call it when the connector stops. */
  cancel(): void;
  /** Whether a bracket is open. */
  readonly open: boolean;
}

/** Create a wheel bracket. One per connector instance. */
export function createWheelGestureBracket<S>(
  options: WheelGestureBracketOptions<S>,
): WheelGestureBracket {
  const idleMs = options.idleMs ?? WHEEL_GESTURE_IDLE_MS;
  let start: { sample: S; ts: number } | null = null;
  let lastTs = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const flush = (): void => {
    clearTimer();
    const opened = start;
    start = null;
    if (!opened) return;
    options.close(opened.sample, options.read(), Math.max(0, Math.round(lastTs - opened.ts)));
  };

  return {
    wheel() {
      const ts = options.now();
      if (!start) start = { sample: options.read(), ts };
      lastTs = ts;
      clearTimer();
      timer = setTimeout(flush, idleMs);
    },
    flush,
    cancel() {
      clearTimer();
      start = null;
    },
    get open() {
      return start !== null;
    },
  };
}
