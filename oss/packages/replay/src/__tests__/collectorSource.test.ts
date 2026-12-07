import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { ReplayAccessError } from "../errors.js";
import { createCollectorSource } from "../source/collectorSource.js";
import type {
  CollectorAuth,
  CollectorSourceOptions,
  LiveFollowOptions,
  LiveHooks,
  LiveTransport,
} from "../source/types.js";

const SESSION = "s/1";
const EVENTS = "/api/v1/sessions/s%2F1/events";
const TAIL = "/api/v1/live/sessions/s%2F1";
const PRESENCE = "/api/v1/live/presence";
const MINT = "/api/v1/live/token";

function event(ts: number, type: "camera_sample" | "session_end" = "camera_sample"): AnyEvent {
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

const range = (from: number, to: number): AnyEvent[] =>
  Array.from({ length: to - from + 1 }, (_, i) => event(from + i));

const frame = (e: unknown): string => `event: event\ndata: ${JSON.stringify(e)}\n\n`;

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
class FakeCollector {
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

const refuse = (status: number, code: string): Response =>
  Response.json({ error: "refused", code }, { status });

let collector: FakeCollector;
const unhandled = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  collector = new FakeCollector();
  unhandled.mockReset();
  process.on("unhandledRejection", unhandled);
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve, 0));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

const tick = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

function source(
  auth: CollectorAuth = { apiKey: "utk_secret" },
  extra: Partial<Pick<CollectorSourceOptions, "endpoint" | "transport" | "fetchImpl">> = {},
) {
  return createCollectorSource({
    endpoint: "https://c.example",
    sessionId: SESSION,
    fetchImpl: collector.fetch,
    ...auth,
    ...extra,
  });
}

async function collect(events: AsyncIterable<AnyEvent>): Promise<AnyEvent[]> {
  const out: AnyEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

/** Follow with recording callbacks. */
function follow(
  from: ReturnType<typeof source>,
  onBatch?: () => void,
  options: Pick<LiveFollowOptions, "loadedUntil"> = {},
) {
  const batches: number[][] = [];
  const log: string[] = [];
  const errors: ReplayAccessError[] = [];
  const stop = from.follow(
    (events) => {
      batches.push(events.map((e) => e.ts));
      onBatch?.();
    },
    {
      ...options,
      onStatus: (status) => log.push(status),
      onError: (error) => {
        log.push("error");
        errors.push(error);
      },
    },
  );
  /** Every distinct `ts` delivered, in order. */
  const seen = (): number[] => [...new Set(batches.flat())].sort((a, b) => a - b);
  return { batches, log, errors, stop, seen };
}

const MINUTE = 60_000;

const numbers = (from: number, to: number): number[] => range(from, to).map((e) => e.ts);

describe("backfill", () => {
  it("yields the stored events and skips malformed lines", async () => {
    const lines = [JSON.stringify(event(1)), "not json", `{"type":"x"}`, JSON.stringify(event(2))];
    collector.answer[EVENTS] = () =>
      new Response(lines.join("\n"), { headers: { "content-type": "application/x-ndjson" } });
    expect((await collect(source().backfill())).map((e) => e.ts)).toEqual([1, 2]);
  });

  it("reads the JSON array of a collector without NDJSON", async () => {
    collector.answer[EVENTS] = () => Response.json([event(2), event(1)]);
    expect((await collect(source().backfill())).map((e) => e.ts)).toEqual([1, 2]);
  });

  it("fetches a new token once when the first has expired, then gives up", async () => {
    let tokens = 0;
    const getToken = async (): Promise<string> => `t${++tokens}`;
    collector.stored = range(1, 2);
    collector.answer[EVENTS] = () => (tokens === 1 ? refuse(401, "token_expired") : undefined);
    expect(await collect(source({ getToken }).backfill())).toHaveLength(2);
    expect(collector.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer t1",
      "Bearer t2",
    ]);

    collector.answer[EVENTS] = () => refuse(401, "token_expired");
    await expect(collect(source({ getToken }).backfill())).rejects.toMatchObject({
      reason: "token_expired",
      status: 401,
    });
    expect(collector.count(EVENTS)).toBe(4);
  });

  it("wraps a failing getToken, and passes a ReplayAccessError through", async () => {
    const cause = new Error("backend down");
    const failing = source({ getToken: () => Promise.reject(cause) });
    await expect(collect(failing.backfill())).rejects.toMatchObject({ reason: "network", cause });

    const own = new ReplayAccessError("unauthorized", { message: "signed out" });
    const signedOut = source({ getToken: () => Promise.reject(own) });
    await expect(collect(signedOut.backfill())).rejects.toBe(own);

    const empty = source({ getToken: async () => undefined as unknown as string });
    await expect(collect(empty.backfill())).rejects.toMatchObject({ reason: "unauthorized" });
    expect(collector.requests).toEqual([]);
  });
});

