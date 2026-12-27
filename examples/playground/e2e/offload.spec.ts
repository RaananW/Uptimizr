import { expect, test } from "@playwright/test";

import type * as SdkCore from "@uptimizr/sdk-core";

import { CAPTURE_MATRIX_ENGINES, COLLECTOR_URL, PROJECT_ID } from "./constants.js";
import {
  bootEngine,
  driveInteractions,
  enableAllCapture,
  readSessionEvents,
  waitForEventTypes,
} from "./helpers/capture.js";

/**
 * Worker-offload parity (issue #10 / ADR 0041). The same connector interactions
 * that the capture matrix drives on the default main-thread aggregator are
 * replayed here with `?offload=worker`, so per-frame aggregation (frame-time
 * percentiles, matrix decomposition, mesh-visibility bucketing, gesture
 * classification, idle-diffing) runs inside the offload worker instead of on the
 * render thread. The finalized analytics events must still complete the
 * browser → SDK → worker → collector → DuckDB round trip.
 */

// The aggregation-derived channels are the ones the worker now owns end to end;
// the rest are pass-through but must still survive the worker boundary.
const OFFLOAD_REQUIRED = [
  "session_start",
  "frame_perf", // frame-time percentiles aggregated in the worker
  "camera_sample", // pose idle-diff in the worker (pre-gated gaze stays main-thread)
  "camera_gesture", // gesture classification in the worker
  "pointer_move",
  "pointer_click",
  "mesh_interaction",
  "scene_change",
] as const;

for (const engineId of CAPTURE_MATRIX_ENGINES) {
  test(`[${engineId}] worker offload round-trips the aggregated event set`, async ({
    page,
    request,
  }) => {
    await enableAllCapture(page, engineId);
    const sessionId = await bootEngine(page, engineId, undefined, "worker");

    await driveInteractions(page, { keyboard: engineId === "babylon" });

    const seen = await waitForEventTypes(request, sessionId, [...OFFLOAD_REQUIRED]);
    for (const type of OFFLOAD_REQUIRED) {
      expect(seen, `${engineId} (offload=worker) should capture ${type}`).toContain(type);
    }

    // Aggregation dimensions (source ADR 0011, scene ADR 0010) survive the worker hop.
    const events = await readSessionEvents(request, sessionId);
    const sources = new Set(
      events.map((e) => e.source).filter((s): s is string => typeof s === "string"),
    );
    expect(sources, `${engineId} (offload=worker) pointer events carry source "mouse"`).toContain(
      "mouse",
    );
    const scenes = new Set(
      events.map((e) => e.sceneId).filter((s): s is string => typeof s === "string"),
    );
    expect(scenes).toContain("lobby");
    expect(scenes).toContain("gallery");
  });
}

/**
 * A backlog of large events (issue #417). The page bounds a worker batch by event
 * count only, so after an outage one batch can be several times the collector's
 * default 1 MiB body limit; posted whole it is answered `413` and dropped. This
 * drives the SDK's own Web Worker (the playground's scenes use a custom transport,
 * which keeps delivery on the main thread) against the real collector.
 */
