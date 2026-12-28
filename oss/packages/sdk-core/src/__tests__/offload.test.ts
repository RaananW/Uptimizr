import { describe, it, expect, vi, afterEach } from "vitest";
import {
  anyEventSchema,
  LIMITS,
  SCHEMA_VERSION,
  type AnyEvent,
  type CollectRequest,
} from "@uptimizr/schema";
import { UptimizrClient } from "../client.js";
import type { WorkerLike } from "../processor.js";
import type { CollectorContext, UptimizrConfig } from "../types.js";

/**
 * In-memory stand-in for a dedicated `Worker`, auto-replying success to each
 * batch so the client's worker path can be exercised without a runtime worker.
 */
function makeFakeWorker() {
  const messageListeners: Array<(event: { data: unknown }) => void> = [];
  const errorListeners: Array<(event: unknown) => void> = [];
  const posted: Array<{ message: unknown; transfer?: Transferable[] }> = [];

  const worker: WorkerLike = {
    postMessage(message, transfer) {
      posted.push({ message, transfer });
      const m = message as { type?: string; id?: number };
      if (m?.type === "batch") {
        queueMicrotask(() => {
          for (const l of messageListeners) {
            l({ data: { type: "result", id: m.id, ok: true } });
          }
        });
      }
    },
    addEventListener(type: "message" | "error", listener: (event: never) => void) {
      if (type === "message") {
        messageListeners.push(listener as (event: { data: unknown }) => void);
      } else {
        errorListeners.push(listener as (event: unknown) => void);
      }
    },
    terminate: vi.fn(),
  };

  return {
    worker,
    batchMessages: () => posted.filter((p) => (p.message as { type?: string }).type === "batch"),
  };
}

/** A worker that accepts messages, never answers, and fails when told to. */
function makeDeadWorker() {
  const errorListeners: Array<(event: unknown) => void> = [];
  const worker: WorkerLike = {
    postMessage: vi.fn(),
    addEventListener(type: "message" | "error", listener: (event: never) => void) {
      if (type === "error") errorListeners.push(listener as (event: unknown) => void);
    },
    terminate: vi.fn(),
  };
  return { worker, fail: () => errorListeners.forEach((l) => l({})) };
}

/**
 * Boot the **real** `offloadWorker.ts` module behind a {@link WorkerLike}: the
 * module's `self` is a stub whose `postMessage` feeds the page-side listeners
 * and whose `fetch` answers each POST with the next scripted status (or throws
 * for a network error), so the worker's own response handling is under test.
 */
async function bootRealWorker(responses: Array<number | Error>) {
  const pageListeners: Array<(event: { data: unknown }) => void> = [];
  const workerListeners: Array<(event: { data: unknown }) => void> = [];
  const errorListeners: Array<(event: unknown) => void> = [];
  const posted: Array<{ events: Array<{ type: string; name?: string }> }> = [];
  const sizes: number[] = []; // UTF-8 bytes of each posted body
  let call = 0;

  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    posted.push(JSON.parse(String(init.body)) as (typeof posted)[number]);
    sizes.push(new TextEncoder().encode(String(init.body)).length);
    const next = responses[Math.min(call++, responses.length - 1)]!;
    if (next instanceof Error) throw next;
    return { ok: next >= 200 && next < 300, status: next } as Response;
  });

  vi.stubGlobal("self", {
    postMessage(message: unknown) {
      queueMicrotask(() => {
        for (const l of pageListeners) l({ data: message });
      });
    },
    addEventListener(_type: "message", listener: (event: { data: unknown }) => void) {
      workerListeners.push(listener);
    },
    fetch,
  });
  vi.resetModules(); // a fresh module scope (and listener) per worker
  await import("../offloadWorker.js");

  const worker: WorkerLike = {
    postMessage(message) {
      for (const l of workerListeners) l({ data: message });
    },
    addEventListener(type: "message" | "error", listener: (event: never) => void) {
      if (type === "message") pageListeners.push(listener as (event: { data: unknown }) => void);
      else errorListeners.push(listener as (event: unknown) => void);
    },
    terminate: vi.fn(),
  };
  const fail = () => errorListeners.forEach((l) => l({}));
  return { worker, fetch, posted, sizes, fail };
}

