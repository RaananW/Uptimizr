import { afterEach, describe, expect, it, vi } from "vitest";

import { createBeaconTransport } from "../transport.js";
import type { CollectRequest } from "@uptimizr/schema";

// The default transport's contract: `true` when the batch needs no further
// attempt (delivered, or definitively rejected), `false` for transient failures
// the client should re-queue. A 400 re-sent forever would sit at the head of
// every later batch and block delivery until the queue evicts it.
const batch = { schemaVersion: 1, events: [] } as unknown as CollectRequest;

function stubFetch(status: number | Error): void {
  vi.stubGlobal("navigator", {}); // no sendBeacon → fetch path
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (status instanceof Error) throw status;
      return { ok: status >= 200 && status < 300, status } as Response;
    }),
  );
}

describe("createBeaconTransport", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resolves true on 2xx", async () => {
    stubFetch(202);
    await expect(createBeaconTransport("https://c.test").send(batch)).resolves.toBe(true);
  });

  it("treats a definitive 4xx as handled (not re-queued)", async () => {
    for (const status of [400, 401, 403, 413]) {
      stubFetch(status);
      await expect(createBeaconTransport("https://c.test").send(batch)).resolves.toBe(true);
    }
  });

  it("keeps transient failures retryable", async () => {
    for (const status of [408, 429, 500, 503]) {
      stubFetch(status);
      await expect(createBeaconTransport("https://c.test").send(batch)).resolves.toBe(false);
    }
    stubFetch(new Error("network down"));
    await expect(createBeaconTransport("https://c.test").send(batch)).resolves.toBe(false);
  });

  /** A page with `sendBeacon`, a scripted `fetch`, and page events the test can fire. */
  function stubPage({ beaconAccepts = true, keepalive = true } = {}) {
    const beacons: Blob[] = [];
    const sendBeacon = vi.fn((_url: string, body: Blob) => {
      if (beaconAccepts) beacons.push(body);
      return beaconAccepts;
    });
    vi.stubGlobal("navigator", { sendBeacon });
    if (!keepalive) vi.stubGlobal("Request", class {});

    const requests: Array<{
      init: RequestInit;
      answer(status: number): void;
      fail(): void;
    }> = [];
    const fetchFn = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason as Error));
          requests.push({
            init,
            answer: (status) => resolve({ ok: status < 300, status } as Response),
            fail: () => reject(new TypeError("Failed to fetch")),
          });
        }),
    );
    vi.stubGlobal("fetch", fetchFn);

    const page = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("document", doc);
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
    const leave = {
      pagehide: () => page.dispatchEvent(new Event("pagehide")),
      hidden: () => {
        doc.visibilityState = "hidden";
        doc.dispatchEvent(new Event("visibilitychange"));
      },
      visible: () => {
        doc.visibilityState = "visible";
        doc.dispatchEvent(new Event("visibilitychange"));
      },
    };
    return { sendBeacon, beacons, fetchFn, requests, leave };
  }

  const transport = createBeaconTransport("https://c.test");

  it("uses fetch with keepalive, not a beacon, while the page is open (#531)", async () => {
    const { sendBeacon, requests } = stubPage();
    const sent = transport.send(batch);
    expect(requests[0]!.init).toMatchObject({ method: "POST", keepalive: true });
    requests[0]!.answer(503); // a beacon would have hidden this
    await expect(sent).resolves.toBe(false);
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it("uses only sendBeacon on the page-exit flush, also when it is refused", async () => {
    const page = stubPage();
    await expect(transport.send(batch, { unload: true })).resolves.toBe(true);
    const refusing = stubPage({ beaconAccepts: false });
    await expect(transport.send(batch, { unload: true })).resolves.toBe(false);
    expect(page.fetchFn).not.toHaveBeenCalled();
    expect(refusing.fetchFn).not.toHaveBeenCalled();
  });

  it("falls back to sendBeacon where there is no fetch", async () => {
    const { sendBeacon } = stubPage();
    vi.stubGlobal("fetch", undefined);
    await expect(transport.send(batch)).resolves.toBe(true);
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    vi.stubGlobal("navigator", {});
    await expect(transport.send(batch)).resolves.toBe(false);
  });

  it("asks for keepalive by the size in bytes, not in characters", async () => {
    const { requests } = stubPage();
    const wide = { ...batch, meta: { pad: "\u4e16".repeat(30_000) } }; // 90 KB in UTF-8
    expect(JSON.stringify(wide).length).toBeLessThan(64_000);
    const sent = transport.send(wide);
    expect(requests[0]!.init.keepalive).toBe(false);
    requests[0]!.answer(200);
    await expect(sent).resolves.toBe(true);
  });

  it("tries again at once without keepalive when that is refused (#418)", async () => {
    const { requests } = stubPage();
    const sent = transport.send(batch);
    requests[0]!.fail();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.init).toMatchObject({ keepalive: false, body: requests[0]!.init.body });
    requests[1]!.answer(202);
    await expect(sent).resolves.toBe(true);
  });

  it("aborts at one time limit for both tries, and leaves no timer", async () => {
    vi.useFakeTimers();
    try {
      const { requests } = stubPage();
      let settled: boolean | undefined;
      void transport.send(batch).then((ok) => (settled = ok));
      await vi.advanceTimersByTimeAsync(20_000);
      requests[0]!.fail();
      await vi.advanceTimersByTimeAsync(24_999);
      expect(requests).toHaveLength(2);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(false);
      expect(requests[1]!.init.signal!.aborted).toBe(true);
      expect(requests).toHaveLength(2); // an aborted try is not repeated here
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("when the page goes away while a request is in flight", () => {
    it.each(["pagehide", "hidden"] as const)(
      "leaves a keepalive request to the browser on %s",
      async (exit) => {
        const { requests, leave, sendBeacon } = stubPage();
        const sent = transport.send(batch);
        leave[exit]();
        expect(sendBeacon).not.toHaveBeenCalled(); // it would arrive twice
        expect(requests[0]!.init.signal!.aborted).toBe(false);
        requests[0]!.answer(200);
        await expect(sent).resolves.toBe(true);
      },
    );

    it.each(["pagehide", "hidden"] as const)(
      "hands a request without keepalive to a beacon on %s, once",
      async (exit) => {
        for (const reason of ["quota used up", "unsupported"] as const) {
          const page = stubPage({ keepalive: reason !== "unsupported" });
          const sent = transport.send(batch);
          if (reason === "quota used up") {
            page.requests[0]!.fail();
            await vi.waitFor(() => expect(page.requests).toHaveLength(2));
          }
          page.leave[exit]();
          expect(page.beacons).toHaveLength(1); // inside the handler
          page.leave.pagehide();
          expect(page.beacons).toHaveLength(1);
          const last = page.requests.at(-1)!;
          expect(last.init.signal!.aborted).toBe(true);
          expect(await page.beacons[0]!.text()).toBe(last.init.body);
          await expect(sent).resolves.toBe(true); // not re-queued
        }
      },
    );

    it("keeps the request when the beacon is refused, and when the page comes back", async () => {
      const refusing = stubPage({ beaconAccepts: false, keepalive: false });
      const sent = transport.send(batch);
      refusing.leave.hidden();
      expect(refusing.requests[0]!.init.signal!.aborted).toBe(false);
      refusing.requests[0]!.answer(503);
      await expect(sent).resolves.toBe(false);

      const back = stubPage({ keepalive: false });
      const second = transport.send(batch);
      back.leave.visible();
      expect(back.sendBeacon).not.toHaveBeenCalled();
      back.requests[0]!.answer(200);
      await expect(second).resolves.toBe(true);
    });

    // Chromium rejects it around `pagehide`, and delivers it nevertheless. The rejection
    // can come first: it is a microtask between two of the page's `pagehide` listeners.
    it.each(["before", "after"] as const)(
      "does not take the end of the page for a failed keepalive request, rejected %s pagehide",
      async (order) => {
        const { requests, leave, sendBeacon } = stubPage();
        const sent = transport.send(batch);
        if (order === "after") leave.pagehide();
        requests[0]!.fail();
        for (let i = 0; i < 10; i++) await Promise.resolve();
        if (order === "before") leave.pagehide();
        await expect(sent).resolves.toBe(true);
        expect(requests).toHaveLength(1);
        expect(sendBeacon).not.toHaveBeenCalled();
      },
    );

    it("still reads the answer of a page that is kept and comes back", async () => {
      const { requests, leave } = stubPage();
      const sent = transport.send(batch);
      leave.pagehide();
      requests[0]!.answer(503);
      await expect(sent).resolves.toBe(false);
    });

    it("retries a keepalive request that fails while the page is only hidden", async () => {
      const { requests, leave } = stubPage();
      const sent = transport.send(batch);
      leave.hidden();
      requests[0]!.fail();
      await vi.waitFor(() => expect(requests).toHaveLength(2));
      requests[1]!.answer(200);
      await expect(sent).resolves.toBe(true);
    });

    it("listens only while a request is in flight", async () => {
      const { requests, leave, sendBeacon } = stubPage({ keepalive: false });
      const sent = transport.send(batch);
      requests[0]!.answer(200);
      await sent;
      leave.hidden();
      leave.pagehide();
      expect(sendBeacon).not.toHaveBeenCalled();
    });
  });
});
