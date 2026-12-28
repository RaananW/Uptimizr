import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import type * as SdkCore from "@uptimizr/sdk-core";

import { DELIVERY_API_KEY, DELIVERY_PROJECT_ID } from "./constants.js";
import { readSessionEvents } from "./helpers/capture.js";
import { startUnreliableCollector } from "./helpers/unreliableCollector.js";

/**
 * Delivery while the collector fails or the page goes away (issue #531, ADR 0064), with
 * the SDK's own transport. The playground's scenes use a custom one, so these run the
 * client on a script-free page of the playground's origin.
 */
type Offload = "main" | "worker";
interface TestWindow {
  client: SdkCore.UptimizrClient;
  /** Clicks and custom events emitted so far. */
  emitted: number;
  emitting: ReturnType<typeof setInterval>;
}

type Collector = Awaited<ReturnType<typeof startUnreliableCollector>>;

const collectors: Collector[] = [];
async function newCollector(): Promise<Collector> {
  const collector = await startUnreliableCollector();
  collectors.push(collector);
  return collector;
}
test.afterEach(async () => {
  await Promise.all(collectors.splice(0).map((collector) => collector.close()));
});

/** Start a client on `page`; resolves with its session ID once `session_start` is stored. */
async function startClient(
  page: Page,
  collector: Collector,
  offload: Offload = "main",
  flushIntervalMs = 0,
): Promise<string> {
  await page.goto("/package.json");
  return page.evaluate(
    async ([endpoint, projectId, offload, flushIntervalMs]) => {
      const specifier = "/@id/@uptimizr/sdk-core";
      const { UptimizrClient } = (await import(specifier)) as typeof SdkCore;
      const client = new UptimizrClient({
        projectId,
        endpoint,
        offload,
        flushIntervalMs,
        captureLifecycle: false,
        debug: true,
      });
      (window as unknown as TestWindow).client = client;
      client.start();
      await client.flush();
      return client.sessionId;
    },
    [collector.url, DELIVERY_PROJECT_ID, offload, flushIntervalMs] as const,
  );
}

/** How often each click (`click 3`) and custom event (`e3`) of the session is stored. */
async function storedCounts(request: APIRequestContext, sessionId: string) {
  const counts = new Map<string, number>();
  const events = await readSessionEvents(request, sessionId, DELIVERY_API_KEY);
  for (const event of events as unknown as Array<{
    type: string;
    name?: string;
    hitMesh?: string;
  }>) {
    const key = event.type === "pointer_click" ? event.hitMesh : (event.name ?? event.type);
    counts.set(key!, (counts.get(key!) ?? 0) + 1);
  }
  return counts;
}

/**
 * Emit clicks, custom events and samples through a 30-second outage, and check what is
 * stored in the end. Resolves with a summary that counts the duplicates.
 */
async function surviveOutage(
  page: Page,
  request: APIRequestContext,
  offload: Offload,
): Promise<string> {
  const collector = await newCollector();
  const sessionId = await startClient(page, collector, offload, 1000);
  await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    w.emitted = 0;
    w.emitting = setInterval(() => {
      const n = w.emitted++;
      w.client.track(`e${n}`);
      w.client.emit({ type: "pointer_click", screen: [0.5, 0.5], hitMesh: `click ${n}` });
      // Enough samples to overflow the queue during the outage: they give way first.
      for (let i = 0; i < 4; i++) {
        w.client.emit({ type: "camera_sample", position: [n, i, 0], direction: [0, 0, 1] });
      }
    }, 100);
  });
  await page.waitForTimeout(1500);

  // The collector dies after it stored a batch and before it answered: the worst case.
  await collector.loseAnswer();
  const [lost] = collector.batches.slice(-1);
  await collector.unreachable();
  await page.waitForTimeout(15_000);
  await collector.unavailable(); // back up, but its store is not
  await page.waitForTimeout(15_000);
  collector.recover();

  const emitted = await page.evaluate(() => {
    const w = window as unknown as TestWindow;
    clearInterval(w.emitting);
    return w.emitted;
  });
  expect(emitted).toBeGreaterThan(250);
  const expected = Array.from({ length: emitted }, (_, n) => [`click ${n}`, `e${n}`]).flat();
  let counts = new Map<string, number>();
  // Nothing is called to help: the retry comes from the client's own backoff.
  await expect
    .poll(
      async () => {
        counts = await storedCounts(request, sessionId);
        return expected.filter((name) => !counts.has(name));
      },
      { timeout: 45_000, intervals: [1000] },
    )
    .toEqual([]);

  // Duplicates: exactly the batch whose answer was lost, and its ID gives it away.
  const stored = collector.batches.filter((b) => b.stored);
  const repeats = stored.filter((b, i) => stored.findIndex((a) => a.batchId === b.batchId) < i);
  expect(repeats).toEqual([lost]);
  let duplicates = 0;
  for (const count of counts.values()) expect(count).toBeGreaterThan(0);
  for (const name of expected) duplicates += counts.get(name)! - 1;
  expect(duplicates).toBeGreaterThan(0);
  expect(duplicates).toBeLessThanOrEqual(lost!.events);
  const summary =
    `[${offload}] ${expected.length} clicks and custom events, 0 lost, ${duplicates} stored twice ` +
    `(1 of ${stored.length} stored batches, ${lost!.events} events)`;
  return summary;
}