const baseConfig = {
  projectId: "proj_demo",
  endpoint: "https://collect.test",
  flushIntervalMs: 0, // no timer; flush manually
  batchSize: 1000, // no size-based auto-flush
} as const;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("offload: worker (ADR 0031)", () => {
  it("routes steady-state flushes to the worker and the unload flush to the main thread", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);
    const fake = makeFakeWorker();

    const client = new UptimizrClient({
      ...baseConfig,
      offload: "worker",
      createWorker: () => fake.worker as unknown as Worker,
    });

    client.start(); // queues session_start
    await client.flush(); // steady-state -> worker

    expect(fake.batchMessages()).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled(); // nothing on the main thread yet

    await client.stop("manual"); // session_end -> unload flush on main thread

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toBe("https://collect.test/api/v1/collect");
    // The terminal batch did NOT go through the worker.
    expect(fake.batchMessages()).toHaveLength(1);
  });

  it("hands the worker a schema-valid CollectRequest (output parity with the wire)", async () => {
    const fake = makeFakeWorker();
    const client = new UptimizrClient({
      ...baseConfig,
      offload: "worker",
      createWorker: () => fake.worker as unknown as Worker,
    });

    client.start();
    client.track("hello");
    await client.flush();

    const [batchMsg] = fake.batchMessages();
    const batch = (batchMsg!.message as { batch: { schemaVersion: unknown; events: unknown[] } })
      .batch;
    expect(batch.schemaVersion).toBe(SCHEMA_VERSION);
    expect(batch.events.length).toBeGreaterThanOrEqual(2); // session_start + custom
    for (const event of batch.events) {
      expect(anyEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it("never hands the worker a batch above LIMITS.maxBatchEvents (#402)", async () => {
    const fake = makeFakeWorker();
    const client = new UptimizrClient({
      ...baseConfig,
      maxQueueSize: 2500,
      batchSize: 5000, // no size-based auto-flush: one explicit drain of the backlog
      offload: "worker",
      createWorker: () => fake.worker as unknown as Worker,
    });

    client.start();
    for (let i = 0; i < 2400; i++) client.track(`e${i}`);
    await client.flush();

    const batches = fake.batchMessages().map((p) => (p.message as { batch: CollectRequest }).batch);
    // Count-bounded only: the worker posts with `fetch` (no beacon quota), so the
    // steady-state path is not split by bytes and stays off the main thread.
    expect(batches.map((b) => b.events.length)).toEqual([
      LIMITS.maxBatchEvents,
      LIMITS.maxBatchEvents,
      401,
    ]);
    const names = batches
      .flatMap((b) => b.events)
      .map((e) => (e.type === "custom" ? e.name : e.type));
    expect(names).toEqual(["session_start", ...Array.from({ length: 2400 }, (_, i) => `e${i}`)]);
  });

  it("falls back to the main-thread processor when the worker cannot be constructed", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response);

    const client = new UptimizrClient({
      ...baseConfig,
      offload: "worker",
      createWorker: () => {
        throw new Error("bundler did not emit the worker asset");
      },
    });

    client.start();
    await client.flush(); // must reach the main-thread transport

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]![0])).toBe("https://collect.test/api/v1/collect");
  });

  it("disables worker offload when a custom transport is supplied", async () => {
    const fake = makeFakeWorker();
    const sent: unknown[] = [];

    const client = new UptimizrClient({
      ...baseConfig,
      offload: "worker",
      createWorker: () => fake.worker as unknown as Worker,
      transport: {
        send: async (batch) => {
          sent.push(batch);
          return true;
        },
      },
    });

    client.start();
    await client.flush();

    // The custom transport (main thread) handled it; the worker was bypassed.
    expect(sent).toHaveLength(1);
    expect(fake.batchMessages()).toHaveLength(0);
  });
});

// The worker must classify a collector response exactly like the main-thread
// transport (#274, #403): a definitive 4xx is handled and dropped, while network
// errors, 5xx, 408 and 429 re-queue. Otherwise a rejected batch sits at the head
// of every later batch and blocks delivery until the queue evicts it.
describe("offload: worker response handling", () => {
  async function flushTwice(first: number | Error) {
    const real = await bootRealWorker([first, 202]);
    const client = new UptimizrClient({
      ...baseConfig,
      offload: "worker",
      createWorker: () => real.worker as unknown as Worker,
    });
    client.start();
    client.track("first");
    await client.flush(); // answered with `first`
    client.track("second");
    await client.flush(); // answered 202
    const names = (i: number) =>
      real.posted[i]!.events.filter((e) => e.type === "custom").map((e) => e.name);
    return { real, names };
  }

  it("treats a definitive 4xx as handled (not re-queued)", async () => {
    for (const status of [400, 401, 403, 413]) {
      const { real, names } = await flushTwice(status);
      expect(real.fetch).toHaveBeenCalledTimes(2);
      expect(names(0)).toEqual(["first"]);
      expect(names(1)).toEqual(["second"]); // the rejected batch was dropped
    }
  });

  it("keeps transient failures retryable", async () => {
    for (const failure of [408, 429, 500, 503, new Error("network down")]) {
      const { real, names } = await flushTwice(failure);
      expect(names(0)).toEqual(["first"]);
      expect(names(1)).toEqual(["first"]); // sent again, ahead of what came later
      expect(names(2)).toEqual(["second"]);
      expect(real.fetch).toHaveBeenCalledTimes(3);
    }
  });
});

