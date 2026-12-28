import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnyEvent, CollectRequest } from "@uptimizr/schema";

import { createAggregator, type Aggregator } from "../aggregation/aggregator.js";
import type { Snapshot } from "../aggregation/snapshot.js";
import { UptimizrClient } from "../client.js";
import type { WorkerInbound } from "../offloadProtocol.js";
import type { Collector, EventInput, Transport, UptimizrConfig } from "../types.js";

/** A transport that records every delivered event and can be made to fail. */
function recorder() {
  const sent: AnyEvent[] = [];
  const attempts: CollectRequest[] = [];
  const state = { ok: true };
  const transport: Transport = {
    send: async (batch) => {
      attempts.push(batch);
      if (state.ok) sent.push(...batch.events);
      return state.ok;
    },
  };
  return { transport, sent, attempts, state, types: () => sent.map((e) => e.type) };
}

function makeClient(transport: Transport, config: Partial<UptimizrConfig> = {}): UptimizrClient {
  return new UptimizrClient({
    projectId: "proj_demo",
    endpoint: "https://collect.test",
    transport,
    flushIntervalMs: 0,
    batchSize: 1000,
    ...config,
  });
}

/** Samples a camera the host moves, the way an engine connector does. */
function cameraCollector(camera: { x: number }): Collector {
  return {
    name: "camera",
    start(ctx) {
      const sample = () =>
        ctx.emit({ type: "camera_sample", position: [camera.x, 0, 0], direction: [0, 0, 1] });
      const timer = setInterval(sample, 100);
      return { stop: () => clearInterval(timer) };
    },
  };
}

const cameraXs = (events: AnyEvent[]) =>
  events.flatMap((e) => (e.type === "camera_sample" ? [e.position[0]] : []));

const visibilityTick = (stepMs: number): Snapshot => ({
  channel: "visibilityTick",
  stepMs,
  camPos: [0, 0, 0],
  forward: [0, 0, 1],
  fov: 0.8,
  meshes: [{ mesh: "hero", center: [0, 0, 5], radius: 1 }],
});

/** Put a minimal window and document on globalThis, and return controls. */
function installFakeWindow() {
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  const addEventListener = (type: string, cb: () => void) => {
    listeners.set(type, (listeners.get(type) ?? new Set()).add(cb));
  };
  const removeEventListener = (type: string, cb: () => void) => listeners.get(type)?.delete(cb);
  const doc = { visibilityState: "visible", addEventListener, removeEventListener };
  vi.stubGlobal("addEventListener", addEventListener);
  vi.stubGlobal("removeEventListener", removeEventListener);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 720);
  return {
    doc,
    setWidth: (width: number) => vi.stubGlobal("innerWidth", width),
    fire: (type: string, event?: unknown) => listeners.get(type)?.forEach((cb) => cb(event)),
    restore: () => vi.unstubAllGlobals(),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a camera driven by something else, such as a replay", () => {
  it("is recorded as the visitor's own movement while the client is capturing", async () => {
    const r = recorder();
    const camera = { x: 0 };
    const client = makeClient(r.transport).use(cameraCollector(camera));
    client.start();
    camera.x = 99; // the replay moves the camera, not the visitor
    vi.advanceTimersByTime(100);
    await client.stop();
    expect(cameraXs(r.sent)).toEqual([99]);
  });

  it("is not recorded between pause() and resume()", async () => {
    const r = recorder();
    const camera = { x: 1 };
    const client = makeClient(r.transport).use(cameraCollector(camera));
    client.start();
    vi.advanceTimersByTime(100);
    client.pause();
    camera.x = 99;
    vi.advanceTimersByTime(1000);
    camera.x = 2;
    client.resume();
    vi.advanceTimersByTime(100);
    await client.stop();
    expect(cameraXs(r.sent)).toEqual([1, 2]);
  });
});

