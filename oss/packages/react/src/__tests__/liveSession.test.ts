// @vitest-environment node
import type { AnyEvent } from "@uptimizr/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollectorApi } from "../api";
import type { LiveEvent, LiveSessionState } from "../live";
// The client imports this on first use. Loaded up front, so no test waits for it.
import "../liveSession";

// The contract of `CollectorApi.liveSession`, which hosts call and override: what a
// consumer sees of the connection, whatever reads the stream underneath.

const BASE = "http://collector.test";
const SESSION = "s/1";
const MINT = "/api/v1/live/token";
const TAIL = "/api/v1/live/sessions/s%2F1";
const EVENTS = "/api/v1/sessions/s%2F1/events";

const event = (ts: number, extra: Record<string, unknown> = {}): AnyEvent =>
  ({
    type: "camera_sample",
    projectId: "p",
    sessionId: SESSION,
    ts,
    sdkVersion: "1.0.0",
    position: [0, 0, 0],
    direction: [0, 0, 1],
    ...extra,
  }) as unknown as AnyEvent;

const custom = (ts: number, props: Record<string, unknown>): AnyEvent =>
  event(ts, { type: "custom", name: "buy", props });

const range = (from: number, to: number): AnyEvent[] =>
  Array.from({ length: to - from + 1 }, (_, i) => event(from + i));

const frame = (e: unknown): string => `event: event\ndata: ${JSON.stringify(e)}\n\n`;

/** A collector behind `fetch`: it stores events, and sends the last 200 on connect. */
class FakeCollector {
  stored: AnyEvent[] = [];
  ring: AnyEvent[] = [];
  requests: { method: string; path: string; search: string; headers: Record<string, string> }[] =
    [];
  /** Replaces the answer to a path while it returns one. */
  answer: Record<string, (() => Response | undefined) | undefined> = {};
  private tails = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private encoder = new TextEncoder();

  get openTails(): number {
    return this.tails.size;
  }

  count(path: string): number {
    return this.requests.filter((r) => r.path === path).length;
  }

  ingest(...events: AnyEvent[]): void {
    this.stored.push(...events);
    this.ring = [...this.ring, ...events].slice(-200);
    this.send(events.map(frame).join(""));
  }

  send(text: string): void {
    for (const tail of this.tails) tail.enqueue(this.encoder.encode(text));
  }

  drop(): void {
    for (const tail of this.tails) tail.close();
    this.tails.clear();
  }

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const path = url.pathname;
    this.requests.push({
      method: init.method ?? "GET",
      path,
      search: url.search,
      headers: { ...(init.headers as Record<string, string>) },
    });
    const answer = this.answer[path]?.();
    if (answer) return answer;
    if (path === MINT) return Response.json({ token: `live-${this.count(MINT)}`, expiresAt: 0 });
    if (path === EVENTS) {
      // Like the collector: lines when asked for, else one array.
      return url.searchParams.get("format") === "ndjson"
        ? new Response(this.stored.map((e) => `${JSON.stringify(e)}\n`).join(""), {
            headers: { "content-type": "application/x-ndjson" },
          })
        : Response.json(this.stored);
    }
    if (path !== TAIL) return Response.json({ error: "Not Found" }, { status: 404 });
    let own: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        own = controller;
        this.tails.add(controller);
        controller.enqueue(this.encoder.encode(`: connected\n\n${this.ring.map(frame).join("")}`));
      },
      cancel: () => void this.tails.delete(own),
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
}

let collector: FakeCollector;
const realImmediate = setImmediate;

