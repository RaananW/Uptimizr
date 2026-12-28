# ADR 0064: Batches are sent with fetch while the page is open

- **Status:** Accepted
- **Date:** 2026-12-28
- **Deciders:** Project owner, engineering

## Context

The default transport preferred `navigator.sendBeacon` for every batch, not only for the last one. A
beacon reports that the browser queued it, never how the collector answered. When the collector or its
store was briefly unavailable, the SDK counted the batch as delivered and the events were lost (issue #531). The retry with backoff from #402 existed, but never ran for these batches.

[ADR 0031](./0031-optional-worker-offload.md) and
[ADR 0032](./0032-live-sessions-and-realtime-presence.md) describe steady-state sending by beacon. The
offload worker already used `fetch`, because a worker has no `sendBeacon`.

Forces:

- A `fetch` can be cut off when the page closes; a beacon is not.
- `keepalive` lets a `fetch` outlive the page, but the browser has a quota for it (64 KiB in Chromium,
  shared by all such requests and beacons of the page).
- Once a failed batch is sent again, one that was stored but whose answer was lost is stored twice.
- An ID for a batch must not become an ID for a visitor ([ADR 0003](./0003-privacy-model.md)).

## Decision

This amends ADR 0031 (point 5) and ADR 0032 (context) for steady-state sending, and refines the drop
order of [ADR 0054](./0054-paced-batch-flush-and-drop-order.md).

1. **While the page is open, a batch goes out with `fetch` and is settled by the response.** 2xx and a
   definitive 4xx are done. 5xx, 408, 429 and a network error are retried. The main thread and the
   worker share the code of one attempt.
2. **Requests under 64,000 bytes ask for `keepalive`.** A refused quota looks like any network error, so a
   `keepalive` request that fails is repeated at once without it. The repeat waits for one task, see
   point 4.
3. **The page-exit flush uses only `sendBeacon`**, as before.
4. **A batch in flight when the page goes away:**
   - With `keepalive`, it is left to the browser. It is not sent by beacon too, because that would store
     it twice nearly every time. Chromium rejects the page's `fetch` around `pagehide`, while the page
     still runs, and delivers the request nevertheless. So after `pagehide` a network error counts as
     handled. The rejection can come before the SDK's own `pagehide` listener, which is why point 2 waits
     for one task: in a page that is closing, that task runs after the listener or not at all.
   - Without `keepalive`, on `pagehide` and on `visibilitychange: hidden`, the batch is handed to a
     beacon and the request is aborted. If the beacon is refused, the request goes on. `hidden` counts
     because it can be the last event a page on a phone gets.
   - Between the two tries of point 2, a request refused for its quota cannot be told from one that Chromium
     rejected but delivers. If `pagehide` comes in that one task, the batch counts as handled although nothing
     was sent. We accept that rare loss, because the other answer stores a batch twice on many page exits.
   - A request that fails after `stop()` gets one last attempt by beacon. `stop()` does not wait for it.
5. **An attempt is aborted after 45 seconds** and counts as failed. Batches go one at a time, so one that
   hangs holds up the rest. The limit is far above a slow but working collector, because giving up early
   causes duplicates, and low enough that the queue (1,000 events) can bridge it in most scenes.
   After that, attempts go out without `keepalive` until one is answered, whatever the answer. Chromium
   keeps the connection of a `keepalive` request that the page aborts, and opens only six to a host over
   HTTP/1.1. Six attempts that hang would use them all, and nothing would reach a collector that answers
   again. The connection of a request without `keepalive` is closed, so at most the first one stays open.
   Point 4 covers these requests when the page goes away: they are handed to a beacon. The worker follows the
   same rule, although Chromium closes the connections of its aborted requests either way. A browser without
   `AbortController` has no time limit.
6. **Retries are spread by jitter:** each wait is between half of its backoff step and all of it.
7. **Every request carries a batch ID in `meta.batchId`.** The rule is that the same ID always means the
   same events:
   - When events first go into a batch, that run of events gets a random token. The ID is the token, the
     position of the first event in the run, and the number of events.
   - A re-queued run is not mixed with other events, so the next attempt is the same batch with the same ID.
   - A run that has to be cut differently (a worker batch that leaves by beacon, or the parts of an
     oversized one) gives each piece its own ID by the same formula. A piece that is sent again keeps it.
   - If the queue dropped events from the front or the end of the run, what is left keeps the token, and the
     position and count tell it apart. If events are missing from the middle, it gets a new token.
   - Under pressure the queue drops samples that were never sent before samples of a re-queued run.
     Otherwise a long outage would change the one batch the collector may already have.

   The token is made for one batch, kept in memory, and never reused, so IDs don't link batches, let alone
   visits. Consumers should treat the ID as opaque.

The collector does not use the ID yet. Recognising repeats is a decision of its own.

## Consequences

### Positive

- A 30-second outage loses no click and no custom event while the page stays open. The browser test
  (`examples/playground/e2e/delivery-retry.spec.ts`) checks this for the main thread and the worker.
- A definitive answer is visible to the client in every mode.
- What a request does when its page goes away was checked in real browsers, with the CORS preflight still
  unanswered at that moment, both for leaving the page and for closing the tab:

  | Sent from                      | Chromium 161 | Firefox 162 | WebKit 27.2 |
  | ------------------------------ | ------------ | ----------- | ----------- |
  | Page, `sendBeacon`             | Delivered    | Delivered   | Delivered   |
  | Page, `fetch` with `keepalive` | Delivered    | Delivered   | Delivered   |
  | Page, `fetch` without it       | Lost         | Lost        | Lost        |
  | Worker, `fetch` with it        | Lost         | Delivered   | Delivered   |
  | Worker, `fetch` without it     | Lost         | Lost        | Lost        |

### Negative / trade-offs

- **Duplicates are possible** when an answer is lost or comes after the time limit. In the browser test
  the collector dies between storing a batch and answering it, and exactly that batch is stored twice.
- **It covers short interruptions only.** The queue is bounded, and what is still queued when the visitor
  leaves goes out by beacon, once.
- **A batch the worker is sending when the page closes can be lost:** always in Chromium, elsewhere when it
  is too large for `keepalive`. That was so before, and this record does not change it.
- An attempt that fails on the network costs two requests, because a used-up quota cannot be told from
  an unreachable collector.
- **An answer the page may not read counts as a network error.** If a proxy leaves the CORS headers out of its
  answer to the POST, the batch is retried without end: it is stored again and again if the proxy passed it on,
  and later events wait behind it. A beacon ignored the answer. The SDK does not drop a batch after a number of
  network errors, because that would lose events in a real outage. With `debug` it names CORS as a possible
  cause after three such attempts in a row.
- A cross-origin `fetch` sends no cookies, while a beacon always does. The collector needs none. A proxy in
  front of it that asks for a cookie now refuses steady-state batches.
- `await client.flush()` now waits for the collector's answer, up to the time limit.

## Alternatives considered

- **Beacons, and a health check** to hold batches back during an outage: it still loses every batch sent
  before the check notices.
- **Always sending the batch in flight by beacon too when the page closes:** loses nothing, but stores the
  batch twice on many page exits.
- **`stop()` waits for the request on the main thread:** not needed, since the request outlives the page,
  and it would hold up the host for a collector that hangs.
- **An ID made from the session ID and a counter:** simpler, but it puts the session ID in a second place
  that `beforeSend` cannot see or redact.
- **A new ID whenever a retry picks up new events:** a retry nearly always would, so the ID would hardly ever
  recognise a repeat.
- **A hash of the events as the ID:** needs no bookkeeping, but two equal small batches would look like a
  repeat, and one of them would be lost.
