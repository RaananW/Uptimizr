import type { SceneProjector } from "@uptimizr/overlay";
import type { AnyEvent } from "@uptimizr/schema";
import type { ReplayAccessError } from "./errors.js";
import {
  createReplayOverlay,
  type ReplayOverlay,
  type ReplayOverlayOptions,
} from "./overlay/replayOverlay.js";
import { ReplayPlayer } from "./player.js";
import { createCollectorSource } from "./source/collectorSource.js";
import { unlessAborted } from "./source/follow.js";
import type { CollectorSourceOptions, LiveStatus, ReplaySource } from "./source/types.js";
import type { ReplayController, ReplayDriver, ReplayEventMap, ReplayTimeline } from "./types.js";
import { createFrameReader } from "./worldFrame.js";

export interface ReplaySessionOptions {
  /** Applies the events to your scene. The session disposes it. */
  driver: ReplayDriver;
  /** Where the events come from: a collector, or a source of your own. */
  source: ReplaySource | CollectorSourceOptions;
  /**
   * Whether to follow the session while it is being recorded.
   * - `false` (default): play what is stored, from the start.
   * - `"auto"`: follow it if it is live right now, else play what is stored.
   * - `true`: follow it without asking, e.g. because it is about to start.
   */
  live?: boolean | "auto";
  /** How far to play behind the newest event while following. Default 6000. */
  liveDelayMs?: number;
  /** Playback speed. Following always runs at 1. Default 1. */
  speed?: number;
  /**
   * The app's own SDK client. It is paused from the start of loading until the session is
   * disposed, so that the replayed camera isn't recorded as a visit. A client that is already
   * paused stays paused.
   */
  client?: { pause(): void; resume(): void; readonly isPaused?: boolean };
  /**
   * Connects the overlay to your engine, from `@uptimizr/overlay/babylon` or
   * `@uptimizr/overlay/three`. Create one for this replay: the session disposes it.
   */
  projector?: SceneProjector;
  /** What to draw over the scene. Needs a {@link projector}. */
  overlay?: ReplayOverlayOptions;
  /**
   * Ends the replay: while it loads, the promise rejects with the signal's reason, and later it
   * is the same as `dispose()`. Until loading has finished there is nothing else to dispose.
   */
  signal?: AbortSignal;
  /** The live connection changed. See {@link ReplaySession.status}. */
  onStatus?: (status: LiveStatus) => void;
  /**
   * The session can't be followed any more, and it won't be tried again. Playback finishes the
   * events it has, then completes. Default: `console.error`.
   */
  onError?: (error: ReplayAccessError) => void;
  /** Something that explains why nothing seems to happen. Default: `console.warn`. */
  onWarning?: (message: string) => void;
}

/** The events of {@link ReplaySession.on} and their callbacks. */
export interface ReplaySessionEventMap extends ReplayEventMap {
  /** The replay was ended, by `dispose()` or by its `signal`. The host has everything back. */
  dispose: () => void;
}

/** A playing session. After `dispose()` its controls do nothing. */
export interface ReplaySession extends ReplayController, ReplayTimeline {
  /** The live connection. `idle` for a recorded session, and after `dispose()`. */
  readonly status: LiveStatus;
  readonly isDisposed: boolean;
  on<K extends keyof ReplaySessionEventMap>(type: K, cb: ReplaySessionEventMap[K]): () => void;
  /**
   * End the replay: stop following and playing, reset the scene, remove the overlay, dispose the
   * driver and the projector, then let the client capture again. May be called from any callback,
   * and more than once. The `dispose` event is the last callback.
   */
  dispose(): void;
}

const LOG_PREFIX = "[UptimizrReplay]";

/** The default {@link ReplaySessionOptions.onWarning}. */
export function warnInConsole(message: string): void {
  console.warn(`${LOG_PREFIX} ${message}`);
}

interface Loaded {
  events: AnyEvent[];
  /** Whether to follow the session. */
  live: boolean;
  /** Why it isn't known whether the session is live. */
  liveError?: unknown;
}

async function load(
  source: ReplaySource,
  live: boolean | "auto",
  signal: AbortSignal | undefined,
): Promise<Loaded> {
  // Ask while loading, not afterwards: a session that ends in between would look recorded,
  // and the events since the load would be missing.
  let liveError: unknown;
  const isLive =
    live === "auto" &&
    (async () => source.isLive())().catch((err: unknown) => {
      liveError = err;
      return false;
    });

  const events: AnyEvent[] = [];
  let ended = false;
  for await (const event of source.backfill()) {
    if (signal?.aborted) break; // also stops the download
    events.push(event);
    ended ||= event.type === "session_end";
  }
  if (live !== "auto") return { events, live };
  if (ended) return { events, live: false };
  return { events, live: await isLive, liveError };
}

/** The usual reasons for a replay in which nothing happens. */
function warningsFor({ events, live, liveError }: Loaded): string[] {
  const warnings: string[] = [];
  if (liveError !== undefined) {
    warnings.push(
      `could not find out whether the session is live, so only what is stored is played. ` +
        `${liveError instanceof Error ? liveError.message : String(liveError)}`,
    );
  }
  if (events.length === 0) {
    warnings.push(
      (live
        ? "the session has no events yet. Playback starts with the first one. "
        : "the session has no events, so there is nothing to replay. ") +
        "If it should have some, check the session id, and that the key or token is from the " +
        "same project as the session.",
    );
  } else if (!events.some((event) => event.type === "camera_sample")) {
    warnings.push(
      `the session has ${events.length} events but no camera_sample, so the camera ` +
        `${live ? "stays still until one arrives" : "won't move"}. Other events still play.`,
    );
  }
  return warnings;
}

