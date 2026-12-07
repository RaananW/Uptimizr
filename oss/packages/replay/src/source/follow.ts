import type { AnyEvent } from "@uptimizr/schema";
import { isFinalRefusal, type ReplayAccessError } from "../errors.js";
import { retryDelay, sleep, type OpenTail } from "./tail.js";
import type { LiveHooks, LiveStatus } from "./types.js";

/** What a host already holds before it follows. */
export interface Loaded {
  /**
   * `ts` of the newest event, or `-Infinity` before the first one. `Infinity` if
   * nothing from before the live tail is wanted.
   */
  newest: number;
  /** Whether the session's `session_end` was among them. */
  ended: boolean;
}

export interface FollowOptions {
  openTail: OpenTail;
  /** Load the whole stored session. */
  load(signal: AbortSignal): Promise<AnyEvent[]>;
  isLive(signal: AbortSignal): Promise<boolean>;
  loaded(): Loaded;
}

/**
 * A live session's connection starts with its recent events. When nothing came
 * this long after connecting, the collector has none: it restarted, or the
 * session ended.
 */
const QUIET_MS = 1_500;
/**
 * How long connections may stay without a single event before a session that
 * isn't live counts as over. Not being live proves little: a tab in the
 * background sends nothing, and after a collector restart no session is live
 * until its next batch. Connections also end routinely, when their token expires.
 */
const SILENCE_MS = 30 * 60_000;
/** A page that closes sends its last batches in parallel, so some can follow `session_end`. */
const END_SETTLE_MS = 2_000;
/** Waits for an event that arrived live but isn't stored yet. The collector publishes it first. */
const STORE_LAG_MS = [250, 500, 1_000];

const newestOf = (events: readonly AnyEvent[]): number =>
  events.reduce((newest, event) => Math.max(newest, event.ts), -Infinity);

/** Settles like `promise`, but rejects at once when `signal` aborts, whatever it waits for. */
export function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    promise.then(resolve, reject);
  });
}

/** A throwing host callback must not look like a broken connection. */
function callHost(callback: () => void): void {
  try {
    callback();
  } catch (err) {
    console.error("[UptimizrReplay] a follow() callback threw:", err);
  }
}

/**
 * Follow a session over a connection that may drop. Every time the connection
 * could have skipped events, the whole session is loaded again and delivered.
 */