describe("what a pause lets through", () => {
  it("sends what was queued before it, and nothing emitted during it, ever", async () => {
    const r = recorder();
    const client = makeClient(r.transport);
    client.start();
    client.track("before");
    client.pause();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.types()).toEqual(["session_start", "custom"]); // without waiting for a flush trigger

    client.track("during");
    client.trackInput("jump");
    client.reportCapabilityChange({ kind: "quality", from: "high", to: "low" });
    client.emit({ type: "asset_load", name: "a.glb", loadMs: 1 });
    await client.flush();
    client.resume();
    client.track("after");
    await client.stop();

    const names = r.sent.flatMap((e) => (e.type === "custom" ? [e.name] : []));
    expect(names).toEqual(["before", "after"]);
    expect(r.types()).toEqual(["session_start", "custom", "custom", "session_end"]);
  });

  it("drops errors, and does not count them towards the dedupe or the cap", async () => {
    const win = installFakeWindow();
    try {
      const r = recorder();
      const client = makeClient(r.transport, { captureErrors: true, captureLifecycle: false });
      client.start();
      client.pause();
      for (let i = 0; i < 60; i++) win.fire("error", { message: `paused ${i}` });
      win.fire("unhandledrejection", { reason: "paused" });
      win.fire("error", { message: "boom" });
      client.resume();
      win.fire("error", { message: "boom" });
      await client.stop();
      const messages = r.sent.flatMap((e) => (e.type === "runtime_error" ? [e.message] : []));
      expect(messages).toEqual(["boom"]);
    } finally {
      win.restore();
    }
  });

  it("drops focus and visibility events, but still flushes the queue when the page hides", async () => {
    const win = installFakeWindow();
    try {
      const r = recorder();
      r.state.ok = false;
      const client = makeClient(r.transport);
      client.start();
      client.pause();
      await vi.advanceTimersByTimeAsync(0); // the pause flush fails and backs off
      r.state.ok = true;
      win.fire("blur");
      win.doc.visibilityState = "hidden";
      win.fire("visibilitychange");
      await vi.advanceTimersByTimeAsync(0);
      expect(r.types()).toEqual(["session_start", "viewport_resize"]);
    } finally {
      win.restore();
    }
  });
});

describe("the viewport across a pause", () => {
  it("is reported once on resume when it changed, and not otherwise", async () => {
    const win = installFakeWindow();
    try {
      const r = recorder();
      const client = makeClient(r.transport);
      const widths = () => r.sent.flatMap((e) => (e.type === "viewport_resize" ? [e.width] : []));
      client.start();

      // Nothing changed: no extra event.
      client.pause();
      client.resume();

      // A resize still in its debounce window, and one during the pause.
      win.setWidth(900);
      win.fire("resize");
      client.pause();
      win.setWidth(800);
      win.fire("resize");
      await vi.advanceTimersByTimeAsync(1000);
      client.resume();
      await vi.advanceTimersByTimeAsync(1000);
      await client.stop();
      expect(widths()).toEqual([1280, 800]);
    } finally {
      win.restore();
    }
  });
});

describe("open measurements", () => {
  /** A hover measured by the collector itself, reported on leave and on stop. */
  function hoverCollector() {
    let enter = () => {};
    let leave = () => {};
    const starts: Array<boolean | undefined> = [];
    const collector: Collector = {
      name: "hover",
      start(ctx) {
        starts.push(ctx.resumed);
        let since: number | undefined;
        enter = () => (since = ctx.now());
        leave = () => {
          if (since === undefined) return;
          ctx.emit({ type: "hover_dwell", mesh: "hero", dwellMs: ctx.now() - since });
          since = undefined;
        };
        return { stop: () => leave() };
      },
    };
    return { collector, starts, enter: () => enter(), leave: () => leave() };
  }

  it("drops what a collector had open, including what it reports from stop()", async () => {
    const r = recorder();
    const hover = hoverCollector();
    const client = makeClient(r.transport).use(hover.collector);
    client.start();
    hover.enter();
    vi.advanceTimersByTime(700);
    client.pause();
    vi.advanceTimersByTime(60_000);
    client.resume();
    hover.leave(); // the pre-pause hover is gone
    hover.enter();
    vi.advanceTimersByTime(800);
    hover.leave();
    await client.stop();
    const dwells = r.sent.flatMap((e) => (e.type === "hover_dwell" ? [e.dwellMs] : []));
    expect(dwells).toEqual([800]);
    expect(hover.starts).toEqual([false, true]);
  });

  it("ignores a stopped run that still fires after resume()", async () => {
    const r = recorder();
    const fires: Array<() => void> = [];
    const client = makeClient(r.transport).use({
      name: "sloppy", // its stop() detaches nothing
      start(ctx) {
        const snapshot = ctx.createAggregation({});
        fires.push(() => {
          ctx.track("tick");
          snapshot(camera);
        });
        return { stop: () => {} };
      },
    });
    const camera = { channel: "camera", position: [0, 0, 0], direction: [0, 0, 1] } as Snapshot;
    client.start();
    client.pause();
    client.resume();
    for (const fire of fires) fire();
    await client.stop();
    expect(fires).toHaveLength(2);
    expect(r.types().filter((t) => t === "custom" || t === "camera_sample")).toHaveLength(2);
  });

  it("drops the aggregation window, for collectors that are never stopped too", async () => {
    const r = recorder();
    let snapshot: (s: Snapshot) => void = () => {};
    const client = makeClient(r.transport).use({
      name: "no-handle",
      start(ctx) {
        snapshot = ctx.createAggregation({});
      },
    });
    client.start();
    snapshot(visibilityTick(100));
    client.pause();
    snapshot(visibilityTick(5000));
    client.resume();
    snapshot(visibilityTick(30));
    snapshot({ channel: "visibilityFlush" });
    await client.stop();
    const visible = r.sent.flatMap((e) => (e.type === "mesh_visibility" ? [e.visibleMs] : []));
    expect(visible).toEqual([30]);
  });

  it("uses a collector's own pause hook instead of restarting it", async () => {
    const r = recorder();
    const log: string[] = [];
    const client = makeClient(r.transport).use({
      name: "hooked",
      start() {
        log.push("start");
        return {
          stop: () => void log.push("stop"),
          pause: () => {
            log.push("pause");
            return () => void log.push("resume");
          },
        };
      },
    });
    client.start();
    client.pause();
    client.resume();
    client.pause();
    await client.stop();
    client.resume();
    expect(log).toEqual(["start", "pause", "resume", "pause", "stop"]);
  });

  it("keeps the other collectors going when one throws", async () => {
    const r = recorder();
    const camera = { x: 1 };
    const client = makeClient(r.transport)
      .use({
        name: "broken",
        start: () => ({
          stop: () => {},
          pause: () => () => {
            throw new Error("no");
          },
        }),
      })
      .use({
        name: "broken-too",
        start: () => ({
          stop: () => {
            if (client.isPaused) throw new Error("no");
          },
        }),
      })
      .use(cameraCollector(camera));
    client.start();
    client.pause();
    client.resume();
    vi.advanceTimersByTime(100);
    await client.stop();
    expect(cameraXs(r.sent)).toEqual([1]);
  });
});

