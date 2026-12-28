import type { AnyEvent, CollectRequest } from "@uptimizr/schema";

import { createAggregator, type Aggregator } from "./aggregation/aggregator.js";
import { partBatchId } from "./batchId.js";
import { createCollectPost } from "./collectPost.js";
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

/**
 * Bytes reserved for a part's envelope. A constant, not its measured size, so that what
 * is left of a batch is cut in the same places next time and its parts keep their IDs.
 */
const PART_ENVELOPE_BYTES = 1000;

/** Sends one body, set by the `init` message before any batch arrives. */
let postCollect: ReturnType<typeof createCollectPost> | undefined;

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
      postCollect = createCollectPost(message.url, scope.fetch, message.debug);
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
          scene: message.scene,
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
    if (postCollect) {
      const body = JSON.stringify(batch);
      const bytes = utf8Length(body);
      if (bytes <= MAX_BODY_BYTES) {
        announce(batch.events.length);
        if (await postCollect(body).handled) handled = batch.events.length;
      } else {
        for (const events of splitEvents(batch)) {
          const part = JSON.stringify({ ...batch, events, ...partMeta(batch, handled, events) });
          announce(events.length);
          if (!(await postCollect(part).handled)) break;
          handled += events.length;
        }
      }
    }
  } catch {
    // Serialization failure: everything from `handled` on is retried.
  }
  const result: WorkerResultMessage = {
    type: "result",
    id,
    ok: handled === batch.events.length,
    handled,
  };
  scope.postMessage(result);
}

/** A part is a batch to the collector, so it carries an ID of its own (ADR 0064). */
function partMeta(
  { meta }: CollectRequest,
  offset: number,
  events: AnyEvent[],
): Pick<CollectRequest, "meta"> {
  const id = meta?.batchId;
  return typeof id === "string"
    ? { meta: { ...meta, batchId: partBatchId(id, offset, events.length) } }
    : {};
}

/**
 * Split a batch's events, in order, into runs that each fit {@link MAX_BODY_BYTES}
 * once serialized. An event that is too large by itself gets a run of its own, so
 * it cannot take its neighbours down with it.
 */
function splitEvents(batch: CollectRequest): AnyEvent[][] {
  const runs: AnyEvent[][] = [];
  let run: AnyEvent[] = [];
  let bytes = PART_ENVELOPE_BYTES;
  for (const event of batch.events) {
    // +1 for the comma that separates it from its neighbour in the array.
    const size = utf8Length(JSON.stringify(event)) + 1;
    if (run.length > 0 && bytes + size > MAX_BODY_BYTES) {
      runs.push(run);
      run = [];
      bytes = PART_ENVELOPE_BYTES;
    }
    run.push(event);
    bytes += size;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}