// The page bounds a worker batch by event count only, so the worker bounds it by
// bytes: over the collector's body limit the whole batch would be answered 413,
// a definitive rejection, and dropped (#417).
describe("offload: worker body size bound (#417)", () => {
  const COLLECTOR_BODY_LIMIT = 1_048_576; // the collector's default

  async function boot(responses: Array<number | Error>) {
    const real = await bootRealWorker(responses);
    const client = new UptimizrClient({
      ...baseConfig,
      batchSize: 5000, // no size-based auto-flush
      offload: "worker",
      createWorker: () => real.worker as unknown as Worker,
    });
    client.start();
    const names = (i: number) =>
      real.posted[i]!.events.filter((e) => e.type === "custom").map((e) => e.name!);
    return { real, client, names };
  }

  /** Queue `count` custom events that serialize to a little over `chars` characters each. */
  function trackLarge(client: UptimizrClient, count: number, chars: number, fill = "x") {
    const expected = Array.from({ length: count }, (_, i) => `e${i}`);
    for (const name of expected) client.track(name, { pad: fill.repeat(chars) });
    return expected;
  }

  it("splits an oversized batch into bodies under the collector's limit, in order", async () => {
    const { real, client, names } = await boot([202]);
    const expected = trackLarge(client, 900, 4000); // ~3.8 MB in one batch
    await client.flush();

    expect(real.posted.length).toBeGreaterThan(1);
    expect(Math.max(...real.sizes)).toBeLessThan(COLLECTOR_BODY_LIMIT);
    expect(real.posted.flatMap((_, i) => names(i))).toEqual(expected);
    for (const body of real.posted) {
      expect(body).toMatchObject({ schemaVersion: SCHEMA_VERSION });
    }

    await client.flush(); // everything was delivered: nothing left to send
    expect(real.posted.flatMap((_, i) => names(i))).toEqual(expected);
  });

  it("measures bytes, not characters", async () => {
    const { real, client } = await boot([202]);
    trackLarge(client, 200, 2000, "\u4e16"); // 0.4 M characters, 1.2 MB of UTF-8
    await client.flush();
    expect(real.posted.length).toBeGreaterThan(1);
    expect(Math.max(...real.sizes)).toBeLessThan(COLLECTOR_BODY_LIMIT);
  });

  it("sends a batch under the bound as one request", async () => {
    const { real, client } = await boot([202]);
    trackLarge(client, 100, 4000);
    await client.flush();
    expect(real.fetch).toHaveBeenCalledTimes(1);
  });

  it("re-queues only what follows the accepted parts when a later part fails", async () => {
    for (const failure of [503, 429, new Error("network down")]) {
      const { real, client, names } = await boot([202, 202, failure, 202]);
      const expected = trackLarge(client, 900, 4000);
      await client.flush(); // two parts accepted, the third fails, the rest is not tried
      expect(real.fetch).toHaveBeenCalledTimes(3);

      await client.flush();
      const accepted = real.posted.flatMap((_, i) => (i === 2 ? [] : names(i)));
      expect(accepted).toEqual(expected); // in order, nothing lost, nothing sent twice
      expect(names(3)[0]).toBe(names(2)[0]); // the retry starts at the failed part
    }
  });

  it("drops only the part the collector definitively rejects", async () => {
    const { real, client, names } = await boot([202, 400, 202]);
    const expected = trackLarge(client, 900, 4000);
    await client.flush();
    const accepted = real.posted.flatMap((_, i) => (i === 1 ? [] : names(i)));
    expect(accepted).toEqual(expected.filter((name) => !names(1).includes(name)));

    const calls = real.fetch.mock.calls.length;
    await client.flush();
    expect(real.fetch).toHaveBeenCalledTimes(calls); // the rejected part is not retried
  });

  it("posts an event over the bound by itself", async () => {
    const { real, client, names } = await boot([202]);
    client.track("before");
    client.track("huge", { pad: "x".repeat(1_000_000) });
    client.track("after");
    await client.flush();
    expect(real.posted.map((_, i) => names(i))).toEqual([["before"], ["huge"], ["after"]]);
  });

  it("restarts the backoff after a partial success", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1); // no jitter
    // Three failures raise the delay to 4 s; then one part is accepted before the next failure.
    const { real, client } = await boot([503, 503, 503, 202, 503, 202]);
    trackLarge(client, 300, 4000); // two parts
    await client.flush();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(real.fetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(4000); // part one accepted, part two fails
    expect(real.fetch).toHaveBeenCalledTimes(5);

    await vi.advanceTimersByTimeAsync(999);
    expect(real.fetch).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1); // back to the first delay, not the next one up
    expect(real.fetch).toHaveBeenCalledTimes(6);
  });

  it("asks for keepalive only when the body fits its 64 KiB quota in bytes", async () => {
    const { real, client } = await boot([202]);
    const keepalive = (i: number) => real.fetch.mock.calls[i]![1].keepalive;
    client.track("small");
    await client.flush();
    expect(keepalive(0)).toBe(true);

    trackLarge(client, 15, 2000, "\u4e16");
    await client.flush();
    expect(JSON.stringify(real.posted[1]).length).toBeLessThan(64_000);
    expect(real.sizes[1]).toBeGreaterThan(65_536);
    expect(keepalive(1)).toBe(false);
  });

  it("does not send accepted parts again when the worker dies part-way", async () => {
    const onMain: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init!.body)) as { events: Array<{ name?: string }> };
      onMain.push(...body.events.flatMap((e) => e.name ?? []));
      return { ok: true, status: 202 } as Response;
    });
    const { real, client, names } = await boot([202]);
    const expected = trackLarge(client, 900, 4000);
    // The third part never gets an answer: the worker fails instead.
    const answer = real.fetch.getMockImplementation()!;
    let third!: () => void;
    const reached = new Promise<void>((resolve) => (third = resolve));
    real.fetch.mockImplementation((url, init) => {
      if (real.fetch.mock.calls.length < 3) return answer(url, init);
      third();
      return new Promise(() => {});
    });
    const flushed = client.flush();
    await reached;
    await Promise.resolve(); // let the last progress message through
    real.fail();
    await flushed;
    await client.stop();

    const accepted = [...names(0), ...names(1)];
    expect(accepted.length).toBeGreaterThan(0);
    expect([...accepted, ...onMain]).toEqual(expected);
  });
});

