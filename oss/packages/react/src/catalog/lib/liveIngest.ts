/**
 * When a streamed click plays in a live-followed session replay, kept free of
 * rendering so it can be tested against whole event streams.
 *
 * Live events arrive in SDK batches, seconds after they happened, so a click plays
 * when it arrives rather than at its own (already past) time. Several clicks in one
 * batch would then all pulse at once, their rays overlapping under one glow, so
 * each plays at the later of "now" and the previous click's play time plus their
 * real gap. Clicks in a batch keep their spacing, and the schedule never falls
 * behind the live edge.
 */

/**
 * A click older than this when it arrives doesn't pulse: it fills in history that a
 * lost connection missed, and playing minutes of it would hold up the clicks that
 * are live. A session that is silent for as long isn't live any more.
 */
const BACKLOG_MS = 30_000;

/** See {@link createLiveRayScheduler}. */
export interface LiveRayScheduler {
  /** The replay time a click that happened at session time `at` starts to play. */
  click(at: number): number;
  /**
   * The replay time a pick at `at` starts to play. A pick in the same
   * millisecond as the click before it is that click's pick, and plays with it.
   */
  pick(at: number): number;
}

/**
 * Schedule streamed clicks and picks. `now` returns the replay's current
 * playhead, in the same session-relative milliseconds as `at`.
 */
export function createLiveRayScheduler(now: () => number): LiveRayScheduler {
  let last: { at: number; playAt: number; shownAt: number } | null = null;
  const click = (at: number): number => {
    const current = now();
    if (current - at > BACKLOG_MS) return at;
    const playAt =
      last && at >= last.at ? Math.max(current, last.playAt + (at - last.at)) : current;
    const shownAt = Math.max(at, playAt);
    last = { at, playAt, shownAt };
    return shownAt;
  };
  return {
    click,
    pick(at) {
      return last && last.at === at ? last.shownAt : click(at);
    },
  };
}

/**
 * How many separate pulses rays starting at `starts` make: a start less than
 * `minGapMs` after the previous one joins its pulse, as their glows overlap.
 */
export function countSeparatePulses(starts: readonly number[], minGapMs: number): number {
  const sorted = [...starts].sort((a, b) => a - b);
  let pulses = 0;
  let last = -Infinity;
  for (const t of sorted) {
    if (t - last >= minGapMs) pulses++;
    last = t;
  }
  return pulses;
}
