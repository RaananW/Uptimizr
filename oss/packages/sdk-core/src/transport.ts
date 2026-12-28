import type { CollectRequest } from "@uptimizr/schema";
import type { Transport, TransportSendOptions } from "./types.js";
import { createCollectPost, type CollectPost } from "./collectPost.js";

/**
 * Default browser transport (ADR 0064).
 *
 * While the page is open a batch goes out with `fetch`, because only a response says
 * whether the collector took it: 5xx, 408, 429, a network error and a request that
 * takes too long are retried by the client. `keepalive` lets a request in flight
 * outlive the page. One that cannot is handed to `navigator.sendBeacon` when the page
 * is hidden or closed.
 *
 * The page-exit flush uses only `sendBeacon`, which the browser finishes after the page
 * is gone. When it refuses a body, usually because its quota (64 KiB in Chromium,
 * shared with the `keepalive` requests in flight) is used up, the batch is reported as
 * failed and re-queued.
 *
 * Where there is no `sendBeacon` (Node, some embedded web views) `fetch` does both, and
 * where there is no `fetch`, `sendBeacon` does.
 *
 * With `debug`, repeated attempts without a readable answer are logged to the console.
 */
export function createBeaconTransport(
  endpoint: string,
  { debug = false }: { debug?: boolean } = {},
): Transport {
  const url = endpoint.replace(/\/$/, "") + "/api/v1/collect";
  const post = createCollectPost(url, (...args) => fetch(...args), debug);

  return {
    async send(batch: CollectRequest, options?: TransportSendOptions): Promise<boolean> {
      const payload = JSON.stringify(batch);
      const canFetch = typeof (globalThis as { fetch?: unknown }).fetch === "function";
      if (hasBeacon() ? options?.unload || !canFetch : !canFetch) {
        return sendBeacon(url, payload);
      }
      return whilePageLives(post(payload), url, payload);
    },
  };
}

function hasBeacon(): boolean {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  return typeof nav?.sendBeacon === "function";
}

/** Whether the browser queued `payload` as a beacon. */
function sendBeacon(url: string, payload: string): boolean {
  return (
    hasBeacon() && navigator.sendBeacon(url, new Blob([payload], { type: "application/json" }))
  );
}

/**
 * Wait for the answer to a batch. If the page goes away before it, leave the request to the
 * browser, or give the batch to a beacon when the request would go with the page: in a
 * browser without `keepalive`, when its quota was used up, or after a time limit. The
 * collector may have the batch already and then stores it twice; both carry the same batch
 * ID. A body no beacon can carry stays with the request.
 */
async function whilePageLives(post: CollectPost, url: string, payload: string): Promise<boolean> {
  let handedOver = false;
  const onExit = (event: Event): void => {
    if (event.type === "visibilitychange" && document.visibilityState !== "hidden") return;
    if (handedOver) return;
    if (post.outlivesPage()) {
      if (event.type === "pagehide") post.leaveToBrowser();
      return;
    }
    handedOver = sendBeacon(url, payload);
    if (handedOver) post.abort();
  };
  const page = typeof document === "undefined" ? undefined : document;
  page?.addEventListener("visibilitychange", onExit);
  if (page) addEventListener("pagehide", onExit);
  try {
    return (await post.handled) || handedOver;
  } finally {
    page?.removeEventListener("visibilitychange", onExit);
    if (page) removeEventListener("pagehide", onExit);
  }
}
