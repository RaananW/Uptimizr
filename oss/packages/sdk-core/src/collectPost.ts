import { isCollectResponseHandled } from "./collectResponse.js";
import { utf8Length } from "./utf8.js";

/**
 * One delivery attempt of a serialized batch with `fetch`, shared by the main-thread
 * transport ([`transport.ts`](./transport.ts)) and the offload worker
 * ([`offloadWorker.ts`](./offloadWorker.ts)), so that both paths ask for `keepalive`,
 * give up, and settle by the same rules (ADR 0064).
 *
 * The worker bundle includes this module and everything it imports: keep it small.
 */

/**
 * How long an attempt may take before it is aborted and counted as failed. Batches go
 * one at a time, so without a limit one request that never settles stops delivery. It
 * is far above what a slow but working collector needs, because a batch given up on may
 * have been stored already, and is then stored twice.
 */
export const REQUEST_TIME_LIMIT_MS = 45_000;

/**
 * Ask for `keepalive` under this body size, in UTF-8 bytes. The quota is 64 KiB for
 * all the requests in flight together.
 */
const KEEPALIVE_MAX_BYTES = 64_000;

export interface CollectPost {
  /** `true` when the batch needs no further attempt, `false` when it must be retried. */
  readonly handled: Promise<boolean>;
  /** Whether the browser finishes the request now on the network if the page goes away. */
  outlivesPage(): boolean;
  /**
   * The page is going away and the browser finishes the request, so a network error
   * counts as handled: Chromium rejects every `fetch` of a page it leaves while the page
   * still handles `pagehide`, also one it goes on to deliver.
   */
  leaveToBrowser(): void;
  /** Give up now; {@link handled} resolves `false`. */
  abort(): void;
}

/** Start one attempt to POST `body` to the collector, with the `fetch` of this thread. */
export function postCollect(url: string, body: string, fetchFn: typeof fetch): CollectPost {
  const controller = new AbortController();
  let outlivesPage = false;
  let left = false;

  const request = async (keepalive: boolean): Promise<boolean> => {
    // A browser without `keepalive` ignores the option, and drops the request with the page.
    outlivesPage = keepalive && typeof Request === "function" && "keepalive" in Request.prototype;
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive,
      signal: controller.signal,
    });
    return isCollectResponseHandled(res);
  };

  const attempt = async (): Promise<boolean> => {
    const timer = setTimeout(() => controller.abort(), REQUEST_TIME_LIMIT_MS);
    try {
      if (utf8Length(body) < KEEPALIVE_MAX_BYTES) {
        try {
          return await request(true);
        } catch {
          // Other requests may have used up the `keepalive` quota (#418). The browser
          // reports that like any network error, so try at once without it. One task
          // later, because it also looks like this when the page is closing: that task
          // never runs then, or `pagehide` has been handled by the time it does.
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (left) return true;
          if (controller.signal.aborted) return false;
        }
      }
      return await request(false);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    handled: attempt(),
    outlivesPage: () => outlivesPage,
    leaveToBrowser: () => {
      left = true;
    },
    abort: () => controller.abort(),
  };
}