/** One that fails must not keep the others from running, e.g. resuming the client. */
function runAll(cleanups: Iterable<() => void>): void {
  for (const cleanup of cleanups) {
    try {
      cleanup();
    } catch (err) {
      console.error(`${LOG_PREFIX} cleaning up failed:`, err);
    }
  }
}

/**
 * Load a session and play it in your scene, starting right away. With `live` it keeps
 * following the session, and with `overlay` it draws the visitor's pointer over the scene.
 *
 * Rejects when the session can't be loaded, with a {@link ReplayAccessError} if the collector
 * refused. Everything is cleaned up by then, the same way `dispose()` does it.
 */
export async function createReplaySession(options: ReplaySessionOptions): Promise<ReplaySession> {
  const {
    driver,
    client,
    projector,
    signal,
    live = false,
    onWarning: warn = warnInConsole,
  } = options;

  let disposed = false;
  let status: LiveStatus = "idle";
  /** Run in reverse, so the scene is back to normal before the client captures again. */
  const cleanups: (() => void)[] = [];
  const onDispose = new Set<() => void>();

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    status = "idle";
    runAll(cleanups.reverse());
    runAll(onDispose);
    onDispose.clear();
  }

  try {
    cleanups.push(() => driver.dispose?.());
    if (projector) cleanups.push(() => projector.dispose());
    if (options.overlay && !projector) {
      throw new TypeError("createReplaySession: `overlay` needs a `projector`.");
    }
    if (signal) {
      signal.throwIfAborted();
      signal.addEventListener("abort", dispose);
      cleanups.push(() => signal.removeEventListener("abort", dispose));
    }
    // One resume() ends every pause, so a pause that isn't ours must not be ended by us.
    if (client && !client.isPaused) {
      cleanups.unshift(() => client.resume());
      client.pause();
    }

    const source =
      "backfill" in options.source ? options.source : createCollectorSource(options.source);
    const loading = load(source, live, signal);
    const loaded = await (signal ? unlessAborted(loading, signal) : loading);
    for (const warning of warningsFor(loaded)) warn(warning);
    signal?.throwIfAborted();

    let overlay: ReplayOverlay | undefined;
    const read = createFrameReader();
    const player = new ReplayPlayer(
      loaded.events,
      {
        reset() {
          read.reset();
          driver.reset();
          overlay?.reset();
        },
        apply(recorded) {
          // A callback in the middle of a step may have disposed the session.
          if (disposed) return;
          const event = read(recorded);
          driver.apply(event);
          overlay?.apply(event);
        },
      },
      { live: loaded.live, liveDelayMs: options.liveDelayMs, speed: options.speed },
    );
    cleanups.push(() => player.stop());
    /** Removes each listener. They go before the player stops, which changes the mode. */
    const listeners = new Set<() => void>();
    cleanups.push(() => listeners.forEach((off) => off()));

    if (options.overlay && projector) {
      overlay = createReplayOverlay(projector, options.overlay, {
        get ts() {
          return player.startTs + player.elapsedMs;
        },
        get speed() {
          return player.speed;
        },
      });
      cleanups.push(overlay.dispose);
    }

    player.play();
    if (loaded.live) {
      const unfollow = source.follow(
        (events) => {
          if (!disposed) player.append(events);
        },
        {
          onStatus(next) {
            if (disposed) return;
            status = next;
            if (next === "ended") player.end();
            if (!disposed) options.onStatus?.(next);
          },
          onError(error) {
            if (disposed) return;
            status = "idle";
            player.end(); // nothing more will arrive
            if (disposed) return;
            if (options.onError) options.onError(error);
            else console.error(`${LOG_PREFIX} can't follow the session any more:`, error);
          },
        },
      );
      if (disposed) unfollow();
      else cleanups.push(unfollow);
      signal?.throwIfAborted();
    }

    /** Runs a control, unless the session is over. */
    function control(run: () => void): void {
      if (disposed) return;
      run();
      if (disposed) player.pause(); // disposed by a callback, after which `run` started the clock
    }

    return {
      get status() {
        return status;
      },
      get isDisposed() {
        return disposed;
      },
      get events() {
        return player.events;
      },
      get startTs() {
        return player.startTs;
      },
      get durationMs() {
        return player.durationMs;
      },
      get elapsedMs() {
        return player.elapsedMs;
      },
      get isPlaying() {
        return player.isPlaying;
      },
      get mode() {
        return player.mode;
      },
      get speed() {
        return player.speed;
      },
      get canFollow() {
        return !disposed && player.canFollow;
      },
      play: () => control(() => player.play()),
      pause: () => control(() => player.pause()),
      stop: () => control(() => player.stop()),
      seek: (elapsedMs) => control(() => player.seek(elapsedMs)),
      setSpeed: (speed) => control(() => player.setSpeed(speed)),
      append: (events) => control(() => player.append(events)),
      goLive: () => control(() => player.goLive()),
      end: () => control(() => player.end()),
      on<K extends keyof ReplaySessionEventMap>(type: K, cb: ReplaySessionEventMap[K]) {
        if (disposed) return () => {};
        if (type === "dispose") {
          const notify = cb as () => void;
          onDispose.add(notify);
          return () => void onDispose.delete(notify);
        }
        const off = player.on(type as keyof ReplayEventMap, cb);
        listeners.add(off);
        return () => {
          off();
          listeners.delete(off);
        };
      },
      dispose,
    };
  } catch (err) {
    dispose();
    throw err;
  }
}