describe("isLive", () => {
  it("reads one presence snapshot and closes the stream", async () => {
    expect(await source().isLive()).toBe(false);
    collector.live = true;
    expect(await source().isLive()).toBe(true);
    expect(collector.openTails).toBe(0);
    expect(collector.cancelled).toBe(2);
  });

  it("throws a ReplayAccessError for a refusal and for a stream without a snapshot", async () => {
    collector.answer[PRESENCE] = () => refuse(401, "token_invalid");
    await expect(source().isLive()).rejects.toMatchObject({ reason: "unauthorized" });
    for (const text of ["", "event: presence\ndata: nope\n\n", "event: presence\ndata: {}\n\n"]) {
      collector.answer[PRESENCE] = () => new Response(text);
      await expect(source().isLive()).rejects.toMatchObject({ reason: "network" });
    }
  });
});

describe("authentication", () => {
  /** Make the events, presence and tail requests once each. */
  async function exercise(from: ReturnType<typeof source>): Promise<void> {
    collector.ingest(range(1, 3));
    await collect(from.backfill());
    await from.isLive();
    const { stop, log } = follow(from);
    await tick();
    expect(log).toEqual(["connecting", "open"]);
    stop();
  }

  it("getToken: a Bearer header per request, never in a URL", async () => {
    let tokens = 0;
    await exercise(source({ getToken: async () => `secret${++tokens}` }));
    expect(collector.requests.map((r) => [r.path, r.search, r.headers.authorization])).toEqual([
      [EVENTS, "?format=ndjson", "Bearer secret1"],
      [PRESENCE, "", "Bearer secret2"],
      [TAIL, "", "Bearer secret3"],
    ]);
  });

  it("getHeaders: exactly the host's headers on every request", async () => {
    const headers = { "x-csrf": "1", Authorization: "Basic abc" };
    await exercise(source({ getHeaders: async () => headers }));
    expect(collector.requests.map((r) => [r.path, r.search])).toEqual([
      [EVENTS, "?format=ndjson"],
      [PRESENCE, ""],
      [TAIL, ""],
    ]);
    for (const r of collector.requests) expect(r.headers).toEqual(headers);
  });

  it("apiKey: x-api-key for events, an exchanged ?token= for the live routes", async () => {
    await exercise(source({ apiKey: "utk_secret" }));
    expect(
      collector.requests.map((r) => [r.method, r.path, r.search, r.headers["x-api-key"]]),
    ).toEqual([
      ["GET", EVENTS, "?format=ndjson", "utk_secret"],
      ["POST", MINT, "", "utk_secret"],
      ["GET", PRESENCE, "?token=live-1", undefined],
      ["POST", MINT, "", "utk_secret"],
      ["GET", TAIL, "?token=live-2", undefined],
    ]);
  });

  it.each(["https://c.example/analytics", "https://c.example/analytics/"])(
    "works with the endpoint %s",
    async (endpoint) => {
      const urls = new Set<string>();
      const fetchImpl = ((url: string, init?: RequestInit) => {
        urls.add(url.split("?")[0]!);
        return collector.fetch(url, init);
      }) as typeof fetch;
      await exercise(source({ apiKey: "k" }, { endpoint, fetchImpl }));
      expect([...urls]).toEqual(
        [EVENTS, MINT, PRESENCE, TAIL].map((path) => `https://c.example/analytics${path}`),
      );
    },
  );
});

