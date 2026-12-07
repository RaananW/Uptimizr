import type { AnyEvent } from "@uptimizr/schema";

export const SESSION = "s/1";
export const EVENTS = "/api/v1/sessions/s%2F1/events";
export const TAIL = "/api/v1/live/sessions/s%2F1";
export const PRESENCE = "/api/v1/live/presence";
export const MINT = "/api/v1/live/token";

export function event(
  ts: number,
  type: "camera_sample" | "session_end" = "camera_sample",
): AnyEvent {
  const payload =
    type === "session_end"
      ? { durationMs: ts, reason: "manual" }
      : { position: [0, 0, 0], direction: [0, 0, 1] };
  return {
    type,
    projectId: "p",
    sessionId: SESSION,
    ts,
    sdkVersion: "1.0.0",
    ...payload,
  } as AnyEvent;
}

export const range = (from: number, to: number): AnyEvent[] =>
  Array.from({ length: to - from + 1 }, (_, i) => event(from + i));

export const frame = (e: unknown): string => `event: event\ndata: ${JSON.stringify(e)}\n\n`;

interface Recorded {
  method: string;
  path: string;
  search: string;
  headers: Record<string, string>;
}

/**
 * A collector behind a fake `fetch`, with the live behavior of the real one: a
 * 200-event ring per session that is sent on connect and cleared by
 * `session_end`, and presence that only knows sessions seen since it started.
 */
export class FakeCollector {
  stored: AnyEvent[] = [];
  ring: AnyEvent[] = [];
  live = false;
  down = false;
  requests: Recorded[] = [];
  /** Replaces the answer to a path. `undefined` means the normal answer. */
  answer: Record<string, (() => Response | undefined | Promise<Response | undefined>) | undefined> =
    {};
  cancelled = 0;
  private tails = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private encoder = new TextEncoder();

  get openTails(): number {
    return this.tails.size;
  }

  count(path: string): number {
    return this.requests.filter((r) => r.path === path).length;
  }

  /** Ingest one SDK batch. It goes out on the tail as one network chunk. */
  ingest(events: AnyEvent[], { store = true } = {}): void {
    if (store) this.stored.push(...events);
    for (const e of events) {
      if (e.type === "session_end") {
        this.ring = [];
        this.live = false;
      } else {
        this.ring = [...this.ring, e].slice(-200);
        this.live = true;
      }
    }
    this.sendRaw(events.map(frame).join(""));
  }

  sendRaw(text: string): void {
    for (const tail of this.tails) tail.enqueue(this.encoder.encode(text));
  }

  /** Cut the viewers' connections. */
  drop(how: "close" | "error" = "close"): void {
    for (const tail of this.tails) {
      if (how === "close") tail.close();
      else tail.error(new TypeError("terminated"));
    }
    this.tails.clear();
  }

  /** The process goes away: connections, ring and presence are lost. */
  kill(): void {
    this.drop("error");
    this.down = true;
    this.ring = [];
    this.live = false;
  }

  private stream(first: string): Response {
    let own: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        own = controller;
        this.tails.add(controller);
        controller.enqueue(this.encoder.encode(`: connected\n\n${first}`));
      },
      cancel: () => {
        this.cancelled += 1;
        this.tails.delete(own);
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }

  fetch = (async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname.replace(/^\/analytics/, "");
    this.requests.push({
      method: init.method ?? "GET",
      path,
      search: url.search,
      headers: init.headers as Record<string, string>,
    });
    if (this.down) throw new TypeError("fetch failed");
    const answer = await this.answer[path]?.();
    if (answer) return answer;
    switch (path) {
      case MINT:
        return Response.json({ token: `live-${this.count(MINT)}`, expiresAt: 0 });
      case EVENTS:
        return new Response(this.stored.map((e) => `${JSON.stringify(e)}\n`).join(""), {
          headers: { "content-type": "application/x-ndjson" },
        });
      case TAIL:
        return this.stream(this.ring.map(frame).join(""));
      case PRESENCE: {
        const sessions = [{ sessionId: "other" }, ...(this.live ? [{ sessionId: SESSION }] : [])];
        return this.stream(`event: presence\ndata: ${JSON.stringify({ sessions })}\n\n`);
      }
      default:
        return Response.json({ error: "Not Found" }, { status: 404 });
    }
  }) as typeof fetch;
}

export const refuse = (status: number, code: string): Response =>
  Response.json({ error: "refused", code }, { status });