// An uncaught error in the worker reaches the page as an `error` event, which means "this
// worker is gone". One bad snapshot must not do that, nor cost the open window.
// The worker sends by the same rules as the main thread (ADR 0064).
describe("offload: worker delivery attempts (#531)", () => {
  async function boot(responses: Array<number | Error>, debug = false) {
    const real = await bootRealWorker(responses);
    const client = new UptimizrClient({
      ...baseConfig,
      debug,
      batchSize: 5000,
      offload: "worker",
      createWorker: () => real.worker as unknown as Worker,
    });
    client.start();
    const ids = () => real.posted.map((b) => (b as CollectRequest).meta?.batchId as string);
    return { real, client, ids };
  }

  it("sends every attempt of a batch with the same ID, and the next batch with another", async () => {
    const { real, client, ids } = await boot([503, 429, 200]);
    client.track("first");
    await client.flush();
    client.track("second");
    await client.flush();
    await client.flush();
    expect(real.posted.map((b) => b.events.length)).toEqual([2, 2, 2, 1]);
    const [first, again, arrived, next] = ids();
    expect(first).toEqual(expect.any(String));
    expect([again, arrived]).toEqual([first, first]);
    expect(next).not.toBe(first);
  });

  it("gives each part of an oversized batch an ID, and keeps it when the part is retried", async () => {
    const { real, client, ids } = await boot([200, 503, 200]);
    for (let i = 0; i < 600; i++) client.track(`e${i}`, { pad: "x".repeat(4000) }); // 3 parts
    await client.flush();
    await client.flush();
    const [one, two, twoAgain, three] = ids();
    expect(real.posted).toHaveLength(4);
    expect(real.posted[2]).toEqual(real.posted[1]);
    expect(twoAgain).toBe(two);
    expect(new Set([one, two, three]).size).toBe(3);
  });

  it("tries again at once without keepalive when that is refused (#418)", async () => {
    vi.useFakeTimers();
    const { real, client, ids } = await boot([new TypeError("Failed to fetch"), 200]);
    const flushed = client.flush();
    await vi.advanceTimersByTimeAsync(1);
    await flushed;
    expect(real.fetch.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, false]);
    expect(ids()[1]).toBe(ids()[0]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(real.fetch).toHaveBeenCalledTimes(2);
  });

  it("gives up on a request that never settles, aborts it, and delivers the batch", async () => {
    vi.useFakeTimers();
    const { real, client, ids } = await boot([200]);
    const answer = real.fetch.getMockImplementation()!;
    real.fetch.mockImplementationOnce((url, init) => {
      void answer(url, init); // recorded, and never answered
      return new Promise((_resolve, reject) =>
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason as Error)),
      );
    });
    void client.flush();
    client.track("behind it");
    await vi.advanceTimersByTimeAsync(44_999);
    expect(real.fetch).toHaveBeenCalledTimes(1);
    expect(real.fetch.mock.calls[0]![1].signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(real.fetch.mock.calls[0]![1].signal!.aborted).toBe(true);
    expect(real.posted.map((b) => b.events.length)).toEqual([1, 1, 1]);
    expect(ids()[1]).toBe(ids()[0]);
    // Without `keepalive` until something is answered: see `createCollectPost`.
    expect(real.fetch.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, false, true]);
  });

  it("names CORS in the debug log, if the client has `debug` on", async () => {
    for (const debug of [false, true]) {
      const log = vi.spyOn(console, "debug").mockImplementation(() => {});
      const { client } = await boot([new TypeError("Failed to fetch")], debug);
      for (let i = 0; i < 3; i++) await client.flush();
      const hints = log.mock.calls.filter((args) => args.join(" ").includes("CORS"));
      expect(hints).toHaveLength(debug ? 1 : 0);
      log.mockRestore();
    }
  });
});

describe("offload: a snapshot the worker cannot aggregate", () => {
  it("is dropped, and the window it fell into goes on", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { worker } = await bootRealWorker([202]);
    const events: Array<Record<string, unknown>> = [];
    worker.addEventListener("message", (event) => {
      const data = event.data as { type: string; events?: Array<Record<string, unknown>> };
      if (data.type === "events") events.push(...data.events!);
    });
    const send = (snapshot: unknown) =>
      worker.postMessage({ type: "snapshot", capturedAt: 1, snapshot });
    const tick = {
      channel: "visibilityTick",
      stepMs: 1000,
      camPos: [0, 0, 0],
      forward: [0, 0, 1],
      fov: 0.8,
      meshes: [{ mesh: "Cube", center: [0, 0, 5], radius: 1 }],
    };
    worker.postMessage({ type: "aggInit", config: {} });
    for (let i = 0; i < 5; i++) send(tick);
    expect(() => send({ channel: "visibilityTick", stepMs: 1000 })).not.toThrow();
    send(tick);
    send({ channel: "visibilityFlush" });
    await Promise.resolve();
    expect(events).toMatchObject([{ type: "mesh_visibility", visibleMs: 6000 }]);
    expect(error).toHaveBeenCalledTimes(1); // dropped, but not silently
  });
});