describe("follow", () => {
  it("delivers each network chunk as one batch and skips malformed frames", async () => {
    collector.ingest(range(1, 3));
    const from = source();
    await collect(from.backfill());
    const { batches, log, stop } = follow(from);
    await tick();
    expect(batches).toEqual([[1, 2, 3]]); // the ring
    collector.ingest(range(4, 6));
    await tick();
    const bad = `event: event\ndata: nope\n\n${frame({ type: "unknown", ts: 8 })}: ping\n\n`;
    collector.sendRaw(`${frame(event(7))}${bad}event: other\ndata: {}\n\n${frame(event(8))}`);
    await tick();
    collector.sendRaw(bad);
    await tick();
    // A frame split across chunks arrives with the second one.
    const split = frame(event(9)).replaceAll("\n", "\r\n");
    collector.sendRaw(split.slice(0, 30));
    await tick();
    collector.sendRaw(split.slice(30));
    await tick();
    expect(batches.slice(1)).toEqual([[4, 5, 6], [7, 8], [9]]);
    expect(log).toEqual(["connecting", "open"]);
    expect(collector.count(EVENTS)).toBe(1);
    stop();
  });

  it("loads the whole session when backfill() was not used, or not to the end", async () => {
    collector.ingest(range(1, 300));
    const { batches, stop } = follow(source());
    await tick();
    expect(batches).toEqual([numbers(1, 300), numbers(101, 300)]);
    stop();

    const partial = source();
    for await (const _ of partial.backfill()) break;
    const second = follow(partial);
    await tick();
    expect(second.batches[0]).toEqual(numbers(1, 300));
    second.stop();
  });

  it("does not let a throwing callback break the connection", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    collector.ingest(range(1, 3));
    const { batches, stop, log } = follow(source(), () => {
      throw new Error("host bug");
    });
    await tick();
    collector.ingest([event(4)]);
    await tick();
    expect(batches.at(-1)).toEqual([4]);
    expect(log).toEqual(["connecting", "open"]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    stop();
  });

  it("reconnects with a growing delay and fetches credentials for each connection", async () => {
    collector.ingest(range(1, 3));
    const { log, stop, batches } = follow(source());
    await tick();
    collector.kill();
    await tick();
    const attempts: number[] = [];
    for (const wait of [1_000, 2_000, 4_000, 8_000, 15_000, 15_000]) {
      await tick(wait - 1);
      attempts.push(collector.count(MINT));
      await tick(1);
    }
    expect(attempts).toEqual([1, 2, 3, 4, 5, 6]);
    expect(log).toEqual(["connecting", "open", "reconnecting"]);
    collector.down = false;
    collector.ingest([event(4)]);
    await tick(15_000);
    expect(log).toEqual(["connecting", "open", "reconnecting", "open"]);
    expect(batches.at(-1)).toEqual([4]);
    stop();
  });

  it("keeps backing off when connections open and break at once", async () => {
    collector.ingest(range(1, 3));
    const { stop } = follow(source());
    for (let i = 0; i < 60; i++) {
      await tick(1_000);
      collector.drop();
    }
    expect(collector.count(TAIL)).toBeLessThan(10);
    stop();
  });

  it("replaces a connection that goes silent, but not one with heartbeats", async () => {
    collector.ingest(range(1, 3));
    const { log, stop } = follow(source());
    for (let i = 0; i < 10; i++) {
      await tick(15_000);
      collector.sendRaw(": ping\n\n");
    }
    expect(log).toEqual(["connecting", "open"]);
    await tick(46_000);
    expect(log).toEqual(["connecting", "open", "reconnecting", "open"]);
    expect(collector.openTails).toBe(1);
    stop();
  });

  it("retries a 503, a 500 and a failing getToken", async () => {
    collector.ingest(range(1, 3));
    const failures = [
      Response.json({ error: "live connection limit reached" }, { status: 503 }),
      Response.json({}, { status: 500 }),
    ];
    collector.answer[TAIL] = () => failures.shift();
    let tokens = 0;
    const getToken = async (): Promise<string> => {
      if (++tokens === 3) throw new Error("backend down");
      return "t";
    };
    const { log, errors, stop } = follow(source({ getToken }));
    await tick(1_000 + 2_000 + 4_000);
    expect(log).toEqual(["connecting", "reconnecting", "open"]);
    expect(errors).toEqual([]);
    stop();
  });

  it("gets a new token at once when one expired", async () => {
    collector.ingest(range(1, 3));
    let tokens = 0;
    collector.answer[TAIL] = () => (tokens === 1 ? refuse(401, "token_expired") : undefined);
    const { log, stop } = follow(source({ getToken: async () => `t${++tokens}` }));
    await tick();
    expect(log).toEqual(["connecting", "open"]);
    stop();
  });

  it("backs off when every token it gets has expired", async () => {
    collector.ingest(range(1, 3));
    let tokens = 0;
    collector.answer[TAIL] = () => refuse(401, "token_expired");
    const { log, errors, stop } = follow(source({ getToken: async () => `t${++tokens}` }));
    await tick(60_000);
    // Attempts at 0, 1, 3, 7, 15, 30, 45 and 60 s, each with one immediate refresh.
    expect(tokens).toBe(16);
    expect(log).toEqual(["connecting", "reconnecting"]);
    expect(errors).toEqual([]);
    stop();
  });

  it("treats the text of older collectors for a stale live token as expired", async () => {
    collector.ingest(range(1, 3));
    const answers = [Response.json({ error: "invalid or expired live token" }, { status: 401 })];
    collector.answer[TAIL] = () => answers.shift();
    const { log, stop } = follow(source());
    await tick();
    expect(log).toEqual(["connecting", "open"]);
    expect(collector.count(MINT)).toBe(2);
    stop();
  });

  it.each([
    ["the tail", TAIL, 403, "retention_off", "retention_off"],
    ["the tail", TAIL, 403, "token_scope", "token_scope"],
    ["the tail", TAIL, 401, "token_invalid", "unauthorized"],
    ["the token exchange", MINT, 403, "missing_capability", "missing_capability"],
    ["a reload", EVENTS, 403, "missing_capability", "missing_capability"],
  ])("stops when %s is refused (%s %i %s)", async (_what, path, status, code, reason) => {
    collector.ingest(range(1, 3));
    collector.answer[path] = () => refuse(status, code);
    const { log, errors, batches } = follow(source());
    await tick(120_000);
    expect(log.slice(-2)).toEqual(["idle", "error"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ reason, status });
    expect(String(errors[0])).not.toMatch(/utk_secret|live-\d/);
    expect(batches).toEqual([]);
    expect(collector.count(path)).toBe(1);
    expect(collector.openTails).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("gaps", () => {
  /** Backfill, follow and wait for the connection. */
  async function connected() {
    const from = source();
    await collect(from.backfill());
    const followed = follow(from);
    await tick();
    return followed;
  }

  it("does not reload when the connection's first event is already held", async () => {
    collector.ingest(range(1, 100));
    const { stop, seen } = await connected();
    collector.drop();
    collector.ingest(range(101, 150));
    await tick(1_000);
    expect(seen()).toEqual(numbers(1, 150));
    expect(collector.count(EVENTS)).toBe(1);
    stop();
  });

  it("reloads when more was missed than the collector's ring holds", async () => {
    collector.ingest(range(1, 100));
    const { batches, stop } = await connected();
    batches.length = 0;
    collector.drop();
    collector.ingest(range(101, 500));
    await tick(1_000);
    // The reload comes first, so older events arrive before newer ones.
    expect(batches).toEqual([numbers(1, 500), numbers(301, 500)]);
    stop();
  });

  it("covers the time between backfill and the first connection", async () => {
    collector.ingest(range(1, 100));
    const from = source();
    await collect(from.backfill());
    collector.ingest(range(101, 400));
    const { batches, stop } = follow(from);
    await tick();
    expect(batches).toEqual([numbers(1, 400), numbers(201, 400)]);
    stop();
  });

  describe("loadedUntil", () => {
    it("stands in for backfill(): only a gap after it is loaded", async () => {
      collector.ingest(range(1, 300));
      const near = follow(source(), undefined, { loadedUntil: 250 });
      await tick(2_000);
      expect(near.batches).toEqual([numbers(101, 300)]);
      expect(collector.count(EVENTS)).toBe(0);
      near.stop();
      const far = follow(source(), undefined, { loadedUntil: 50 });
      await tick(2_000);
      expect(far.batches).toEqual([numbers(1, 300), numbers(101, 300)]);
      far.stop();
    });

    it("Infinity starts at the live tail, and still covers a later gap", async () => {
      collector.ingest(range(1, 300));
      const { batches, stop } = follow(source(), undefined, { loadedUntil: Infinity });
      await tick(2_000);
      expect(batches).toEqual([numbers(101, 300)]);
      expect(collector.count(EVENTS)).toBe(0);
      collector.drop();
      collector.ingest(range(301, 600));
      await tick(1_000);
      expect(batches.slice(1)).toEqual([numbers(1, 600), numbers(401, 600)]);
      stop();
    });

    it("Infinity loads nothing for a session that is silent", async () => {
      collector.stored = range(1, 300);
      const { batches, log, stop } = follow(source(), undefined, { loadedUntil: Infinity });
      const heartbeat = setInterval(() => collector.sendRaw(": ping\n\n"), 15_000);
      await tick(61 * MINUTE);
      expect(batches).toEqual([]);
      expect(log).toEqual(["connecting", "open"]);
      collector.ingest(range(301, 302));
      await tick();
      expect(batches).toEqual([[301, 302]]);
      expect(collector.count(EVENTS)).toBe(0);
      clearInterval(heartbeat);
      stop();
    });
  });

  it("covers a collector restart, which empties the ring", async () => {
    collector.ingest(range(1, 100));
    const { seen, log, stop } = await connected();
    // Stored, but the connection broke before they were sent.
    collector.drop("error");
    collector.ingest(range(101, 110));
    collector.kill();
    await tick(10_000);
    collector.down = false;
    await tick(15_000);
    expect(log).toEqual(["connecting", "open", "reconnecting", "open"]);
    expect(seen()).toEqual(numbers(1, 110)); // without waiting for a new event
    // The SDK is backing off. Until it sends again, presence doesn't list the session.
    const heartbeat = setInterval(() => collector.sendRaw(": ping\n\n"), 15_000);
    await tick(60_000);
    collector.ingest(range(111, 120));
    await tick();
    expect(seen()).toEqual(numbers(1, 120));
    expect(log.at(-1)).toBe("open");
    clearInterval(heartbeat);
    stop();
  });

  it("waits for the store when the live event arrives before it is stored", async () => {
    collector.ingest(range(1, 100));
    const { batches, stop } = await connected();
    batches.length = 0;
    collector.drop();
    collector.ingest(range(101, 500), { store: false });
    await tick(1_100);
    expect(batches).toEqual([]);
    collector.stored.push(...range(101, 500));
    await tick(1_000);
    expect(batches).toEqual([numbers(1, 500), numbers(301, 500)]);
    stop();
  });

  it("gives up waiting for an event that is never stored", async () => {
    collector.ingest(range(1, 3));
    const { batches, stop } = await connected();
    batches.length = 0;
    collector.kill();
    collector.down = false;
    await tick(1_000);
    collector.ingest([event(10)], { store: false });
    await tick(2_000);
    expect(batches).toEqual([[1, 2, 3], [10]]);
    stop();
  });

  it("goes on live while a reload fails, and repeats it until it works", async () => {
    collector.ingest(range(1, 100));
    const { batches, errors, stop } = await connected();
    collector.drop();
    collector.ingest(range(101, 500));
    collector.answer[EVENTS] = () => Response.json({}, { status: 500 });
    await tick(1_000);
    expect(batches.at(-1)).toEqual(numbers(301, 500));
    collector.ingest([event(501)]);
    await tick(3_000);
    expect(batches.at(-1)).toEqual([501]);
    collector.answer[EVENTS] = undefined;
    await tick(4_000);
    expect(batches.at(-1)).toEqual(numbers(1, 501));
    expect(errors).toEqual([]);
    const loads = collector.count(EVENTS);
    await tick(30_000);
    expect(collector.count(EVENTS)).toBe(loads);
    stop();
  });

  it("starts a reload over when a newer connection may have missed more", async () => {
    collector.ingest(range(1, 100));
    const { seen, stop } = await connected();
    collector.drop();
    collector.ingest(range(101, 400));
    // This load never answers.
    collector.answer[EVENTS] = () => new Promise(() => {});
    await tick(1_000);
    collector.drop();
    collector.ingest(range(401, 700));
    collector.answer[EVENTS] = undefined;
    await tick(2_000);
    expect(seen()).toEqual(numbers(1, 700));
    stop();
  });
});

describe("a stream that ends when its token expires", () => {
  /** Follow with numbered tokens until the first one runs out. */
  async function untilExpiry() {
    let tokens = 0;
    collector.ingest(range(1, 100));
    const from = source({ getToken: async () => `s1.${++tokens}` });
    await collect(from.backfill());
    const followed = follow(from);
    const heartbeat = setInterval(() => collector.sendRaw(": ping\n\n"), 15_000);
    await tick(15 * MINUTE);
    expect(followed.log).toEqual(["connecting", "open"]);
    const stop = (): void => {
      clearInterval(heartbeat);
      followed.stop();
    };
    return { ...followed, stop, tokens: () => tokens };
  }

  const tailTokens = (): (string | undefined)[] =>
    collector.requests.filter((r) => r.path === TAIL).map((r) => r.headers.authorization);

  it.each(["close", "error"] as const)(
    "reconnects within a second with a fresh token and fills the gap (%s)",
    async (how) => {
      const { batches, log, errors, stop } = await untilExpiry();
      batches.length = 0;
      collector.drop(how);
      await tick();
      expect(log.at(-1)).toBe("reconnecting");
      collector.ingest(range(101, 500));
      await tick(1_000);
      expect(tailTokens()).toEqual(["Bearer s1.2", "Bearer s1.3"]);
      expect(log).toEqual(["connecting", "open", "reconnecting", "open"]);
      expect(batches).toEqual([numbers(1, 500), numbers(301, 500)]);
      expect(errors).toEqual([]);
      stop();
    },
  );

  it("does not take it for the end of a session whose tab is in the background", async () => {
    const { seen, log, errors, stop } = await untilExpiry();
    // No events for a while, so the collector has forgotten the session.
    collector.ring = [];
    collector.live = false;
    collector.drop();
    await tick(15 * MINUTE);
    collector.drop();
    await tick(10 * MINUTE);
    expect(log).not.toContain("ended");
    collector.ingest(range(101, 110)); // The visitor is back.
    await tick();
    expect(seen()).toEqual(numbers(1, 110));
    expect(log.at(-1)).toBe("open");
    expect(errors).toEqual([]);
    stop();
  });

  it("retries while the session has too many streams open", async () => {
    const { log, errors, tokens, stop } = await untilExpiry();
    const full = (): Response => Response.json({ error: "too many streams" }, { status: 503 });
    const answers = [full(), full()];
    collector.answer[TAIL] = () => answers.shift();
    const before = tokens();
    collector.drop();
    await tick(1_000 + 2_000 + 4_000);
    expect(tokens()).toBe(before + 3);
    expect(log).toEqual(["connecting", "open", "reconnecting", "open"]);
    expect(errors).toEqual([]);
    stop();
  });
});

describe("the end of a session", () => {
  it("reports ended shortly after session_end, with the batches that follow it", async () => {
    collector.ingest(range(1, 3));
    const { batches, log } = follow(source());
    await tick();
    collector.ingest([event(10), event(11, "session_end")]);
    await tick(500);
    // A closing page sends its batches in parallel, and this one was overtaken.
    collector.ingest(range(5, 9));
    await tick(1_000);
    expect(log.at(-1)).toBe("open");
    await tick(500);
    expect(batches.slice(-2)).toEqual([
      [10, 11],
      [5, 6, 7, 8, 9],
    ]);
    expect(log).toEqual(["connecting", "open", "ended"]);
    expect(collector.openTails).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports ended without connecting when the backfill has the end", async () => {
    collector.ingest([...range(1, 3), event(4, "session_end")]);
    const from = source();
    await collect(from.backfill());
    const { log } = follow(from);
    await tick(60_000);
    expect(log).toEqual(["ended"]);
    expect(collector.count(TAIL)).toBe(0);
  });

  it.each(["before the first connection", "while disconnected"])(
    "loads a session_end missed %s",
    async (when) => {
      collector.ingest(range(1, 3));
      const from = source();
      await collect(from.backfill());
      const missed = [event(4), event(5, "session_end")];
      if (when === "before the first connection") collector.ingest(missed);
      const { seen, log } = follow(from);
      await tick();
      if (when === "while disconnected") {
        collector.drop();
        collector.ingest(missed);
      }
      await tick(5_000);
      expect(seen()).toEqual([1, 2, 3, 4, 5]);
      expect(log.at(-1)).toBe("ended");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("reports ended after a reconnect to a session that stays gone", async () => {
    collector.ingest(range(1, 3));
    const { log, seen, stop } = follow(source());
    await tick();
    collector.kill();
    collector.down = false;
    const heartbeat = setInterval(() => collector.sendRaw(": ping\n\n"), 15_000);
    await tick(29 * MINUTE);
    collector.drop(); // The silence counts across connections.
    await tick(30_000);
    expect(log).toEqual(["connecting", "open", "reconnecting", "open", "reconnecting", "open"]);
    await tick(MINUTE);
    expect(log.at(-1)).toBe("ended");
    expect(seen()).toEqual([1, 2, 3]);
    expect(collector.openTails).toBe(0);
    clearInterval(heartbeat);
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });

  it("goes on when the session resumes just before it is reported as ended", async () => {
    collector.ingest(range(1, 3));
    const { log, seen, stop } = follow(source());
    await tick();
    collector.kill();
    collector.down = false;
    const heartbeat = setInterval(() => collector.sendRaw(": ping\n\n"), 15_000);
    await tick(29 * MINUTE);
    collector.answer[EVENTS] = () => Response.json({}, { status: 500 });
    await tick(MINUTE + 1_500); // Not live: the last reload fails and waits.
    collector.ingest(range(4, 6));
    collector.answer[EVENTS] = undefined;
    await tick(30_000);
    expect(seen()).toEqual(numbers(1, 6));
    expect(log.at(-1)).toBe("open");
    clearInterval(heartbeat);
    stop();
  });

  it("keeps waiting for a session that has not started, or that presence still lists", async () => {
    const heartbeat = setInterval(() => collector.sendRaw(": ping\n\n"), 15_000);
    const pending = follow(source());
    await tick(70 * MINUTE);
    expect(pending.log).toEqual(["connecting", "open"]);
    collector.ingest(range(1, 3));
    await tick();
    expect(pending.seen()).toEqual([1, 2, 3]);
    pending.stop();

    collector.ring = [];
    const quiet = follow(source());
    await tick(70 * MINUTE);
    expect(quiet.log).toEqual(["connecting", "open"]);
    quiet.stop();
    clearInterval(heartbeat);
  });
});

describe("teardown", () => {
  const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  /** Each case leaves follow() in the middle of one step. */
  const moments: [string, () => Promise<ReturnType<typeof follow>>][] = [
    ["before it starts", async () => follow(source())],
    [
      "while getToken is pending",
      async () => {
        const followed = follow(source({ getToken: () => later(5_000).then(() => "t") }));
        await tick(100);
        return followed;
      },
    ],
    [
      "while getToken is about to fail",
      async () => {
        const getToken = (): Promise<string> =>
          later(5_000).then(() => Promise.reject(new Error("backend down")));
        const followed = follow(source({ getToken }));
        await tick(100);
        return followed;
      },
    ],
    [
      "while the connection is pending",
      async () => {
        collector.answer[TAIL] = () => later(5_000).then(() => undefined);
        const followed = follow(source());
        await tick(100);
        expect(collector.count(TAIL)).toBe(1);
        return followed;
      },
    ],
    [
      "while reading",
      async () => {
        const followed = follow(source());
        await tick(100);
        expect(collector.openTails).toBe(1);
        return followed;
      },
    ],
    [
      "during a reload",
      async () => {
        collector.answer[EVENTS] = () => later(5_000).then(() => undefined);
        const followed = follow(source());
        await tick(100);
        expect(collector.count(EVENTS)).toBe(1);
        return followed;
      },
    ],
    [
      "during a reload that is about to fail",
      async () => {
        collector.answer[EVENTS] = () => later(5_000).then(() => refuse(403, "retention_off"));
        const followed = follow(source());
        await tick(100);
        return followed;
      },
    ],
    [
      "while backing off",
      async () => {
        const followed = follow(source());
        await tick();
        collector.kill();
        await tick(4_000);
        expect(followed.log.at(-1)).toBe("reconnecting");
        return followed;
      },
    ],
    [
      "while a failed reload backs off",
      async () => {
        collector.answer[EVENTS] = () => Response.json({}, { status: 500 });
        const followed = follow(source());
        await tick(100);
        expect(collector.count(EVENTS)).toBe(1);
        return followed;
      },
    ],
    [
      "while asking whether a silent session is live",
      async () => {
        collector.ring = [];
        collector.live = false;
        collector.answer[PRESENCE] = () => later(5_000).then(() => undefined);
        const heartbeat = setInterval(() => collector.sendRaw(": ping\n\n"), 15_000);
        const followed = follow(source());
        await tick(30 * MINUTE + 1_000);
        clearInterval(heartbeat);
        expect(collector.count(PRESENCE)).toBe(1);
        return followed;
      },
    ],
    [
      "while the end settles",
      async () => {
        const followed = follow(source());
        await tick();
        collector.ingest([event(4, "session_end")]);
        await tick(100);
        expect(followed.batches.at(-1)).toEqual([4]);
        return followed;
      },
    ],
  ];

  it.each(moments)("%s stops everything", async (_name, reach) => {
    collector.ingest(range(1, 3));
    const { stop, batches, log } = await reach();
    const before = [collector.requests.length, batches.length, log.length];
    stop();
    stop();
    collector.down = false;
    await tick(10_000); // Anything that was pending settles.
    collector.ingest([event(50)]);
    await tick(40 * MINUTE);
    expect([collector.requests.length, batches.length, log.length]).toEqual(before);
    expect(collector.openTails).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("from inside a callback stops right there", async () => {
    collector.ingest(range(1, 300));
    const followed = follow(source(), () => followed.stop());
    await tick(5_000);
    expect(followed.batches).toEqual([numbers(1, 300)]);

    const calls: string[] = [];
    const stop = source().follow(() => calls.push("events"), {
      onStatus: (status) => {
        calls.push(status);
        stop();
      },
    });
    await tick(5_000);
    expect(calls).toEqual(["connecting"]);
    expect(collector.openTails).toBe(0);
  });
});

describe("a custom transport", () => {
  function fakeTransport() {
    const close = vi.fn();
    const calls: { sessionId: string; onEvent: (e: AnyEvent) => void; hooks: LiveHooks }[] = [];
    const transport: LiveTransport = {
      subscribe(sessionId, onEvent, hooks = {}) {
        calls.push({ sessionId, onEvent, hooks });
        return close;
      },
    };
    return { transport, close, call: () => calls[0]! };
  }

  it("replaces the tail, with the same validation, batching and gap handling", async () => {
    collector.ingest(range(1, 3));
    const { transport, close, call } = fakeTransport();
    const from = source(undefined, { transport });
    await collect(from.backfill());
    const { batches, log, stop } = follow(from);
    await tick();
    expect(call().sessionId).toBe(SESSION);
    call().hooks.onStatus?.("open");
    for (const e of [...range(2, 5), { nope: true } as unknown as AnyEvent]) call().onEvent(e);
    await tick();
    expect(batches).toEqual([[2, 3, 4, 5]]);

    call().hooks.onStatus?.("reconnecting");
    call().hooks.onStatus?.("open");
    collector.stored = range(1, 9);
    batches.length = 0;
    call().onEvent(event(9));
    await tick();
    expect(batches).toEqual([numbers(1, 9), [9]]);
    expect(log).toEqual(["open", "reconnecting", "open"]);
    expect(collector.count(TAIL)).toBe(0);

    stop();
    call().onEvent(event(10));
    call().hooks.onStatus?.("ended");
    await tick(5_000);
    expect(batches).toHaveLength(2);
    expect(close).toHaveBeenCalledOnce();
  });

  it("loads the session once more when the transport says it ended", async () => {
    collector.ingest(range(1, 3));
    const { transport, close, call } = fakeTransport();
    const from = source(undefined, { transport });
    await collect(from.backfill());
    const { seen, log } = follow(from);
    await tick();
    collector.stored.push(event(4));
    call().hooks.onStatus?.("ended");
    await tick();
    expect(seen()).toEqual([1, 2, 3, 4]);
    expect(log).toEqual(["ended"]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("passes its final error on, and reports a subscribe() that throws", async () => {
    const { transport, close, call } = fakeTransport();
    const first = follow(source(undefined, { transport }));
    await tick();
    const error = new ReplayAccessError("unauthorized");
    call().hooks.onStatus?.("connecting");
    call().hooks.onError?.(error);
    expect(first.log).toEqual(["connecting", "idle", "error"]);
    expect(first.errors).toEqual([error]);
    expect(close).toHaveBeenCalledOnce();

    const cause = new Error("no socket");
    const broken: LiveTransport = {
      subscribe() {
        throw cause;
      },
    };
    const second = follow(source(undefined, { transport: broken }));
    await tick();
    expect(second.errors[0]).toMatchObject({ reason: "network", cause });
  });
});
