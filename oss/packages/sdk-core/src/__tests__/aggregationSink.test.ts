import { describe, it, expect, vi } from "vitest";

import { createAggregator, type AggregatorConfig } from "../aggregation/aggregator.js";
import type { Snapshot } from "../aggregation/snapshot.js";
import { createMainSink, createWorkerAggregationSink } from "../aggregationSink.js";
import type { WorkerLike } from "../processor.js";
import type { EventInput } from "../types.js";

/**
 * A controllable in-memory stand-in for the offload worker, exercising the
 * **aggregation** protocol (`aggInit` / `snapshot` / `flushUnload` →
 * `events` / `unloadDone`) without a runtime worker.
 *
 * By default each `snapshot` echoes back a single `events` message so routing
 * and the `capturedAt` threading can be asserted; `flushUnload` always echoes
 * `unloadDone` to release the drain barrier.
 */
function makeFakeAggWorker() {
  const messageListeners: Array<(event: { data: unknown }) => void> = [];
  const errorListeners: Array<(event: unknown) => void> = [];
  const posted: Array<{ message: unknown; transfer?: Transferable[] }> = [];
  let autoEvents = true;

  const emit = (data: unknown) => {
    for (const l of messageListeners) l({ data });
  };

  const worker: WorkerLike = {
    postMessage(message, transfer) {
      posted.push({ message, transfer });
      const m = message as { type?: string; id?: number; capturedAt?: number };
      if (m?.type === "snapshot" && autoEvents) {
        queueMicrotask(() => {
          emit({
            type: "events",
            capturedAt: m.capturedAt,
            events: [{ type: "frame_perf", fps: 60 } as EventInput],
          });
        });
      } else if (m?.type === "flushUnload") {
        queueMicrotask(() => emit({ type: "unloadDone", id: m.id }));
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
    posted,
    msgs: (type: string) => posted.filter((p) => (p.message as { type?: string }).type === type),
    emit,
    emitError: () => {
      for (const l of errorListeners) l({});
    },
    setAutoEvents: (v: boolean) => {
      autoEvents = v;
    },
  };
}

const perfSnapshot = (): Snapshot => ({
  channel: "perf",
  frameTimes: new Float32Array([16, 17, 16]),
  fps: 60,
  jankFrameMs: 50,
});

const cameraSnapshot = (): Snapshot => ({
  channel: "camera",
  position: [0, 1, 2],
  direction: [0, 0, 1],
});

const nodeSnapshot = (): Snapshot => ({
  channel: "node",
  nodeId: "n1",
  matrix: new Float32Array(16),
  scaleEps: 1e-3,
});

describe("createMainSink", () => {
  it("runs the aggregator synchronously on ingest and emits inline", () => {
    const events: EventInput[] = [];
    const aggregator = createAggregator({ emit: (e) => events.push(e) });
    const sink = createMainSink(aggregator);

    sink.ingest(perfSnapshot(), 123);

    expect(events).toHaveLength(1);
    expect((events[0] as { type: string }).type).toBe("frame_perf");
  });

  it("resolves drain immediately and dispose is a no-op", async () => {
    const aggregator = createAggregator({ emit: () => {} });
    const sink = createMainSink(aggregator);
    await expect(sink.drain()).resolves.toBeUndefined();
    expect(() => sink.dispose()).not.toThrow();
  });
});

describe("createWorkerAggregationSink", () => {
  it("returns null when the worker cannot be constructed (graceful fallback)", () => {
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: () => {},
      workerFactory: () => {
        throw new Error("no Worker here");
      },
    });
    expect(sink).toBeNull();
  });

  it("posts an aggInit with the config on construction", () => {
    const fake = makeFakeAggWorker();
    createWorkerAggregationSink({
      config: { perf: { suppressIdle: true, fpsThreshold: 2 } },
      onEvents: () => {},
      workerFactory: () => fake.worker,
    });
    const init = fake.msgs("aggInit");
    expect(init).toHaveLength(1);
    expect((init[0]!.message as { config: unknown }).config).toEqual({
      perf: { suppressIdle: true, fpsThreshold: 2 },
    });
  });

  it("routes a snapshot to the worker and stamps capturedAt", () => {
    const fake = makeFakeAggWorker();
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: () => {},
      workerFactory: () => fake.worker,
    })!;

    sink.ingest(perfSnapshot(), 999);

    const snaps = fake.msgs("snapshot");
    expect(snaps).toHaveLength(1);
    expect((snaps[0]!.message as { capturedAt: number }).capturedAt).toBe(999);
  });

  it("transfers buffer-backed snapshot channels zero-copy", () => {
    const fake = makeFakeAggWorker();
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: () => {},
      workerFactory: () => fake.worker,
    })!;

    const snap = nodeSnapshot() as Extract<Snapshot, { channel: "node" }>;
    sink.ingest(snap, 1);

    const [posted] = fake.msgs("snapshot");
    expect(posted!.transfer).toContain(snap.matrix!.buffer);
  });

  it("delivers worker-finalized events back via onEvents with their capturedAt", async () => {
    const fake = makeFakeAggWorker();
    const received: Array<{ events: EventInput[]; capturedAt: number }> = [];
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: (events, capturedAt) => received.push({ events, capturedAt }),
      workerFactory: () => fake.worker,
    })!;

    sink.ingest(perfSnapshot(), 555);
    await Promise.resolve();

    expect(received).toHaveLength(1);
    expect(received[0]!.capturedAt).toBe(555);
    expect((received[0]!.events[0] as { type: string }).type).toBe("frame_perf");
  });

  it("drain posts a flushUnload barrier and resolves on unloadDone", async () => {
    const fake = makeFakeAggWorker();
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: () => {},
      workerFactory: () => fake.worker,
    })!;

    await expect(sink.drain()).resolves.toBeUndefined();
    expect(fake.msgs("flushUnload")).toHaveLength(1);
  });

  it("drains every prior snapshot's events before the barrier resolves", async () => {
    const fake = makeFakeAggWorker();
    const order: string[] = [];
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: () => order.push("events"),
      workerFactory: () => fake.worker,
    })!;

    sink.ingest(perfSnapshot(), 1);
    sink.ingest(perfSnapshot(), 2);
    await sink.drain();
    order.push("drained");

    // Both event echoes (queued before the flushUnload echo) ran first.
    expect(order).toEqual(["events", "events", "drained"]);
  });

  it("unblocks a pending drain if the worker errors", async () => {
    const fake = makeFakeAggWorker();
    fake.setAutoEvents(false);
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: () => {},
      workerFactory: () => fake.worker,
    })!;

    // Hold the drain by not echoing unloadDone, then error.
    const origPost = fake.worker.postMessage;
    fake.worker.postMessage = (message, transfer) => {
      if ((message as { type?: string }).type === "flushUnload") return; // swallow
      origPost.call(fake.worker, message, transfer);
    };
    const pending = sink.drain();
    fake.emitError();
    await expect(pending).resolves.toBeUndefined();
  });

  // A worker file that cannot load fails this way: construction succeeds, and an
  // `error` event follows without any message.
  it("aggregates on the main thread once the worker has failed", async () => {
    const fake = makeFakeAggWorker();
    fake.setAutoEvents(false);
    const received: Array<{ type: string; capturedAt: number }> = [];
    const onFailure = vi.fn();
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: (events, capturedAt) => {
        for (const event of events) received.push({ type: event.type, capturedAt });
      },
      workerFactory: () => fake.worker,
      onFailure,
    })!;

    sink.ingest(cameraSnapshot(), 100);
    sink.ingest(perfSnapshot(), 200); // its buffer goes to the worker, so it cannot be replayed
    expect(received).toEqual([]);
    fake.emitError();
    fake.emitError();
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(fake.worker.terminate).toHaveBeenCalledTimes(1);
    expect(received).toEqual([{ type: "camera_sample", capturedAt: 100 }]);

    sink.ingest(perfSnapshot(), 300);
    expect(received[1]).toEqual({ type: "frame_perf", capturedAt: 300 });
    expect(fake.msgs("snapshot")).toHaveLength(2);
    await expect(sink.drain()).resolves.toBeUndefined();
    expect(fake.msgs("flushUnload")).toHaveLength(0);
  });

  it("does not repeat snapshots a worker had answered before it failed", () => {
    const fake = makeFakeAggWorker();
    fake.setAutoEvents(false);
    const onEvents = vi.fn();
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents,
      workerFactory: () => fake.worker,
    })!;
    sink.ingest(cameraSnapshot(), 100);
    fake.emit({ type: "events", capturedAt: 100, events: [{ type: "camera_sample" }] });
    fake.emitError();
    expect(onEvents).toHaveBeenCalledTimes(1);
  });

  describe("replay after a failure", () => {
    const tick = (stepMs = 10): Snapshot => ({
      channel: "visibilityTick",
      stepMs,
      camPos: [0, 0, 0],
      forward: [0, 0, 1],
      fov: 0.8,
      meshes: [{ mesh: "Cube", center: [0, 0, 5], radius: 1 }],
    });
    const hover = (mesh: string): Snapshot => ({ channel: "hover", mesh, dwellMs: 600 });
    const malformed = { channel: "visibilityTick", stepMs: 10 } as unknown as Snapshot;

    function start(onEvent?: (event: EventInput) => void, config: AggregatorConfig = {}) {
      const fake = makeFakeAggWorker();
      fake.setAutoEvents(false);
      const received: Array<EventInput & Record<string, unknown>> = [];
      const sink = createWorkerAggregationSink({
        config,
        onEvents: (events) => {
          for (const event of events) {
            onEvent?.(event);
            received.push(event as (typeof received)[number]);
          }
        },
        workerFactory: () => fake.worker,
      })!;
      return { fake, sink, received };
    }

    it("skips a snapshot that throws, and still releases a waiting drain", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const { fake, sink, received } = start((event) => {
        // As a `beforeSend` hook that throws on one event would.
        if ((event as { position?: number[] }).position?.[0] === 1) throw new Error("beforeSend");
      });
      const pose = (x: number): Snapshot => ({
        channel: "camera",
        position: [x, 0, 0],
        direction: [0, 0, 1],
      });
      sink.ingest(pose(1), 100);
      sink.ingest(malformed, 200);
      sink.ingest(pose(2), 300);
      fake.worker.postMessage = () => {}; // the drain is never answered
      const drained = sink.drain();
      try {
        fake.emitError();
      } catch {
        /* a browser reports it and goes on */
      }
      await expect(
        Promise.race([drained, new Promise((resolve) => setTimeout(resolve, 200, "hung"))]),
      ).resolves.toBeUndefined();
      expect(received.map((e) => e.position)).toEqual([[2, 0, 0]]);

      // Nor may a later one throw into the render loop.
      expect(() => sink.ingest(malformed, 400)).not.toThrow();
      sink.ingest(pose(3), 500);
      expect(received).toHaveLength(2);
      expect(error).toHaveBeenCalledTimes(3); // dropped, but not silently
      error.mockRestore();
    });

    it("keeps poses, hovers and gestures however many per-frame snapshots came with them", () => {
      const node: Snapshot = {
        channel: "node",
        nodeId: "n1",
        decomposed: { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
        scaleEps: 1e-3,
      };
      for (const perFrame of [tick(), node]) {
        const { fake, sink, received } = start();
        sink.ingest(cameraSnapshot(), 0);
        for (let i = 1; i < 2000; i++) sink.ingest(perFrame, i);
        sink.ingest(hover("Cube"), 2000);
        fake.emitError();
        const discrete = received.filter((e) => e.type !== "node_transform");
        expect(discrete.map((e) => e.type)).toEqual(["camera_sample", "hover_dwell"]);
      }
    });

    it("bounds what it keeps", () => {
      const { fake, sink, received } = start();
      for (let i = 0; i < 5000; i++) sink.ingest(tick(), i);
      sink.ingest({ channel: "visibilityFlush" }, 5000);
      for (let i = 0; i < 5000; i++) sink.ingest(hover(`m${i}`), 5001 + i);
      fake.emitError();
      const hovers = received.filter((e) => e.type === "hover_dwell");
      expect(hovers).toHaveLength(1000);
      expect(hovers.at(-1)).toMatchObject({ mesh: "m4999" }); // the newest are the ones kept

      sink.ingest({ channel: "visibilityFlush" }, 20_000);
      const seen = received.filter((e) => e.type === "mesh_visibility");
      expect(seen).toMatchObject([{ visibleMs: 3000 }]); // 300 ticks of 10 ms
    });

    it("uses the collector's aggregation config", () => {
      const { fake, sink, received } = start(undefined, {
        perf: { suppressIdle: true, fpsThreshold: 5 },
      });
      fake.emitError();
      sink.ingest(perfSnapshot(), 100);
      sink.ingest(perfSnapshot(), 200); // the same FPS: suppressed
      expect(received).toHaveLength(1);
    });

    it("ignores a message that arrives after the failure or after dispose", () => {
      const late = { type: "events", capturedAt: 1, events: [{ type: "camera_sample" }] };
      const failed = start();
      failed.sink.ingest(cameraSnapshot(), 1);
      failed.fake.emitError();
      failed.fake.emit(late);
      expect(failed.received).toHaveLength(1);

      const disposed = start();
      disposed.sink.dispose();
      disposed.fake.emit(late);
      expect(disposed.received).toHaveLength(0);
    });
  });

  it("terminates the worker and ignores ingest after dispose", () => {
    const fake = makeFakeAggWorker();
    const sink = createWorkerAggregationSink({
      config: {},
      onEvents: () => {},
      workerFactory: () => fake.worker,
    })!;

    sink.dispose();
    expect(fake.worker.terminate).toHaveBeenCalledTimes(1);
    sink.ingest(perfSnapshot(), 1);
    expect(fake.msgs("snapshot")).toHaveLength(0);
  });
});
