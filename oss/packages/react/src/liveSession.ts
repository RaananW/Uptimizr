// The live tail of `CollectorApi.liveSession`, on top of the live source of
// `@uptimizr/replay`. Only reached through `import()`, so the core entry doesn't
// load the replay package and its schema validation.

import { createCollectorSource, ReplayPlayer } from "@uptimizr/replay";
import type { AnyEvent } from "@uptimizr/schema";
import type { LiveSessionOptions, LiveToken } from "./api";
import type { LiveEvent, LiveSessionState } from "./live";

/** How a `CollectorApi` reaches the session. */
export interface LiveSessionConnection {
  endpoint: string;
  apiKey: string;
  sessionId: string;
  /** `ts` of the newest event the caller has loaded, or `Infinity` to start at the live tail. */
  loadedUntil: number;
  liveToken(): Promise<LiveToken>;
  liveSessionUrl(token: string): string;
}

/**
 * Follow a session with the contract of `CollectorApi.liveSession`, which differs
 * from the source's in three ways:
 *
 * - The consumer starts over with each connection (`onReset`). The source delivers
 *   across connections and leaves repeats to its consumer.
 * - No event comes twice within a connection, although the source may load the
 *   whole session into it after a gap.
 * - Only a 403 of the tail ends it. Every other refusal is retried.
 *
 * The caller has already reported the first reset and the `connecting` state.
 */
export function followLiveSession(
  connection: LiveSessionConnection,
  handler: (event: LiveEvent) => void,
  options: LiveSessionOptions = {},
): () => void {
  const { endpoint, apiKey, sessionId } = connection;
  const id = encodeURIComponent(sessionId);
  let stopped = false;
  let token = "";
  let connections = 0;
  let state: LiveSessionState = { status: "connecting", gated: false, count: 0 };

  const setState = (change: Partial<LiveSessionState>): void => {
    if (stopped) return;
    state = { ...state, ...change };
    options.onState?.(state);
  };

  const deliver = (events: readonly AnyEvent[]): void => {
    for (const event of events) {
      if (stopped) return;
      try {
        handler(event as unknown as LiveEvent);
        setState({ count: state.count + 1 });
      } catch {
        // A consumer's bug costs it this event, not the connection.
      }
    }
  };

  /**
   * What this connection has delivered, once the source has loaded the stored
   * session: a player holds a session and reports only what is new to it. Until
   * then nothing can repeat, and every event goes straight through.
   */
  let delivered: ReplayPlayer | null = null;
  const trackDelivered = (): ReplayPlayer => {
    const player = new ReplayPlayer([], { reset() {}, apply() {} }, { live: true });
    player.on("append", deliver);
    return player;
  };

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // The source's only POST. A host may override how the token is minted.
    if (init?.method === "POST") {
      const minted = await connection.liveToken();
      token = minted.token;
      return new Response(JSON.stringify(minted));
    }
    const path = String(input).split("?")[0]!;
    const isTail = path.endsWith(`/live/sessions/${id}`);
    if (isTail && connections++ > 0 && !stopped) {
      delivered &&= trackDelivered();
      options.onReset?.();
      setState({ count: 0 });
    }
    // The source asks for these before a connection's first event, or with it.
    if (path.endsWith(`/sessions/${id}/events`)) delivered ??= trackDelivered();

    const res = await fetch(isTail ? connection.liveSessionUrl(token) : input, init);
    if (res.ok || (isTail && res.status === 403)) return res;
    void res.body?.cancel().catch(() => {});
    throw new Error(`collector answered ${res.status}`); // the source retries what throws
  };

  const stop = createCollectorSource({ endpoint, apiKey, sessionId, fetchImpl }).follow(
    (events) => {
      if (delivered) delivered.append(events);
      else deliver(events);
    },
    {
      loadedUntil: connection.loadedUntil,
      onStatus(status) {
        if (status === "ended") setState({ status: "idle" });
        // `idle` comes with an error, which says more.
        else if (status !== "idle" && status !== state.status) setState({ status });
      },
      onError: (error) => setState({ status: "idle", gated: error.status === 403 }),
    },
  );
  return () => {
    stopped = true;
    stop();
  };
}