export function followSession(
  options: FollowOptions,
  onEvents: (events: readonly AnyEvent[]) => void,
  hooks: LiveHooks = {},
): () => void {
  const controller = new AbortController();
  const { signal } = controller;

  let status: LiveStatus = "idle";
  /** `ts` of the newest event delivered. */
  let newest = -Infinity;
  /** No event has arrived on this connection yet. */
  let awaitingFirst = true;
  /** Live events waiting for a reload, so that older events are delivered first. */
  let held: AnyEvent[] | undefined;

  let reloading = false;
  /** Aborts the running load, when a newer connection may have missed more than it covers. */
  let currentLoad: AbortController | undefined;
  /** A reload must reach this `ts` to be complete. */
  let reloadTarget = -Infinity;

  /** The session is over: finish once no reload is running. */
  let endDue = false;
  let openedAt: number | undefined;
  let silenceLeft = SILENCE_MS;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let silenceTimer: ReturnType<typeof setTimeout> | undefined;
  let endTimer: ReturnType<typeof setTimeout> | undefined;

  const clearQuietTimers = (): void => {
    clearTimeout(quietTimer);
    clearTimeout(silenceTimer);
  };

  const stop = (): void => {
    if (signal.aborted) return;
    clearQuietTimers();
    clearTimeout(endTimer);
    controller.abort();
    currentLoad?.abort();
  };

  const setStatus = (next: LiveStatus): void => {
    if (signal.aborted || next === status) return;
    status = next;
    callHost(() => hooks.onStatus?.(next));
  };

  const fail = (error: ReplayAccessError): void => {
    setStatus("idle");
    if (signal.aborted) return;
    stop();
    callHost(() => hooks.onError?.(error));
  };

  const endWhenReady = (): void => {
    endDue = true;
    if (reloading) return;
    setStatus("ended");
    stop();
  };

  const heldNewest = (): number => {
    const before = options.loaded().newest;
    return before === Infinity && newest !== -Infinity ? newest : Math.max(newest, before);
  };

  const deliver = (events: readonly AnyEvent[]): void => {
    if (signal.aborted || events.length === 0) return;
    newest = Math.max(newest, newestOf(events));
    if (events.some((event) => event.type === "session_end")) {
      endTimer ??= setTimeout(endWhenReady, END_SETTLE_MS);
    }
    callHost(() => onEvents(events));
  };

  const release = (): void => {
    const events = held ?? [];
    held = undefined;
    deliver(events);
  };

  /**
   * Load the stored session and deliver it, then the live events that arrived
   * meanwhile. Retries until it succeeds, because skipping it would leave a gap.
   */
  const reload = async (target = -Infinity): Promise<void> => {
    reloadTarget = Math.max(reloadTarget, target);
    held ??= [];
    if (reloading) {
      currentLoad?.abort();
      return;
    }
    reloading = true;

    let failures = 0;
    let lagging = 0;
    for (;;) {
      const load = new AbortController();
      currentLoad = load;
      let events: AnyEvent[];
      try {
        events = await unlessAborted(options.load(load.signal), load.signal);
      } catch (err) {
        if (signal.aborted) return;
        if (load.signal.aborted) continue;
        if (isFinalRefusal(err)) return fail(err);
        // Don't hold the live events back for as long as this takes.
        release();
        await sleep(retryDelay(failures++), signal);
        if (signal.aborted) return;
        continue;
      }
      if (signal.aborted) return;
      if (load.signal.aborted) continue;
      const lag = STORE_LAG_MS[lagging];
      if (newestOf(events) < reloadTarget && lag !== undefined) {
        lagging += 1;
        await sleep(lag, signal);
        if (signal.aborted) return;
        continue;
      }
      reloading = false;
      currentLoad = undefined;
      reloadTarget = -Infinity;
      deliver(events);
      release();
      if (endDue) endWhenReady();
      return;
    }
  };

  const checkSilence = async (): Promise<void> => {
    const connection = openedAt;
    const live = await options.isLive(signal).catch(() => undefined);
    if (signal.aborted || openedAt !== connection || !awaitingFirst) return;
    // Without any event the session hasn't started yet, so keep waiting.
    if (live === false && Number.isFinite(heldNewest())) {
      endDue = true;
      void reload();
    } else {
      silenceTimer = setTimeout(() => void checkSilence(), SILENCE_MS);
    }
  };

  const connectionOpened = (): void => {
    awaitingFirst = true;
    openedAt = Date.now();
    clearQuietTimers();
    quietTimer = setTimeout(() => {
      if (heldNewest() !== Infinity) void reload();
    }, QUIET_MS);
    silenceTimer = setTimeout(() => void checkSilence(), silenceLeft);
  };

  const connectionClosed = (): void => {
    clearQuietTimers();
    if (openedAt !== undefined && awaitingFirst) {
      silenceLeft = Math.max(0, silenceLeft - (Date.now() - openedAt));
    }
    openedAt = undefined;
  };

  const start = (): void => {
    if (signal.aborted) return;
    if (options.loaded().ended) return endWhenReady();
    options.openTail(
      {
        events(events) {
          if (signal.aborted) return;
          clearQuietTimers();
          silenceLeft = SILENCE_MS;
          // The session only looked over if its end hasn't been seen.
          if (endTimer === undefined) endDue = false;
          if (awaitingFirst) {
            awaitingFirst = false;
            const first = events[0]!.ts;
            // Not older than what is held, so events between the two may be missing.
            // Equal counts: several events can share a millisecond.
            if (first >= heldNewest()) void reload(first);
          }
          if (held) held.push(...events);
          else deliver(events);
        },
        status(next) {
          if (next === "ended") {
            connectionClosed();
            // A transport says so itself. The end may have been missed, so load it.
            endDue = true;
            if (endTimer === undefined) void reload();
            return;
          }
          if (next === "open") connectionOpened();
          else connectionClosed();
          setStatus(next);
        },
        error: fail,
      },
      signal,
    );
  };

  // Not synchronously, so a callback can already use the returned function.
  queueMicrotask(start);
  return stop;
}