// Both at once, on a page and a collector each: the outage takes its 30 seconds.
test("a 30-second outage loses no click and no custom event", async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(120_000);
  const summaries = await Promise.all([
    surviveOutage(page, request, "main"),
    surviveOutage(await context.newPage(), request, "worker"),
  ]);
  for (const description of summaries) {
    test.info().annotations.push({ type: "delivery", description });
    console.log(description);
  }
});

/**
 * Have `times` attempts reach a collector that never answers, and let the time limit end
 * each. The page's clock is faked, because the limit is 45 seconds. Every attempt has one
 * more custom event queued (`hung 0`, …).
 */
async function timeOut(page: Page, collector: Collector, times: number): Promise<void> {
  collector.hang();
  for (let n = 0; n < times; n++) {
    const flushed = page.evaluate((n) => {
      const { client } = window as unknown as TestWindow;
      client.track(`hung ${n}`);
      return client.flush();
    }, n);
    await expect.poll(() => collector.unanswered(), { intervals: [20] }).toBeGreaterThan(n);
    await page.clock.fastForward(45_000);
    await flushed;
  }
  collector.recover();
}

test("requests that never settle do not use up the browser's connections", async ({
  page,
  request,
}) => {
  await page.clock.install();
  const collector = await newCollector();
  const sessionId = await startClient(page, collector);
  // As many as the connections Chromium opens to one host.
  await timeOut(page, collector, 6);
  await page.evaluate(() => void (window as unknown as TestWindow).client.flush());
  await expect
    .poll(async () => Object.fromEntries(await storedCounts(request, sessionId)))
    .toMatchObject({ "hung 0": 1, "hung 5": 1 });
  // Chromium keeps the connection of an aborted `keepalive` request. Only the first had it.
  await expect.poll(() => collector.hangingConnections()).toBeLessThanOrEqual(1);
});

for (const exit of [
  "closing the tab",
  "leaving the page",
  "closing the tab after a time limit",
] as const) {
  test(`a batch in flight survives ${exit}`, async ({ page, request }) => {
    const collector = await newCollector();
    const timedOut = exit === "closing the tab after a time limit";
    if (timedOut) await page.clock.install();
    const sessionId = await startClient(page, collector);
    if (timedOut) await timeOut(page, collector, 1); // the next request has no `keepalive`
    const inFlight = collector.holdPreflights();
    await page.evaluate(() => {
      const { client } = window as unknown as TestWindow;
      client.track("in flight");
      void client.flush();
    });
    await inFlight; // the browser has asked for permission; the batch itself is not sent
    expect(collector.batches).toHaveLength(1);
    if (exit === "leaving the page") await page.goto("about:blank");
    else await page.close();
    collector.releasePreflights();

    await expect
      .poll(async () => Object.fromEntries(await storedCounts(request, sessionId)))
      .toEqual({
        session_start: 1,
        ...(timedOut ? { "hung 0": 1 } : {}),
        "in flight": 1,
        session_end: 1,
      }); // each once
  });
}

test("a used-up keepalive quota does not delay a batch (#418)", async ({ page }) => {
  const collector = await newCollector();
  const logged: string[] = [];
  page.on("console", (message) => logged.push(message.text()));
  await startClient(page, collector);
  const refused = await page.evaluate(async (url) => {
    // The page's own traffic counts too, for as long as it is unanswered.
    const post = (body: string) => fetch(`${url}/never`, { method: "POST", keepalive: true, body });
    void post("x".repeat(65_000));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const { client } = window as unknown as TestWindow;
    client.track("batch", { pad: "x".repeat(1000) });
    await client.flush();
    // The quota really was used up: the same size is refused now.
    return post("x".repeat(1000)).then(String, String);
  }, collector.url);
  expect(refused).toContain("TypeError");
  expect(collector.batches).toHaveLength(2);
  // It was the first attempt that got through, not a retry after the backoff.
  expect(logged.filter((text) => text.includes("flush failed"))).toEqual([]);
});