beforeEach(() => {
  vi.useFakeTimers();
  collector = new FakeCollector();
  vi.stubGlobal("fetch", collector.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Let `ms` pass, with everything that isn't a timer (streams, imports) settled before and after. */
async function pass(ms = 0): Promise<void> {
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => realImmediate(resolve));
  };
  await settle();
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

/**
 * A consumer that clears on `onReset`, as the contract suggests. `log` is the order of
 * things: `reset`, then each state as `status` or `status/count`.
 */
function consume(api: CollectorApi, onEvent?: (e: LiveEvent) => void) {
  const c = {
    held: [] as number[],
    events: [] as LiveEvent[],
    log: [] as string[],
    states: [] as LiveSessionState[],
    resets: 0,
    stop: () => {},
    get state() {
      return c.states.at(-1)!;
    },
  };
  c.stop = api.liveSession(
    SESSION,
    (e) => {
      onEvent?.(e);
      c.held.push(e.ts);
      c.events.push(e);
    },
    {
      onReset: () => {
        c.resets++;
        c.held = [];
        c.log.push("reset");
      },
      onState: (s) => {
        c.states.push({ ...s });
        const line = s.count ? `${s.status}/${s.count}` : s.status;
        if (c.log.at(-1) !== line) c.log.push(line);
      },
    },
  );
  return c;
}

const ts = (events: readonly AnyEvent[]): number[] => events.map((e) => e.ts);

describe("CollectorApi.liveSession", () => {
  it.each([
    ["key", new CollectorApi(BASE, ""), SESSION],
    ["URL", new CollectorApi("", "k"), SESSION],
    ["session", new CollectorApi(BASE, "k"), ""],
  ])("is idle without a %s", async (_, api, id) => {
    const onState = vi.fn();
    const onReset = vi.fn();
    const stop = api.liveSession(id, () => {}, { onState, onReset });
    expect(onState.mock.calls).toEqual([[{ status: "idle", gated: false, count: 0 }]]);
    await pass(5_000);
    stop();
    expect(onState).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();
    expect(collector.requests).toEqual([]);
  });

  it("starts with the collector's recent events, then delivers each new one", async () => {
    const recent = range(1, 3);
    collector.ingest(...recent);
    const c = consume(new CollectorApi(BASE, "k"));
    // The first reset and state come before the call returns.
    expect(c.log).toEqual(["connecting", "reset", "connecting"]);
    await pass();
    expect(c.held).toEqual([1, 2, 3]);
    collector.ingest(event(4));
    await pass();
    expect(c.held).toEqual([1, 2, 3, 4]);
    expect(c.events[3]).toEqual(event(4));
    expect(c.log).toEqual([
      "connecting",
      "reset",
      "connecting",
      "open",
      "open/1",
      "open/2",
      "open/3",
      "open/4",
    ]);
    c.stop();
  });

  it("only delivers the recent part of a long session, not all of it", async () => {
    collector.ingest(...range(1, 500));
    const c = consume(new CollectorApi(BASE, "k"));
    await pass(5_000);
    expect(c.held).toEqual(ts(range(301, 500)));
    expect(c.state.count).toBe(200);
    expect(collector.count(EVENTS)).toBe(0);
    c.stop();
  });

  it("keeps equal-looking events of the same millisecond", async () => {
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    collector.ingest(custom(5, { sku: "a" }));
    collector.ingest(custom(5, { sku: "b" }));
    await pass();
    expect(c.events.map((e) => (e.props as { sku: string }).sku)).toEqual(["a", "b"]);
    c.stop();
  });

  it("mints a token with the client's headers for each connection, and sends no key with it", async () => {
    const c = consume(new CollectorApi(`${BASE}/`, "k", "assistant"));
    await pass();
    collector.drop();
    await pass(1_000);
    expect(c.state.status).toBe("open");
    const [mint, tail] = collector.requests;
    expect(mint).toMatchObject({
      method: "POST",
      path: MINT,
      headers: { "x-api-key": "k", "x-uptimizr-client": "assistant" },
    });
    expect(tail).toMatchObject({ method: "GET", path: TAIL, search: "?token=live-1" });
    expect(tail!.headers).toEqual({ accept: "text/event-stream" });
    expect(collector.requests.at(-1)!.search).toBe("?token=live-2");
    c.stop();
  });

  it("goes through an overridden liveToken() and liveSessionUrl()", async () => {
    class HostApi extends CollectorApi {
      override liveToken = async () => ({ token: "host", expiresAt: 0 });
      override liveSessionUrl(token: string, id: string): string {
        return `${super.liveSessionUrl(token, id)}&region=eu`;
      }
    }
    const c = consume(new HostApi(BASE, "k"));
    await pass();
    expect(c.state.status).toBe("open");
    expect(collector.count(MINT)).toBe(0);
    expect(collector.requests.map((r) => r.search)).toEqual(["?token=host&region=eu"]);
    c.stop();
  });

  it("resets before a reconnection, whose recent events then fill the gap", async () => {
    collector.ingest(...range(1, 3));
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    collector.drop();
    await pass();
    expect(c.log.at(-1)).toBe("reconnecting/3");
    expect(c.resets).toBe(1);
    expect(c.held).toEqual([1, 2, 3]);
    collector.ingest(event(4)); // while nobody listens
    await pass(1_000);
    expect(c.resets).toBe(2);
    expect(c.held).toEqual([1, 2, 3, 4]);
    expect(c.state).toEqual({ status: "open", gated: false, count: 4 });
    expect(c.log.slice(c.log.indexOf("reconnecting/3"))).toEqual([
      "reconnecting/3",
      "reset",
      "reconnecting",
      "open",
      "open/1",
      "open/2",
      "open/3",
      "open/4",
    ]);
    c.stop();
  });

  it("stops for good on a 403 of the tail, and reports it as gated", async () => {
    collector.answer[TAIL] = () =>
      Response.json({ error: "raw session retention is disabled" }, { status: 403 });
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    expect(c.state).toEqual({ status: "idle", gated: true, count: 0 });
    expect(c.states.filter((s) => s.status === "idle")).toHaveLength(1);
    await pass(60_000);
    expect(collector.count(TAIL)).toBe(1);
    c.stop();
  });

  it.each([401, 404, 500, 503])("retries when the tail answers %i", async (status) => {
    let refusing = true;
    collector.answer[TAIL] = () =>
      refusing ? Response.json({ error: "no", code: "token_invalid" }, { status }) : undefined;
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    expect(c.state).toEqual({ status: "reconnecting", gated: false, count: 0 });
    refusing = false;
    await pass(15_000);
    expect(c.state.status).toBe("open");
    c.stop();
  });

  it.each([401, 403, 500])("retries when the token request answers %i", async (status) => {
    let refusing = true;
    collector.answer[MINT] = () =>
      refusing ? Response.json({ error: "no", code: "missing_capability" }, { status }) : undefined;
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    expect(c.state).toEqual({ status: "reconnecting", gated: false, count: 0 });
    refusing = false;
    await pass(15_000);
    expect(c.state.status).toBe("open");
    c.stop();
  });

  it("goes on when the handler throws, without counting that event", async () => {
    const c = consume(new CollectorApi(BASE, "k"), (e) => {
      if (e.ts === 2) throw new Error("host bug");
    });
    await pass();
    collector.ingest(...range(1, 3));
    await pass();
    expect(c.held).toEqual([1, 3]);
    expect(c.state).toEqual({ status: "open", gated: false, count: 2 });
    c.stop();
  });

  it("skips a malformed frame", async () => {
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    collector.send("event: event\ndata: {nope\n\n: ping\n\n");
    collector.ingest(event(1));
    await pass();
    expect(c.held).toEqual([1]);
    c.stop();
  });

  it.each(["at once", "while open", "while it waits to reconnect"])(
    "does nothing more once stopped %s",
    async (when) => {
      const c = consume(new CollectorApi(BASE, "k"));
      if (when !== "at once") await pass();
      if (when === "while it waits to reconnect") {
        collector.drop();
        await pass();
      }
      const calls = c.states.length;
      const resets = c.resets;
      c.stop();
      c.stop();
      await pass();
      collector.ingest(event(1));
      await pass(60_000);
      expect(collector.openTails).toBe(0);
      expect(collector.count(TAIL)).toBe(when === "at once" ? 0 : 1);
      expect(c.states).toHaveLength(calls);
      expect(c.resets).toBe(resets);
      expect(c.held).toEqual([]);
    },
  );

  it("delivers the end of the session", async () => {
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    collector.ingest(event(1), event(2, { type: "session_end", durationMs: 2, reason: "manual" }));
    await pass();
    expect(c.events.map((e) => e.type)).toEqual(["camera_sample", "session_end"]);
    c.stop();
  });
});

describe("events that a connection could have missed", () => {
  it("starts with the recent events when they reach what sessionEvents() returned", async () => {
    const api = new CollectorApi(BASE, "k");
    collector.ingest(...range(1, 300));
    await api.sessionEvents(SESSION);
    collector.ingest(...range(301, 400));
    const c = consume(api);
    await pass(5_000);
    expect(c.held).toEqual(ts(range(201, 400)));
    expect(collector.count(EVENTS)).toBe(1); // the caller's own
    c.stop();
  });

  it("starts with the whole session when more came in after sessionEvents()", async () => {
    const api = new CollectorApi(BASE, "k");
    collector.ingest(...range(1, 300));
    await api.sessionEvents(SESSION);
    collector.ingest(...range(301, 800));
    const c = consume(api);
    await pass();
    expect(c.held).toEqual(ts(range(1, 800)));
    expect(c.state).toEqual({ status: "open", gated: false, count: 800 });
    collector.ingest(event(801));
    await pass();
    expect(c.held.at(-1)).toBe(801);
    expect(c.resets).toBe(1);
    c.stop();
  });

  it("delivers the whole session once, after the reset, when a reconnection left a gap", async () => {
    collector.ingest(...range(1, 10));
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    collector.drop();
    collector.ingest(...range(11, 500));
    await pass(1_000);
    expect(c.resets).toBe(2);
    expect(c.held).toEqual(ts(range(1, 500)));
    expect(c.state).toEqual({ status: "open", gated: false, count: 500 });
    // The next connection has no gap, and starts over as usual.
    collector.drop();
    await pass(2_000);
    expect(c.resets).toBe(3);
    expect(c.held).toEqual(ts(range(301, 500)));
    c.stop();
  });

  it.each([401, 403, 500])("goes on live when loading the session answers %i", async (status) => {
    let refusing = true;
    collector.answer[EVENTS] = () =>
      refusing ? Response.json({ error: "no", code: "missing_capability" }, { status }) : undefined;
    collector.ingest(...range(1, 10));
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    collector.drop();
    collector.ingest(...range(11, 500));
    await pass(1_000);
    collector.ingest(event(501));
    await pass();
    expect(c.state.status).toBe("open");
    expect(c.held).toEqual(ts(range(301, 501)));
    refusing = false;
    await pass(15_000);
    // What was missing comes late, and nothing comes twice.
    expect([...c.held].sort((a, b) => a - b)).toEqual(ts(range(1, 501)));
    expect(c.resets).toBe(2);
    c.stop();
  });

  it("does not load a silent session, nor reset while it checks whether it is over", async () => {
    collector.stored = range(1, 300);
    const c = consume(new CollectorApi(BASE, "k"));
    const heartbeat = setInterval(() => collector.send(": ping\n\n"), 15_000);
    await pass(31 * 60_000);
    expect(collector.count("/api/v1/live/presence")).toBeGreaterThan(0);
    expect(collector.count(EVENTS)).toBe(0);
    expect(c.resets).toBe(1);
    expect(c.state).toEqual({ status: "open", gated: false, count: 0 });
    clearInterval(heartbeat);
    c.stop();
  });
});

describe("the end of the session", () => {
  it("closes the connection shortly after, and is idle but not gated", async () => {
    const c = consume(new CollectorApi(BASE, "k"));
    await pass();
    collector.ingest(event(1), event(2, { type: "session_end", durationMs: 2, reason: "manual" }));
    await pass(1_000);
    collector.ingest(event(3)); // a closing page sends its last batches in parallel
    await pass(2_000);
    expect(c.held).toEqual([1, 2, 3]);
    expect(c.state).toEqual({ status: "idle", gated: false, count: 3 });
    expect(collector.openTails).toBe(0);
    await pass(60_000);
    expect(collector.count(TAIL)).toBe(1);
    c.stop();
  });
});

it("skips events the schema doesn't know", async () => {
  const c = consume(new CollectorApi(BASE, "k"));
  await pass();
  collector.ingest(event(1, { type: "from_the_future" }), event(2));
  await pass();
  expect(c.held).toEqual([2]);
  c.stop();
});
