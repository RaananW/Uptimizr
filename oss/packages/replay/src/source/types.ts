import type { AnyEvent } from "@uptimizr/schema";
import type { ReplayAccessError } from "../errors.js";

/**
 * - `connecting`: the first connection is being opened.
 * - `open`: connected to the live tail.
 * - `reconnecting`: the connection was lost and is being retried.
 * - `ended`: the session is over. Nothing more will arrive.
 * - `idle`: not following, e.g. after a final refusal.
 */
export type LiveStatus = "idle" | "connecting" | "open" | "reconnecting" | "ended";

export interface LiveHooks {
  onStatus?(status: LiveStatus): void;
  /** Final: the source has stopped retrying. */
  onError?(error: ReplayAccessError): void;
}

export interface LiveFollowOptions extends LiveHooks {
  /**
   * `ts` of the newest event you hold, if you loaded the session some other way
   * than with this source's `backfill()`. Only a gap after it loads the session
   * again. `Infinity` starts at the live tail: the recent events the collector
   * sends on connect come first, and nothing older is loaded for them.
   */
  loadedUntil?: number;
}

/**
 * Replaces the built-in SSE connection of {@link ReplaySource.follow} (a
 * WebSocket, a bus your app already has). Report `open` through `hooks.onStatus`
 * after every connect and reconnect: that is when the source checks for events
 * missed in between.
 */
export interface LiveTransport {
  subscribe(sessionId: string, onEvent: (event: AnyEvent) => void, hooks?: LiveHooks): () => void;
}

/** How the source authenticates. Pass exactly one. */
export type CollectorAuth =
  /** Returns a session-scoped token. Called for every request, sent as `Authorization: Bearer`. */
  | { getToken: () => Promise<string> }
  /** Returns the headers to send, and nothing is added to them. Called for every request. */
  | { getHeaders: () => Promise<Record<string, string>> }
  /** A `query:raw` project key. Development only: anyone who can open the page can read it. */
  | { apiKey: string };

export type CollectorSourceOptions = CollectorAuth & {
  /** Collector base URL, e.g. `https://collect.example.com`. May include a path. */
  endpoint: string;
  /** Session to load and follow. */
  sessionId: string;
  /** Replaces the live connection that `follow()` opens. */
  transport?: LiveTransport;
  /** Override the global `fetch`, e.g. to send cookies cross-origin. */
  fetchImpl?: typeof fetch;
  /**
   * Called when `backfill()` skips a stored event that isn't valid, with the number skipped so far.
   */
  onMalformedLine?: (count: number) => void;
};

/** Where a replay gets its events: the recorded part and, for a live session, the rest. */
export interface ReplaySource {
  /** The events stored so far, oldest first. Throws {@link ReplayAccessError}. */
  backfill(): AsyncIterable<AnyEvent>;
  /** Whether the session is live right now. Throws {@link ReplayAccessError}. */
  isLive(): Promise<boolean>;
  /**
   * Deliver new events until the session ends or the returned function is called.
   * Reconnects by itself. When events may have been missed it delivers the whole
   * session again, so `onEvents` must tolerate events it already has.
   */
  follow(onEvents: (events: readonly AnyEvent[]) => void, options?: LiveFollowOptions): () => void;
}