// A worker file that is missing, or blocked by a `worker-src` policy, does not make
// `new Worker()` throw: the browser reports it later, with an `error` event.
describe("offload: a worker that fails to load", () => {
  function boot() {
    const bodies: Array<{ events: Array<{ type: string; name?: string }> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(String(init!.body)) as (typeof bodies)[number]);
      return { ok: true, status: 202 } as Response;
    });
    const workers: Array<ReturnType<typeof makeDeadWorker>> = [];
    const createWorker = vi.fn(() => {
      const dead = makeDeadWorker();
      workers.push(dead);
      return dead.worker as unknown as Worker;
    });
    const client = new UptimizrClient({ ...baseConfig, offload: "worker", createWorker });
    const names = () => bodies.flatMap((b) => b.events.flatMap((e) => e.name ?? []));
    const failAll = () => workers.forEach((w) => w.fail());
    return { client, bodies, names, createWorker, failAll };
  }

  it("keeps the batch in flight and delivers on the main thread", async () => {
    const { client, names, failAll } = boot();
    client.start();
    client.track("before");
    const flushed = client.flush();
    failAll();
    await flushed; // used to hang for good
    client.track("after");
    await client.flush();
    expect(names()).toEqual(["before", "after"]);
  });

  it("goes back to the main thread's byte bound", async () => {
    const { client, bodies, names, failAll } = boot();
    client.start();
    failAll();
    const expected = Array.from({ length: 30 }, (_, i) => `e${i}`);
    for (const name of expected) client.track(name, { pad: "x".repeat(4000) });
    await client.flush();
    expect(bodies.length).toBeGreaterThan(1);
    for (const body of bodies) expect(JSON.stringify(body).length).toBeLessThan(65_536);
    expect(names()).toEqual(expected);
  });

  it("aggregates on the main thread, and does not try a worker again on resume", async () => {
    const { client, bodies, createWorker, failAll } = boot();
    let snapshot!: ReturnType<CollectorContext["createAggregation"]>;
    client.use({
      name: "test",
      start(ctx) {
        snapshot = ctx.createAggregation({});
        return { stop() {} };
      },
    });
    client.start();
    const pose = (x: number) =>
      snapshot({ channel: "camera", position: [x, 0, 0], direction: [0, 0, 1] });
    pose(1);
    expect(createWorker).toHaveBeenCalledTimes(2); // transport and aggregation
    failAll();
    pose(2);
    client.pause();
    client.resume();
    pose(3);
    expect(createWorker).toHaveBeenCalledTimes(2);
    await client.stop(); // used to hang on the drain
    const poses = bodies.flatMap((b) => b.events).filter((e) => e.type === "camera_sample");
    expect(poses).toHaveLength(3);
  });
});