test("worker offload delivers a backlog larger than the collector's body limit (#417)", async ({
  page,
  request,
}) => {
  const COUNT = 900;
  let down = true;
  const bodies: Array<{ bytes: number; status: number }> = [];
  await page.route(`${COLLECTOR_URL}/api/v1/collect`, (route) =>
    down ? route.abort() : route.continue(),
  );
  page.on("response", (res) => {
    if (!res.url().endsWith("/api/v1/collect") || res.request().method() !== "POST") return;
    bodies.push({
      bytes: res.request().postDataBuffer()?.length ?? 0,
      status: res.status(),
    });
  });

  // A blank page on the playground's origin, where Vite serves the SDK as a module.
  await page.route("**/blank.html", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("/blank.html");
  const sessionId = await page.evaluate(
    async ([endpoint, projectId, count]) => {
      const specifier = "/@id/@uptimizr/sdk-core";
      const { UptimizrClient } = (await import(specifier)) as typeof SdkCore;
      const client = new UptimizrClient({
        projectId,
        endpoint,
        offload: "worker",
        flushIntervalMs: 0,
        batchSize: 5000,
      });
      client.start();
      for (let i = 0; i < count; i++) {
        client.emit({
          type: "runtime_error",
          kind: "error",
          message: `e${i}`,
          stack: "x".repeat(4000),
        });
      }
      await client.flush(); // the collector is unreachable: the backlog stays queued
      (window as unknown as { __client: unknown }).__client = client;
      return client.sessionId;
    },
    [COLLECTOR_URL, PROJECT_ID, COUNT] as const,
  );
  expect(page.workers().length, "the SDK runs its offload worker").toBeGreaterThan(0);

  down = false;
  await page.evaluate(() =>
    (window as unknown as { __client: { flush(): Promise<void> } }).__client.flush(),
  );

  expect(bodies.length, "the backlog goes out in parts").toBeGreaterThan(1);
  for (const body of bodies) expect(body.status, `${body.bytes} bytes`).toBeLessThan(300);

  await expect
    .poll(
      async () => {
        const events = (await readSessionEvents(request, sessionId)) as unknown as Array<{
          type: string;
          message?: string;
        }>;
        return events
          .filter((e) => e.type === "runtime_error")
          .map((e) => Number(e.message!.slice(1)))
          .sort((a, b) => a - b);
      },
      { timeout: 20_000 },
    )
    .toEqual(Array.from({ length: COUNT }, (_, i) => i)); // all of them, each once
});

/**
 * A worker that never loads. `new Worker()` does not throw for a missing file or for
 * a `worker-src` policy: the browser reports either as an `error` event later on. The
 * client must then deliver, aggregate and stop on the main thread, losing no event.
 */
for (const [reason, blocked] of [
  ["its file is missing", "file"],
  ["a worker-src policy blocks it", "csp"],
] as const) {
  test(`worker offload falls back to the main thread when ${reason}`, async ({ page, request }) => {
    await page.route("**/missing-worker.js", (route) =>
      route.fulfill({ status: 404, body: "not found" }),
    );
    // A script-free file the dev server really serves: Chromium does not let a page that
    // Playwright fulfills send beacons to a collector on localhost.
    await page.goto("/package.json");
    if (blocked === "csp") {
      await page.evaluate(() => {
        const policy = document.createElement("meta");
        policy.httpEquiv = "Content-Security-Policy";
        policy.content = "worker-src 'none'";
        document.head.append(policy);
      });
    }

    const result = await page.evaluate(
      async ([endpoint, projectId, missingFile]) => {
        const specifier = "/@id/@uptimizr/sdk-core";
        const { UptimizrClient } = (await import(specifier)) as typeof SdkCore;
        /** Resolves "hung" when `work` has not settled after 5 s. */
        const settles = (work: Promise<void>) =>
          Promise.race([
            work.then(() => "settled"),
            new Promise<string>((resolve) => setTimeout(() => resolve("hung"), 5000)),
          ]);
        const client = new UptimizrClient({
          projectId,
          endpoint,
          offload: "worker",
          flushIntervalMs: 0,
          ...(missingFile
            ? { createWorker: () => new Worker("/missing-worker.js", { type: "module" }) }
            : {}),
        });
        let sample = (_x: number): void => {};
        client.use({
          name: "test",
          start(ctx) {
            const ingest = ctx.createAggregation({});
            sample = (x) =>
              ingest({ channel: "camera", position: [x, 0, 0], direction: [0, 0, 1] });
            return { stop: () => {} };
          },
        });
        client.start();
        client.track("before");
        sample(1);
        const early = client.flush(); // in flight when the worker fails
        const inFlight = await settles(early);
        await new Promise((resolve) => setTimeout(resolve, 500)); // the other worker fails too
        sample(7);
        client.track("after");
        const flush = await settles(client.flush());
        client.track("last");
        const stop = await settles(client.stop());
        return { sessionId: client.sessionId, inFlight, flush, stop };
      },
      [COLLECTOR_URL, PROJECT_ID, blocked === "file"] as const,
    );
    expect(result).toMatchObject({ inFlight: "settled", flush: "settled", stop: "settled" });

    await waitForEventTypes(request, result.sessionId, ["session_end"]);
    const events = (await readSessionEvents(request, result.sessionId)) as unknown as Array<{
      type: string;
      name?: string;
    }>;
    expect(events.filter((e) => e.type === "custom").map((e) => e.name)).toEqual([
      "before",
      "after",
      "last",
    ]);
    expect(events.filter((e) => e.type === "camera_sample")).toHaveLength(2);
  });
}

/**
 * `start()` right after a `stop()` that nobody awaited, as in a component that remounts.
 * It used to be ignored while `stop()` waited for the aggregation worker.
 */
test("worker offload restarts right after stop() with an aggregating connector", async ({
  page,
  request,
}) => {
  await page.goto("/package.json");
  const sessionId = await page.evaluate(
    async ([endpoint, projectId]) => {
      const specifier = "/@id/@uptimizr/sdk-core";
      const { UptimizrClient } = (await import(specifier)) as typeof SdkCore;
      const client = new UptimizrClient({
        projectId,
        endpoint,
        offload: "worker",
        flushIntervalMs: 0,
      }).use({
        name: "aggregating",
        start(ctx) {
          const snapshot = ctx.createAggregation({});
          return { stop: () => snapshot({ channel: "hover", mesh: "crate", dwellMs: 900 }) };
        },
      });
      client.start();
      client.track("first");
      void client.flush();
      void client.stop();
      client.start();
      client.track("second");
      await client.stop();
      return client.sessionId;
    },
    [COLLECTOR_URL, PROJECT_ID] as const,
  );

  await expect
    .poll(async () => {
      const events = (await readSessionEvents(request, sessionId)) as unknown as Array<{
        type: string;
        name?: string;
      }>;
      return events
        .filter((e) => e.type !== "viewport_resize")
        .map((e) => e.name ?? e.type)
        .sort();
    })
    .toEqual([
      "first",
      "hover_dwell", // each run's last event comes back from its worker during stop()
      "hover_dwell",
      "second",
      "session_end",
      "session_end",
      "session_start",
      "session_start",
    ]);
});

/**
 * `stop()` while the worker is still sending, then a new `start()` on the same client.
 * The batch in flight used to be cut off, and the restarted client kept the stopped
 * worker, which sent nothing until the page closed.
 */
test("worker offload loses nothing to stop(), and delivers again after a restart", async ({
  page,
  request,
}) => {
  await page.goto("/package.json"); // script-free, and served from the playground's origin
  const sessionId = await page.evaluate(
    async ([endpoint, projectId]) => {
      const specifier = "/@id/@uptimizr/sdk-core";
      const { UptimizrClient } = (await import(specifier)) as typeof SdkCore;
      const client = new UptimizrClient({
        projectId,
        endpoint,
        offload: "worker",
        flushIntervalMs: 0,
      });
      client.start();
      client.track("first");
      void client.flush(); // still being sent when stop() is called
      await client.stop();
      client.start();
      client.track("second");
      await client.flush(); // no stop() and no page exit after this one
      return client.sessionId;
    },
    [COLLECTOR_URL, PROJECT_ID] as const,
  );

  await expect
    .poll(async () => {
      const events = (await readSessionEvents(request, sessionId)) as unknown as Array<{
        type: string;
        name?: string;
      }>;
      return events
        .filter((e) => e.type !== "viewport_resize")
        .map((e) => e.name ?? e.type)
        .sort();
    })
    .toEqual(["first", "second", "session_end", "session_start", "session_start"]);
});
