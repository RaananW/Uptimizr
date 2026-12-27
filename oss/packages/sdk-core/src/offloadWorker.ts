import type { AnyEvent, CollectRequest } from "@uptimizr/schema";

import { createAggregator, type Aggregator } from "./aggregation/aggregator.js";
import { isCollectResponseHandled } from "./collectResponse.js";
import type { EventInput } from "./types.js";
import { utf8Length } from "./utf8.js";
import type {
  WorkerEventsMessage,
  WorkerInbound,
  WorkerProgressMessage,
  WorkerResultMessage,
  WorkerUnloadDoneMessage,
} from "./offloadProtocol.js";

/**
 * Dedicated-worker entry for the opt-in offload worker (ADR 0031 + follow-up #10).
 *
 * It runs the offload-eligible *processing* phase off the main thread in two
 * roles:
 *
 * 1. **Transport** (#93-99): serialize each finalized batch (`JSON.stringify` -
 *    the dominant cost) and POST it to the collector with `fetch`, in parts when
 *    it is too large for one request (#417), reporting the outcome back to the page.
 * 2. **Aggregation** (#10): host the engine-agnostic {@link Aggregator}, ingest
 *    raw plain-number snapshot DTOs, and post the finalized events back to the
 *    page (where the envelope, `beforeSend`, queue and the unload guarantee live).
 *
 * It holds no engine or DOM state and receives only plain data, so it never
 * touches the live 3D scene. The terminal unload flush is handled on the main
 * thread by the client, not here (ADR 0031 section 5).
 */

/** The slice of the dedicated-worker global scope this file uses. */
interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  fetch: typeof fetch;
}

// The build uses the DOM lib (not WebWorker), so narrow `self` structurally.
const scope = self as unknown as WorkerScope;

/**
 * Largest body the worker posts, in UTF-8 bytes. The page hands over batches bounded
 * by event count only, because measuring one means serializing it, which is the work
 * the worker takes off the main thread. So the byte bound is applied here (#417). It
 * sits under the collector's default 1 MiB body limit (`COLLECTOR_BODY_LIMIT`): a
 * larger body is answered `413`, a definitive rejection that drops the whole batch.
 */
const MAX_BODY_BYTES = 900_000;

/** Resolved collector URL, set by the `init` message before any batch arrives. */
let collectUrl = "";

/** Worker-resident aggregator, created on `aggInit`. Buffers events per ingest. */
let aggregator: Aggregator | undefined;
let eventBuffer: EventInput[] = [];

scope.addEventListener("message", (event) => {
  const message = event.data as WorkerInbound | undefined;
  if (!message) {
    return;
  }
  switch (message.type) {
    case "init":
      collectUrl = message.url;
      return;
    case "batch":
      void dispatch(message.id, message.batch);
      return;
    case "aggInit":
      aggregator = createAggregator({
        ...message.config,
        emit: (e) => eventBuffer.push(e),
      });
      return;
    case "snapshot": {
      if (!aggregator) return;
      eventBuffer = [];
      try {
        aggregator.ingest(message.snapshot);
      } catch (error) {
        // Uncaught, it would reach the page as an `error` event, which there means the
        // worker is gone. Drop the one snapshot; what it emitted before still goes out.
        console.error("[uptimizr] snapshot dropped", error);
      }
      if (eventBuffer.length > 0) {
        const out: WorkerEventsMessage = {
          type: "events",
          capturedAt: message.capturedAt,
          events: eventBuffer,
        };
        eventBuffer = [];
        scope.postMessage(out);
      }
      return;
    }
    case "flushUnload": {
      const done: WorkerUnloadDoneMessage = { type: "unloadDone", id: message.id };
      scope.postMessage(done);
      return;
    }
  }
});

/**
 * Serialize and POST one batch, then report the outcome back to the page. A batch
 * over {@link MAX_BODY_BYTES} goes out in parts, one at a time and in order. The
 * first part that must be retried ends the attempt, so what was handled is always
 * the start of the batch and the page re-queues only the rest.
 */
async function dispatch(id: number, batch: CollectRequest): Promise<void> {
  let handled = 0;
  // Announce each request before it is made, so that a page which stops waiting knows
  // which events may have arrived and which it can still send itself.
  const announce = (count: number): void => {
    const progress: WorkerProgressMessage = {
      type: "progress",
      id,
      handled,
      sent: handled + count,
    };
    scope.postMessage(progress);
  };
  try {
    if (collectUrl) {
      const body = JSON.stringify(batch);
      const bytes = utf8Length(body);
      if (bytes <= MAX_BODY_BYTES) {
        announce(batch.events.length);
        if (await post(body, bytes)) handled = batch.events.length;
      } else {
        for (const events of splitEvents(batch)) {
          const part = JSON.stringify({ ...batch, events });
          announce(events.length);
          if (!(await post(part, utf8Length(part)))) break;
          handled += events.length;
        }
      }
    }
  } catch {
    // Network or serialization failure: everything from `handled` on is retried.
  }
  const result: WorkerResultMessage = {
    type: "result",
    id,
    ok: handled === batch.events.length,
    handled,
  };
  scope.postMessage(result);
}

/** POST one serialized body; `false` when it must be retried. */
async function post(body: string, bytes: number): Promise<boolean> {
  const res = await scope.fetch(collectUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    // `keepalive` has a ~64 KB browser cap; only request it under the limit.
    keepalive: bytes < 64_000,
  });
  // Same rule as the main-thread transport: 2xx and definitive 4xx are
  // handled (a rejected batch must not re-queue), 5xx/408/429 retry.
  return isCollectResponseHandled(res);
}

/**
 * Split a batch's events, in order, into runs that each fit {@link MAX_BODY_BYTES}
 * once serialized. An event that is too large by itself gets a run of its own, so
 * it cannot take its neighbours down with it.
 */
function splitEvents(batch: CollectRequest): AnyEvent[][] {
  const envelope = utf8Length(JSON.stringify({ ...batch, events: [] }));
  const runs: AnyEvent[][] = [];
  let run: AnyEvent[] = [];
  let bytes = envelope;
  for (const event of batch.events) {
    // +1 for the comma that separates it from its neighbour in the array.
    const size = utf8Length(JSON.stringify(event)) + 1;
    if (run.length > 0 && bytes + size > MAX_BODY_BYTES) {
      runs.push(run);
      run = [];
      bytes = envelope;
    }
    run.push(event);
    bytes += size;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}
