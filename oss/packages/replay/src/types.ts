import type { AnyEvent } from "@uptimizr/schema";

/**
 * A replay driver receives ordered events and reconstructs them in a target
 * scene. Drivers are engine-specific (e.g. Babylon) but must be **read/write to
 * the scene only** — a replay driver never emits analytics events.
 */
export interface ReplayDriver {
  /** Restore the scene to its initial state (called on stop and backward seek). */
  reset(): void;
  /** Apply a single event to the scene. */
  apply(event: AnyEvent): void;
  /**
   * Give back what the driver took from the host, such as camera controls. Nothing
   * is called after it. {@link ReplayPlayer} never calls it; `createReplaySession` does.
   */
  dispose?(): void;
}

export interface ReplayOptions {
  /** Playback speed multiplier. Default 1. */
  speed?: number;
  /** Called after each applied step with clamped elapsed and total duration. */
  onProgress?: (elapsedMs: number, durationMs: number) => void;
  /** Called once when playback reaches the end. */
  onComplete?: () => void;
  /**
   * The session can still grow: the player starts in follow mode, and waits at
   * the newest event until a `session_end` has played. Feed it with
   * {@link ReplayController.append}. Default false.
   */
  live?: boolean;
  /**
   * How far follow mode plays behind the newest event, in ms. Events arrive in
   * batches, so this needs to be a little longer than the SDK's flush interval
   * for smooth playback. With `0` the playhead runs at the live edge, and
   * `durationMs` grows with the clock between batches. Default 6000.
   */
  liveDelayMs?: number;
}

/** Controls for driving playback. */
export interface ReplayHandle {
  play(): void;
  pause(): void;
  stop(): void;
  seek(elapsedMs: number): void;
  readonly durationMs: number;
  readonly isPlaying: boolean;
}

/**
 * How the playhead moves: `follow` stays near the newest event of a live
 * session, `review` plays from wherever it is.
 */
export type ReplayMode = "review" | "follow";

/** The events of {@link ReplayController.on} and their callbacks. */
export interface ReplayEventMap {
  /** After each applied step, with the elapsed time and the total duration. */
  progress: (elapsedMs: number, durationMs: number) => void;
  /** Playback reached the end. A live session completes after its `session_end`. */
  complete: () => void;
  /** Playback started or stopped, also at the end of the session. */
  playing: (isPlaying: boolean) => void;
  /** The mode changed. */
  mode: (mode: ReplayMode) => void;
  /** `append()` added events: only the new ones, in time order. */
  append: (events: readonly AnyEvent[]) => void;
}

/** {@link ReplayHandle} plus the controls for speed and for a session that still grows. */
export interface ReplayController extends ReplayHandle {
  readonly elapsedMs: number;
  readonly mode: ReplayMode;
  /** The speed playback runs at. Always 1 in follow mode. */
  readonly speed: number;
  /** Whether the session can still grow, so {@link goLive} works. */
  readonly canFollow: boolean;
  /** Set the review speed. In follow mode it takes effect on the return to review. */
  setSpeed(speed: number): void;
  /**
   * Add events, in any order. An event already held is dropped. One that belongs
   * before an event that has already played is kept for later seeks, not applied.
   */
  append(events: readonly AnyEvent[]): void;
  /** Return to follow mode and play. Does nothing once {@link canFollow} is false. */
  goLive(): void;
  /**
   * Declare that the session is over although no `session_end` arrived, after a
   * browser crash for example. Playback finishes the events it holds, then completes.
   */
  end(): void;
  /** Listen to a player event. Returns a function that stops listening. */
  on<K extends keyof ReplayEventMap>(type: K, cb: ReplayEventMap[K]): () => void;
}

/** The events behind a {@link ReplayController}, for example to mark them on a timeline. */
export interface ReplayTimeline {
  /** The events held so far, as they were recorded, in time order. `append()` adds to this array. */
  readonly events: readonly AnyEvent[];
  /** Time zero, as a `ts`: an event plays at `event.ts - startTs`. `0` until there are events. */
  readonly startTs: number;
}

/**
 * Host environment used by {@link ReplayPlayer.play}. Injectable so the player
 * is testable without a real animation loop.
 */
export interface PlayerEnv {
  now(): number;
  requestFrame(cb: () => void): number;
  cancelFrame(id: number): void;
}
