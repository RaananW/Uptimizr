import { anyEventSchema, type AnyEvent } from "@uptimizr/schema";
import { isFinalRefusal, ReplayAccessError } from "../errors.js";
import type { CollectorClient } from "./http.js";
import { parseJson, readSse } from "./sse.js";
import type { LiveStatus, LiveTransport } from "./types.js";

/** What a live connection reports to {@link followSession}. */
export interface TailListener {
  /** Validated events that arrived together. Never empty. */
  events(events: AnyEvent[]): void;
  status(status: LiveStatus): void;
  /** Final: the connection is not being retried. */
  error(error: ReplayAccessError): void;
}

/** Opens a live connection and keeps it open until `signal` aborts. */
export type OpenTail = (listener: TailListener, signal: AbortSignal) => void;

const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 15_000;
/** A connection that lasted this long worked, so the next retry starts from the base delay. */
const STABLE_MS = 5_000;

/** The wait before retry number `failures` (from 0): 1 s, doubling up to 15 s. */
export function retryDelay(failures: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** failures, RETRY_MAX_MS);
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** The built-in connection: the collector's per-session SSE tail. */
export function collectorTail(client: CollectorClient): OpenTail {
  async function run(listener: TailListener, signal: AbortSignal): Promise<void> {
    listener.status("connecting");
    let failures = 0;
    while (!signal.aborted) {
      let openedAt: number | undefined;
      try {
        // Fetches fresh credentials, so a token that expired meanwhile is replaced.
        const res = await client.tail(signal);
        if (signal.aborted) {
          void res.body?.cancel().catch(() => {});
          return;
        }
        if (res.body) {
          openedAt = Date.now();
          listener.status("open");
          for await (const frames of readSse(res.body, signal)) {
            const events = frames
              .filter((frame) => frame.event === "event")
              // Skips what isn't an event this version knows.
              .map((frame) => anyEventSchema.safeParse(parseJson(frame.data)).data)
              .filter((event) => event !== undefined);
            if (events.length > 0) listener.events(events);
          }
        }
      } catch (err) {
        if (signal.aborted) return;
        if (isFinalRefusal(err)) return listener.error(err);
      }
      if (signal.aborted) return;
      // However the connection ended, the session may go on: the collector also
      // closes a stream cleanly when its token expires.
      if (openedAt !== undefined && Date.now() - openedAt >= STABLE_MS) failures = 0;
      listener.status("reconnecting");
      await sleep(retryDelay(failures++), signal);
    }
  }
  return (listener, signal) => void run(listener, signal);
}

/** A host's own connection. Events it hands over in one task are delivered together. */
export function transportTail(transport: LiveTransport, sessionId: string): OpenTail {
  return (listener, signal) => {
    let batch: AnyEvent[] = [];
    const flush = (): void => {
      const events = batch;
      batch = [];
      if (events.length > 0 && !signal.aborted) listener.events(events);
    };
    let close: () => void;
    try {
      close = transport.subscribe(
        sessionId,
        (raw) => {
          const event = anyEventSchema.safeParse(raw).data;
          if (!event || signal.aborted) return;
          if (batch.push(event) === 1) queueMicrotask(flush);
        },
        {
          onStatus(status) {
            flush();
            if (!signal.aborted) listener.status(status);
          },
          onError(error) {
            flush();
            if (!signal.aborted) listener.error(error);
          },
        },
      );
    } catch (cause) {
      listener.error(
        new ReplayAccessError("network", {
          message: "transport.subscribe() failed",
          hint: "The original error is in `cause`.",
          cause,
        }),
      );
      return;
    }
    if (signal.aborted) close();
    else signal.addEventListener("abort", () => close(), { once: true });
  };
}
