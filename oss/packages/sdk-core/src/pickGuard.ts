/**
 * Running a pick that may throw.
 *
 * A pick runs the app's own code: a custom `raycast` or gaze probe, a predicate, or a
 * mesh's `raycast` method. When that throws, the click or move still happened and its
 * screen position is known, so the connectors send it without a hit, and the exception
 * never reaches the page.
 */

/** What {@link PickGuard.run} returns when the pick threw: unknown, not empty space. */
export const PICK_FAILED: unique symbol = Symbol("uptimizr.pickFailed");

/** See {@link createPickGuard}. */
export interface PickGuard {
  /** Run `pick` and return its result, or {@link PICK_FAILED} when it threw. */
  run<T>(pick: () => T): T | typeof PICK_FAILED;
}

/**
 * Create a guard for one collector start. Only its first failure is logged, as a warning
 * with the error: a broken raycast would otherwise show only as events without a mesh, and
 * a warning per pointer move would flood the console.
 */
export function createPickGuard(): PickGuard {
  let logged = false;
  return {
    run(pick) {
      try {
        return pick();
      } catch (error) {
        if (!logged) {
          logged = true;
          console.warn(
            "[uptimizr] a pick failed, so what is under the pointer is unknown; events are still sent, without a mesh",
            error,
          );
        }
        return PICK_FAILED;
      }
    },
  };
}