describe("worker aggregation across a pause", () => {
  /** Offload workers that hold their replies until the test delivers them. */
  function workerHarness() {
    const workers: Array<{ deliver: () => void; terminated: boolean }> = [];
    const createWorker = () => {
      const listeners: Array<(event: { data: unknown }) => void> = [];
      let outbox: unknown[] = [];
      let buffer: EventInput[] = [];
      let aggregator: Aggregator | undefined;
      const worker = {
        terminated: false,
        deliver: () => {
          const messages = worker.terminated ? [] : outbox;
          outbox = [];
          for (const data of messages) for (const l of listeners) l({ data });
        },
        postMessage(message: WorkerInbound) {
          if (message.type === "aggInit") {
            aggregator = createAggregator({ ...message.config, emit: (e) => buffer.push(e) });
            workers.push(worker);
          } else if (message.type === "snapshot") {
            buffer = [];
            aggregator?.ingest(message.snapshot);
            if (buffer.length > 0) {
              outbox.push({ type: "events", capturedAt: message.capturedAt, events: buffer });
            }
          } else if (message.type === "flushUnload") {
            outbox.push({ type: "unloadDone", id: message.id });
          } else if (message.type === "batch") {
            // The transport worker: refuse, so everything leaves through the unload flush.
            queueMicrotask(() => {
              for (const l of listeners) l({ data: { type: "result", id: message.id, ok: false } });
            });
          }
        },
        addEventListener(type: string, listener: (event: { data: unknown }) => void) {
          if (type === "message") listeners.push(listener);
        },
        terminate() {
          worker.terminated = true;
        },
      };
      return worker as unknown as Worker;
    };
    return { workers, createWorker };
  }

  const perf = (fps: number): Snapshot => ({
    channel: "perf",
    frameTimes: new Float32Array([16]),
    fps,
    jankFrameMs: 50,
  });

  it("keeps results captured before it and drops what was captured during it", async () => {
    const sent: AnyEvent[] = [];
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent.push(...(JSON.parse(init.body) as CollectRequest).events);
      return { ok: true, status: 202 };
    });
    try {
      const h = workerHarness();
      let snapshot: (s: Snapshot) => void = () => {};
      const client = new UptimizrClient({
        projectId: "proj_demo",
        endpoint: "https://collect.test",
        flushIntervalMs: 0,
        batchSize: 1000,
        offload: "worker",
        createWorker: h.createWorker,
      }).use({
        name: "perf",
        start(ctx) {
          snapshot = ctx.createAggregation({});
          return { stop: () => snapshot({ channel: "visibilityFlush" }) };
        },
      });
      client.start();
      const capturedAt = Date.now();
      snapshot(perf(60));
      snapshot(visibilityTick(100)); // an open window in the worker

      vi.advanceTimersByTime(5);
      client.pause();
      client.setScene("elsewhere");
      snapshot(perf(1));
      vi.advanceTimersByTime(5);
      h.workers[0]!.deliver(); // the worker answers while the client is paused
      await vi.advanceTimersByTimeAsync(0);
      expect(h.workers[0]!.terminated).toBe(true);

      client.resume();
      snapshot(perf(30));
      snapshot({ channel: "visibilityFlush" });
      expect(h.workers).toHaveLength(2);
      const stopped = client.stop();
      h.workers[1]!.deliver();
      await stopped;

      const perfs = sent.filter((e) => e.type === "frame_perf");
      expect(perfs.map((e) => e.fps)).toEqual([60, 30]);
      // Stamped with when and where it was captured, not when the worker answered.
      expect(perfs[0]).toMatchObject({ ts: capturedAt });
      expect(perfs[0]).not.toHaveProperty("sceneId");
      expect(perfs[1]).toMatchObject({ sceneId: "elsewhere" });
      expect(sent.some((e) => e.type === "mesh_visibility")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("waits for those results when stopped before they arrive", async () => {
    const sent: AnyEvent[] = [];
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent.push(...(JSON.parse(init.body) as CollectRequest).events);
      return { ok: true, status: 202 };
    });
    try {
      const h = workerHarness();
      let snapshot: (s: Snapshot) => void = () => {};
      const client = new UptimizrClient({
        projectId: "proj_demo",
        endpoint: "https://collect.test",
        flushIntervalMs: 0,
        batchSize: 1000,
        offload: "worker",
        createWorker: h.createWorker,
      }).use({
        name: "perf",
        start(ctx) {
          snapshot = ctx.createAggregation({});
          return { stop: () => {} };
        },
      });
      client.start();
      snapshot(perf(60));
      client.pause();
      const stopped = client.stop();
      client.resume(); // too late: must not bring the collector back
      h.workers[0]!.deliver();
      await stopped;
      expect(sent.map((e) => e.type).sort()).toEqual([
        "frame_perf",
        "session_end",
        "session_start",
      ]);
      expect(h.workers).toHaveLength(1);
      expect(h.workers[0]!.terminated).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("setScene() while paused", () => {
  const scenes = (events: AnyEvent[]) => events.map((e) => `${e.type}:${e.sceneId ?? "-"}`);

  async function run(...during: string[]) {
    const r = recorder();
    const client = makeClient(r.transport);
    client.start({ sceneId: "lobby" });
    client.pause();
    for (const scene of during) client.setScene(scene);
    await client.flush();
    expect(r.types()).not.toContain("scene_change");
    client.resume();
    client.track("after");
    await client.stop();
    return scenes(r.sent);
  }

  it("emits its scene_change on resume, before anything else", async () => {
    expect(await run("level-1")).toEqual([
      "session_start:lobby",
      "scene_change:level-1",
      "custom:level-1",
      "session_end:level-1",
    ]);
  });

  it("emits one scene_change, for the last of several scenes", async () => {
    expect(await run("level-1", "not valid!", "level-2")).toEqual([
      "session_start:lobby",
      "scene_change:level-2",
      "custom:level-2",
      "session_end:level-2",
    ]);
  });

  it("emits none when the scene is back where it was", async () => {
    expect(await run("level-1", "lobby")).toEqual([
      "session_start:lobby",
      "custom:lobby",
      "session_end:lobby",
    ]);
  });

  it("comes before the samples of restarted collectors", async () => {
    const r = recorder();
    const client = makeClient(r.transport).use({
      name: "sample-on-start",
      start(ctx) {
        ctx.emit({ type: "camera_sample", position: [0, 0, 0], direction: [0, 0, 1] });
        return { stop: () => {} };
      },
    });
    client.start({ sceneId: "lobby" });
    client.pause();
    client.setScene("level-1");
    client.resume();
    await client.stop();
    expect(scenes(r.sent)).toEqual([
      "session_start:lobby",
      "camera_sample:lobby",
      "scene_change:level-1",
      "camera_sample:level-1",
      "session_end:level-1",
    ]);
  });
});

describe("ending the session while paused", () => {
  it("stop() sends session_end and nothing else, and leaves nothing running", async () => {
    const r = recorder();
    const camera = { x: 1 };
    const client = makeClient(r.transport, { flushIntervalMs: 5000 }).use(cameraCollector(camera));
    client.start({ sceneId: "lobby" });
    client.pause();
    client.setScene("level-1");
    vi.advanceTimersByTime(1000);
    const stopped = client.stop("timeout");
    client.resume();
    await stopped;
    expect(r.types()).toEqual(["session_start", "session_end"]);
    expect(r.sent.at(-1)).toMatchObject({
      reason: "timeout",
      durationMs: 1000,
      sceneId: "level-1",
    });
    expect(client.isPaused).toBe(false);
    client.pause();
    client.resume();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a resume() right after stop() adds nothing behind session_end", async () => {
    const win = installFakeWindow();
    try {
      const r = recorder();
      const client = makeClient(r.transport).use({
        name: "aggregating", // so that stop() has a sink to wait for
        start: (ctx) => void ctx.createAggregation({}),
      });
      client.start();
      client.pause();
      win.setWidth(800);
      const stopped = client.stop();
      client.resume();
      await stopped;
      expect(r.types()).toEqual(["session_start", "viewport_resize", "session_end"]);
    } finally {
      win.restore();
    }
  });

  it("page hide sends session_end inside the handler", () => {
    const win = installFakeWindow();
    try {
      const r = recorder();
      const client = makeClient(r.transport, { captureLifecycle: false });
      client.start();
      client.pause();
      win.fire("pagehide");
      expect(r.attempts.flatMap((b) => b.events).at(-1)).toMatchObject({
        type: "session_end",
        reason: "hidden",
      });
    } finally {
      win.restore();
    }
  });
});

describe("calls out of order", () => {
  it("pause() before start() holds capture until resume(), but sends session_start", async () => {
    const win = installFakeWindow();
    try {
      const r = recorder();
      const camera = { x: 1 };
      const client = makeClient(r.transport).use(cameraCollector(camera));
      client.pause();
      expect(client.isPaused).toBe(true);
      client.setScene("lobby");
      client.start();
      client.use(cameraCollector({ x: 2 }));
      client.track("paused");
      vi.advanceTimersByTime(500);
      client.resume();
      vi.advanceTimersByTime(100);
      await client.stop();
      expect(r.types()).toEqual([
        "session_start",
        "viewport_resize",
        "camera_sample",
        "camera_sample",
        "session_end",
      ]);
      expect(r.sent[0]).toMatchObject({ sceneId: "lobby" });
    } finally {
      win.restore();
    }
  });

  it("ignores a second pause(), a second resume() and a resume() on its own", async () => {
    const r = recorder();
    const camera = { x: 1 };
    const client = makeClient(r.transport).use(cameraCollector(camera));
    client.resume();
    client.start();
    client.resume();
    expect(client.isPaused).toBe(false);
    client.pause();
    client.pause();
    expect(client.isPaused).toBe(true);
    client.resume(); // one resume() undoes any number of pause() calls
    client.resume();
    expect(client.isPaused).toBe(false);
    vi.advanceTimersByTime(100);
    await client.stop();
    expect(cameraXs(r.sent)).toEqual([1]); // not started twice
  });

  it("does nothing on a disabled client", async () => {
    const r = recorder();
    const start = vi.fn();
    const client = makeClient(r.transport, { disabled: true }).use({ name: "c", start });
    client.start();
    client.pause();
    expect(client.isPaused).toBe(false);
    client.resume();
    await client.stop();
    expect(start).not.toHaveBeenCalled();
    expect(r.attempts).toEqual([]);
  });
});

describe("delivery while paused", () => {
  it("retries a failed flush on the usual backoff until the queue is sent", async () => {
    const r = recorder();
    r.state.ok = false;
    const client = makeClient(r.transport, { flushIntervalMs: 5000 });
    client.start();
    client.track("before");
    client.pause();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.attempts).toHaveLength(2);
    r.state.ok = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.types()).toEqual(["session_start", "custom"]);
    // Nothing left to send: the interval timer stays quiet for the rest of the pause.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(r.attempts).toHaveLength(3);

    client.resume();
    client.track("after");
    await vi.advanceTimersByTimeAsync(5000);
    expect(r.types()).toEqual(["session_start", "custom", "custom"]);
    await client.stop();
  });

  it("does not cut a running backoff short", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1); // no jitter: the full second
    const r = recorder();
    r.state.ok = false;
    const client = makeClient(r.transport);
    client.start();
    await client.flush();
    expect(r.attempts).toHaveLength(1);
    client.pause();
    await vi.advanceTimersByTimeAsync(999);
    expect(r.attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.attempts).toHaveLength(2);
    await client.stop();
  });
});
