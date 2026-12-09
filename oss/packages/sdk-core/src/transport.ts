import type { CollectRequest } from "@uptimizr/schema";
import type { Transport, TransportSendOptions } from "./types.js";
import { isCollectResponseHandled } from "./collectResponse.js";

/**
 * Default browser transport.
 *
 * Prefers `navigator.sendBeacon` so in-flight batches survive page unload, and
 * falls back to `fetch` with `keepalive` (and finally a plain `fetch`) in
 * environments where beacon is unavailable (including Node for tests).
 *
 * `sendBeacon` returns `false` when the browser will not queue the body, usually
 * because the keepalive quota (64 KiB in Chromium, shared by the beacons in
 * flight) is used up. In steady state the batch then goes out with a plain
 * `fetch`, which has no quota and is settled by its response status (#418). The
 * page-exit flush stays beacon-only: a plain request may not outlive the page, so
 * a refused batch is reported as failed and re-queued (ADR 0006).
 */
export function createBeaconTransport(endpoint: string): Transport {
  const url = endpoint.replace(/\/$/, "") + "/api/v1/collect";

  return {
    async send(batch: CollectRequest, options?: TransportSendOptions): Promise<boolean> {
      const payload = JSON.stringify(batch);

      const nav = (globalThis as { navigator?: Navigator }).navigator;
      if (nav && typeof nav.sendBeacon === "function") {
        const blob = new Blob([payload], { type: "application/json" });
        if (nav.sendBeacon(url, blob)) return true;
        if (options?.unload) return false;
        // Refused in steady state: send it with a plain fetch instead.
        return post(url, payload, false);
      }

      return post(url, payload, payload.length < 64_000);
    },
  };
}

/** POST a serialized batch and classify the outcome; `false` when it must be retried. */
async function post(url: string, payload: string, keepalive: boolean): Promise<boolean> {
  const fetchFn = (globalThis as { fetch?: typeof fetch }).fetch;
  if (typeof fetchFn !== "function") {
    return false;
  }
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
      keepalive,
    });
    // 2xx and definitive 4xx are handled; 5xx, 408 and 429 are retryable.
    return isCollectResponseHandled(res);
  } catch {
    return false;
  }
}
