import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";

import type { Snapshot } from "../aggregation/snapshot.js";
import { UptimizrClient } from "../client.js";
import type { WorkerFactory, WorkerLike } from "../processor.js";
import type { CollectorContext } from "../types.js";

type Listener = (event: { data: unknown }) => void;

/**
 * Real `offloadWorker.ts` modules, one per `new Worker()`. What they post is held back
 * until {@link answer}, so that the page can move on while events are on their way.
 */
async function loadWorkers(count: number) {
  const idle: WorkerLike[] = [];
  const held: Array<() => void> = [];
  const failures: Array<() => void> = [];
  let answered = false;
  for (let i = 0; i < count; i++) {
    const toPage: Listener[] = [];
    const toWorker: Listener[] = [];
    const onError: Listener[] = [];
    vi.stubGlobal("self", {
      postMessage: (data: unknown) => {
        const deliver = () => toPage.forEach((l) => l({ data }));
        if (answered) deliver();
        else held.push(deliver);
      },
      addEventListener: (_type: string, l: Listener) => toWorker.push(l),
      fetch: vi.fn(),
    });
    vi.resetModules();
    await import("../offloadWorker.js");
    idle.push({
      postMessage: (data) => toWorker.forEach((l) => l({ data })),
      addEventListener: (type: string, l: never) => {
        (type === "message" ? toPage : onError).push(l);
      },
    });
    failures.push(() => onError.forEach((l) => l({ data: undefined })));
  }
  return {
    createWorker: (() => idle.shift()!) as WorkerFactory as unknown as () => Worker,
    /** Every worker fails, as one that cannot load does. */
    fail: () => failures.forEach((fail) => fail()),
    /** Deliver everything the workers have posted, and from now on at once. */
    answer: () => {
      answered = true;
      held.splice(0).forEach((deliver) => deliver());
    },
  };
}

async function boot(offload: "main" | "worker") {
  // One to send, one to aggregate, and one that aggregates after a pause.
  const workers = await loadWorkers(offload === "worker" ? 3 : 0);
  const queued: AnyEvent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200 }) as Response),
  );
  let hover = (_mesh: string): void => {};
  const client = new UptimizrClient({
    projectId: "p",
    endpoint: "https://collect.test",
    flushIntervalMs: 0,
    batchSize: 1000,
    captureLifecycle: false,
    offload,
    createWorker: workers.createWorker,
    beforeSend: (event) => {
      queued.push(event);
      return event;
    },
  }).use({
    name: "aggregating",
    start(ctx: CollectorContext) {
      const snapshot = ctx.createAggregation({});
      hover = (mesh) => snapshot({ channel: "hover", mesh, dwellMs: 900 } as Snapshot);
      return { stop() {} };
    },
  });
  /** `mesh:scene` of every hover the client queued. */
  const hovers = () =>
    queued
      .filter((e) => e.type === "hover_dwell")
      .map((e) => `${(e as { mesh: string }).mesh}:${e.sceneId}`);
  return { client, hover: (mesh: string) => hover(mesh), hovers, ...workers };
}

// The first load compiles the worker's modules, which can be slow on a busy machine.
beforeAll(async () => {
  await loadWorkers(1);
}, 60_000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// An event belongs to the scene it was captured in, however late the worker returns it.
// `"main"` is the reference: there the event is stamped while the snapshot is taken.
describe.each(["main", "worker"] as const)("offload: %s, the scene of an event", (offload) => {
  it("is the one before setScene() while running", async () => {
    const { client, hover, hovers, answer } = await boot(offload);
    client.start({ sceneId: "one" });
    hover("first");
    client.setScene("two");
    hover("second");
    answer();
    expect(hovers()).toEqual(["first:one", "second:two"]);
  });

  it("is the one before pause(), setScene() and stop()", async () => {
    const { client, hover, hovers, answer } = await boot(offload);
    client.start({ sceneId: "one" });
    hover("first");
    client.pause();
    client.setScene("two");
    const stopped = client.stop();
    answer();
    await stopped;
    expect(hovers()).toEqual(["first:one"]);
  });

  it("is the one before pause(), setScene() and resume()", async () => {
    const { client, hover, hovers, answer } = await boot(offload);
    client.start({ sceneId: "one" });
    hover("first");
    client.pause();
    client.setScene("two");
    client.resume();
    hover("second");
    answer();
    expect(hovers()).toEqual(["first:one", "second:two"]);
  });
});

it("keeps the scene of snapshots replayed on the main thread after the worker failed", async () => {
  const { client, hover, hovers, fail } = await boot("worker");
  client.start({ sceneId: "one" });
  hover("first");
  client.setScene("two");
  hover("second");
  fail();
  hover("third");
  expect(hovers()).toEqual(["first:one", "second:two", "third:two"]);
});