describe("offload: stop() and a later start()", () => {
  /** Workers that answer a batch only when told to; the main thread's requests are recorded. */
  function boot(config: Partial<UptimizrConfig> = {}) {
    const names = (batch: { events: Array<{ type: string; name?: string }> }) =>
      batch.events.map((e) => e.name ?? e.type);
    const onMain: string[][] = [];
    const eventsOnMain: AnyEvent[] = [];
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const batch = JSON.parse(String(init!.body)) as CollectRequest;
      eventsOnMain.push(...batch.events);
      onMain.push(names(batch as never));
      return { ok: true, status: 202 } as Response;
    });
    const workers: Array<{
      batches: Array<{ names: string[]; announce(sent: number): void; answer(ok: boolean): void }>;
      /** Set for an aggregation worker: answers `drain()`, with a last event first. */
      drained?: (event?: string) => void;
      /** Snapshots an aggregation worker was given. */
      snapshots: number;
      fail(): void;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];
    const createWorker = () => {
      const onMessage: Array<(event: { data: unknown }) => void> = [];
      const onError: Array<(event: unknown) => void> = [];
      const batches: (typeof workers)[number]["batches"] = [];
      const terminate = vi.fn();
      const own: (typeof workers)[number] = {
        batches,
        snapshots: 0,
        fail: () => onError.forEach((l) => l({})),
        terminate,
      };
      const answerWith = (data: unknown) => onMessage.forEach((l) => l({ data }));
      workers.push(own);
      return {
        postMessage(message: { type: string; id: number; batch: CollectRequest }) {
          if (message.type === "snapshot") own.snapshots++;
          if (message.type === "flushUnload") {
            own.drained = (name) => {
              const events = name ? [{ type: "custom", name }] : [];
              answerWith({ type: "events", capturedAt: Date.now(), events });
              answerWith({ type: "unloadDone", id: message.id });
            };
          }
          if (message.type !== "batch") return;
          const { id, batch } = message;
          batches.push({
            names: names(batch as never),
            announce: (sent) => answerWith({ type: "progress", id, handled: 0, sent }),
            answer: (ok) => answerWith({ type: "result", id, ok }),
          });
        },
        addEventListener(type: string, listener: (event: never) => void) {
          (type === "message" ? onMessage : onError).push(listener as never);
        },
        terminate,
      } as unknown as Worker;
    };
    const client = new UptimizrClient({
      ...baseConfig,
      captureLifecycle: false,
      offload: "worker",
      createWorker,
      ...config,
    });
    /** Attach a connector that aggregates, as every real one does. Its worker is the last. */
    const aggregate = () => {
      const record: { snapshot?: (at: number) => void } = {};
      client.use({
        name: "aggregating",
        start(ctx: CollectorContext) {
          const send = ctx.createAggregation({ projectId: "p", sessionId: "s" } as never);
          record.snapshot = (deltaMs) => send({ channel: "perfFrame", deltaMs } as never);
          return { stop() {} };
        },
      });
      return record;
    };
    return { client, workers, onMain, eventsOnMain, fetch, aggregate };
  }

  it("keeps the scene, url and page data of the run that late worker events belong to", async () => {
    for (const change of ["start()", "setScene() while stopped"] as const) {
      const { client, workers, eventsOnMain, aggregate } = boot();
      aggregate();
      const one = { url: "https://site.test/one", pageMeta: { title: "One" } };
      const two = { url: "https://site.test/two", pageMeta: { title: "Two" } };
      client.start({ sceneId: "one", ...one });
      const old = workers.at(-1)!;
      const stopped = client.stop();
      if (change === "start()") {
        client.start({ sceneId: "two", ...two });
      } else {
        client.setScene("two");
        client.start(two);
      }
      old.drained!("old window");
      await stopped;
      const again = client.stop();
      workers.at(-1)!.drained!("new window");
      await again;

      const named = (name: string) =>
        eventsOnMain.find((e) => (e as { name?: string }).name === name);
      expect(named("old window")).toMatchObject({ sceneId: "one", ...one });
      expect(named("new window")).toMatchObject({ sceneId: "two", ...two });
      vi.restoreAllMocks();
    }
  });

  it("does not wait for a main-thread request made while the client was stopped", async () => {
    vi.useFakeTimers();
    const { client, workers, fetch } = boot();
    fetch.mockResolvedValue({ ok: false, status: 503 } as Response);
    client.start();
    await client.stop(); // refused: the events stay queued
    fetch.mockReturnValue(new Promise(() => {}));
    void client.flush(); // hangs, on the main thread
    client.start();
    fetch.mockResolvedValue({ ok: true, status: 202 } as Response);
    let done = false;
    void client.stop().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(3010);
    expect(done).toBe(true);
    expect(workers[1]!.terminate).toHaveBeenCalledTimes(1);
  });

  it("does not send a small batch again either, with the real worker", async () => {
    const real = await bootRealWorker([202]);
    real.fetch.mockImplementation(() => new Promise(() => {}));
    const { client, onMain } = boot({ createWorker: () => real.worker as unknown as Worker });
    vi.useFakeTimers();
    client.start();
    void client.flush();
    await vi.advanceTimersByTimeAsync(10);
    expect(real.fetch).toHaveBeenCalledTimes(1);
    const stopped = client.stop();
    await vi.advanceTimersByTimeAsync(3010);
    await stopped;
    expect(onMain).toEqual([["session_end"]]); // session_start may have arrived
  });

  it("gives a custom transport the last batch once", async () => {
    for (const offload of ["main", "worker"] as const) {
      const send = vi.fn(async () => false);
      const { client, workers, aggregate } = boot({ offload, transport: { send } });
      aggregate();
      client.start();
      await client.stop();
      expect(workers).toEqual([]); // a custom transport runs on the main thread
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("does not send a batch again that may have arrived when the wait ends", async () => {
    for (const restart of ["never", "during the wait", "after it"] as const) {
      vi.useFakeTimers();
      const { client, workers, onMain } = boot();
      client.start();
      client.track("first");
      void client.flush();
      workers[0]!.batches[0]!.announce(2); // on the network; the answer is slow
      const stopped = client.stop();
      if (restart === "during the wait") client.start();
      await vi.advanceTimersByTimeAsync(3010);
      await stopped;
      if (restart === "after it") client.start();
      await client.stop();
      const sent = onMain.flat();
      expect(sent).not.toContain("first");
      expect(sent.filter((n) => n === "session_start")).toHaveLength(restart === "never" ? 0 : 1);
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("does the same with the real worker, for a batch it posts in parts", async () => {
    const real = await bootRealWorker([202]);
    let posts = 0;
    const answerFirst = real.fetch.getMockImplementation()!;
    real.fetch.mockImplementation((url, init) => {
      const answer = answerFirst(url, init);
      return ++posts === 1 ? answer : new Promise(() => {}); // the second part gets no answer
    });
    const { client, onMain } = boot({ createWorker: () => real.worker as unknown as Worker });
    vi.useFakeTimers();
    client.start();
    for (const name of ["a", "b", "c"]) client.track(name, { pad: "x".repeat(600_000) });
    void client.flush();
    await vi.advanceTimersByTimeAsync(10);
    const stopped = client.stop();
    await vi.advanceTimersByTimeAsync(3010);
    await stopped;

    const posted = real.posted.map((b) => b.events.map((e) => e.name ?? e.type));
    expect(posted).toEqual([["session_start", "a"], ["b"]]);
    expect(onMain).toEqual([["session_end"], ["c"]]); // "b" may have arrived
  });

  it("sends the part of a batch the worker never got to", async () => {
    vi.useFakeTimers();
    const { client, workers, onMain } = boot();
    client.start();
    client.track("second part");
    void client.flush();
    workers[0]!.batches[0]!.announce(1); // session_start is out, the rest is not
    const stopped = client.stop();
    await vi.advanceTimersByTimeAsync(3010);
    await stopped;
    expect(onMain).toEqual([["session_end"], ["second part"]]);
  });

  it("starts again right after stop() with a connector attached", async () => {
    for (const offload of ["main", "worker"] as const) {
      const { client, workers, onMain, aggregate } = boot({ offload });
      aggregate();
      client.start();
      const stopped = client.stop();
      client.start(); // not awaited, as in a component that remounts
      client.track("again");
      for (const w of workers) w.drained?.();
      await stopped;
      const flushed = client.stop();
      for (const w of workers) w.drained?.();
      await flushed;
      const sent = onMain.flat();
      expect(sent.filter((n) => n === "session_start")).toHaveLength(2);
      expect(sent.filter((n) => n === "session_end")).toHaveLength(2);
      expect(sent).toContain("again");
      vi.restoreAllMocks();
    }
  });

  it("ends the session once, and waits as long, when stop() is called twice", async () => {
    const { client, workers, onMain, aggregate } = boot();
    aggregate();
    client.start();
    void client.flush();
    const done: string[] = [];
    const first = client.stop().then(() => done.push("first"));
    const second = client.stop("hidden").then(() => done.push("second"));
    workers.at(-1)!.drained!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toEqual([]); // the batch is still being sent
    workers[0]!.batches[0]!.answer(true);
    await Promise.all([first, second]);
    expect(onMain).toEqual([["session_end"]]);
    await client.stop(); // stopped for good: nothing to wait for
  });

  it("gives an aggregation worker that never answers the same 3 seconds", async () => {
    vi.useFakeTimers();
    const { client, workers, onMain, aggregate } = boot();
    aggregate();
    client.start();
    void client.flush();
    let done = false;
    const stopped = client.stop().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(onMain).toEqual([["session_end"]]); // did not wait for either worker
    await vi.advanceTimersByTimeAsync(2990);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(20); // one deadline for both workers
    expect(done).toBe(true);
    await stopped;
    expect(workers).toHaveLength(2);
    for (const w of workers) expect(w.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends what an aggregation worker returns during stop(), and leaves no timer", async () => {
    vi.useFakeTimers();
    const { client, workers, onMain, aggregate } = boot({ batchSize: 1 });
    aggregate();
    client.start();
    for (const b of workers[0]!.batches) b.answer(true);
    const stopped = client.stop();
    for (const b of workers[0]!.batches) b.answer(true);
    workers.at(-1)!.drained!("last window");
    await stopped;
    expect(onMain.flat().filter((n) => n === "last window")).toHaveLength(1);
    for (const w of workers) expect(w.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0); // the full batch did not schedule a flush of its own
  });

  it("gives a client restarted during stop() an aggregation of its own", async () => {
    const { client, workers, onMain, aggregate } = boot();
    const record = aggregate();
    client.start();
    const old = workers.at(-1)!;
    const stopped = client.stop();
    client.start();
    const fresh = workers.at(-1)!;
    expect(fresh).not.toBe(old);
    record.snapshot!(16);
    old.drained!("old window");
    await stopped;
    expect(old.terminate).toHaveBeenCalledTimes(1);
    expect(fresh.terminate).not.toHaveBeenCalled();

    const again = client.stop();
    fresh.drained!("new window");
    await again;
    expect(onMain.flat()).toEqual(expect.arrayContaining(["old window", "new window"]));
    expect(fresh.terminate).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a stopped aggregation for a collector that keeps sending", async () => {
    const { client, workers, aggregate } = boot();
    const record = aggregate();
    client.start();
    const keptByCollector = record.snapshot!;
    const stopped = client.stop();
    workers.at(-1)!.drained!();
    await stopped;
    client.start();
    const before = workers.length;
    keptByCollector(16);
    expect(workers).toHaveLength(before + 1);
    expect(workers.at(-1)!.snapshots).toBe(1);
  });

  it("waits for both runs when a client restarted during stop() is stopped too", async () => {
    const { client, workers } = boot();
    client.start();
    void client.flush();
    void client.stop();
    client.start();
    let done = false;
    const stopped = client.stop().then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false); // the first run's batch is still being sent
    workers[0]!.batches[0]!.answer(true);
    await stopped;
  });

  it("waits for the newer run too when the older one ends first", async () => {
    const { client, workers } = boot();
    client.start();
    void client.flush();
    void client.stop();
    client.start();
    void client.flush();
    let done = false;
    const stopped = client.stop().then(() => (done = true));
    workers[0]!.batches[0]!.answer(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false); // the second run's batch is still being sent
    workers[1]!.batches[0]!.answer(true);
    await stopped;
  });

  it("counts an answer that was waiting behind the deadline", async () => {
    vi.useFakeTimers();
    const { client, workers, onMain } = boot();
    client.start();
    void client.flush();
    const stopped = client.stop();
    // As after a long block of the main thread: due in time, but run after the timer.
    setTimeout(() => workers[0]!.batches[0]!.answer(true), 3000);
    await vi.advanceTimersByTimeAsync(3010);
    await stopped;
    expect(onMain).toEqual([["session_end"]]);
  });

  it("keeps the old worker's flush out of a restarted client's", async () => {
    vi.useFakeTimers();
    for (const ok of [true, false]) {
      const { client, workers } = boot({ maxQueueSize: 5000 });
      client.start();
      for (let i = 0; i < LIMITS.maxBatchEvents; i++) client.track("old"); // more than one batch
      void client.flush();
      const stopped = client.stop();
      client.start();
      const timers = vi.getTimerCount();
      workers[0]!.batches[0]!.answer(ok);
      await stopped;
      expect(workers[1]!.batches).toEqual([]); // it does not go on with the new events
      expect(vi.getTimerCount()).toBeLessThan(timers); // the deadline is gone, no retry is due

      void client.flush();
      expect(workers[1]!.batches).toHaveLength(1);
      vi.restoreAllMocks();
    }
  });

  it("still sends one batch at a time when the old worker answers during a flush", async () => {
    const { client, workers } = boot();
    client.start();
    void client.flush();
    const stopped = client.stop();
    client.start();
    void client.flush();
    workers[0]!.batches[0]!.answer(true);
    await stopped;
    client.track("next");
    const flushed = client.flush();
    expect(workers[1]!.batches).toHaveLength(1);
    workers[1]!.batches[0]!.answer(true);
    await vi.waitFor(() => expect(workers[1]!.batches).toHaveLength(2));
    workers[1]!.batches[1]!.answer(true);
    await flushed;
  });

  it("does not hold up a restarted client's flush for the old worker", async () => {
    const { client, workers } = boot();
    client.start();
    void client.flush();
    const stopped = client.stop();
    client.start();
    client.track("new");
    const flushed = client.flush();
    expect(workers[1]!.batches[0]!.names).toEqual(["session_start", "new"]);
    workers[1]!.batches[0]!.answer(true);
    await flushed; // the first worker has not answered yet
    workers[0]!.batches[0]!.answer(false);
    await stopped;
    expect(workers[1]!.terminate).not.toHaveBeenCalled();
  });

  it("lets the worker finish the batch it is sending", async () => {
    const { client, workers, onMain } = boot();
    client.start();
    void client.flush();
    const stopped = client.stop();
    await vi.waitFor(() => expect(onMain).toEqual([["session_end"]])); // does not wait for it
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(workers[0]!.terminate).not.toHaveBeenCalled();

    workers[0]!.batches[0]!.answer(true);
    await stopped;
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
    expect(onMain).toEqual([["session_end"]]); // delivered by the worker: not sent again
  });

  it("sends that batch on the main thread when the worker cannot", async () => {
    for (const end of ["fail", "refuse"] as const) {
      const { client, workers, onMain } = boot();
      client.start();
      void client.flush();
      const stopped = client.stop();
      if (end === "fail") workers[0]!.fail();
      else workers[0]!.batches[0]!.answer(false);
      await stopped;
      expect(onMain).toEqual([["session_end"], ["session_start"]]);
      vi.restoreAllMocks();
    }
  });

  it("does not wait for a worker that never answers", async () => {
    vi.useFakeTimers();
    const { client, workers } = boot();
    client.start();
    void client.flush();
    let done = false;
    const stopped = client.stop().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(done).toBe(true);
    await stopped;
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer behind once the worker has answered", async () => {
    vi.useFakeTimers();
    const { client, workers } = boot();
    client.start();
    void client.flush();
    const stopped = client.stop();
    await vi.advanceTimersByTimeAsync(10);
    workers[0]!.batches[0]!.answer(true);
    await stopped;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not wait when nothing is in flight", async () => {
    vi.useFakeTimers();
    const { client, workers } = boot();
    client.start();
    await client.stop(); // no timer advances here
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
  });

  it("delivers through a new worker after a restart", async () => {
    const { client, workers, onMain } = boot();
    client.start();
    await client.stop();
    onMain.length = 0;

    client.start();
    client.track("again");
    const flushed = client.flush();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.batches[0]!.names).toEqual(["session_start", "again"]);
    workers[1]!.batches[0]!.answer(true);
    await flushed;
    expect(workers[0]!.batches).toEqual([]);
    expect(onMain).toEqual([]);
  });

  it("leaves a client restarted during stop() its own worker", async () => {
    const { client, workers } = boot();
    client.start();
    void client.flush();
    const stopped = client.stop();
    client.start(); // stop() still waits for the first worker
    expect(workers).toHaveLength(2);
    workers[0]!.fail();
    await stopped;
    expect(workers[0]!.terminate).toHaveBeenCalled();
    expect(workers[1]!.terminate).not.toHaveBeenCalled();

    void client.flush();
    await vi.waitFor(() => expect(workers[1]!.batches).toHaveLength(1));
    expect(workers[1]!.batches[0]!.names).toContain("session_start");
  });

  it("does not try a worker again after one has failed", async () => {
    for (const when of ["before stop()", "during stop()"] as const) {
      const { client, workers, onMain } = boot();
      client.start();
      if (when === "before stop()") workers[0]!.fail();
      else void client.flush();
      const stopped = client.stop();
      workers[0]!.fail();
      await stopped;
      onMain.length = 0;
      client.start();
      await client.flush();
      expect(workers).toHaveLength(1);
      expect(onMain).toEqual([["session_start"]]);
      vi.restoreAllMocks();
    }
  });
});
