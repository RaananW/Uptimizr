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
