import { describe, it, expect, vi, afterEach } from "vitest";
import { anyEventSchema, LIMITS, SCHEMA_VERSION, type CollectRequest } from "@uptimizr/schema";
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
      expect(real.fetch).toHaveBeenCalledTimes(2);
      expect(names(0)).toEqual(["first"]);
      expect(names(1)).toEqual(["first", "second"]); // re-queued at the head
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
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      onMain.push(names(JSON.parse(String(init!.body))));
      return { ok: true, status: 202 } as Response;
    });
    const workers: Array<{
      batches: Array<{ names: string[]; answer(ok: boolean): void }>;
      fail(): void;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];
    const createWorker = () => {
      const onMessage: Array<(event: { data: unknown }) => void> = [];
      const onError: Array<(event: unknown) => void> = [];
      const batches: (typeof workers)[number]["batches"] = [];
      const terminate = vi.fn();
      workers.push({ batches, fail: () => onError.forEach((l) => l({})), terminate });
      return {
        postMessage(message: { type: string; id: number; batch: CollectRequest }) {
          if (message.type !== "batch") return;
          const { id, batch } = message;
          batches.push({
            names: names(batch as never),
            answer: (ok) => onMessage.forEach((l) => l({ data: { type: "result", id, ok } })),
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
    return { client, workers, onMain };
  }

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
    await vi.advanceTimersByTimeAsync(1);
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
