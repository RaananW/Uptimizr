---
title: sdk-core (advanced)
description: Build an UptimizrClient directly for custom transports, beforeSend hooks, and multiple collectors.
lastUpdated: 2026-12-28
---

`trackScene` is the one-call path. When you need finer control — a custom transport, a `beforeSend`
hook to inspect/modify/drop events, or registering multiple collectors on one session — build the
[`UptimizrClient`](https://github.com/RaananW/Uptimizr/tree/main/oss/packages/sdk-core) yourself and
attach a connector's collector with `client.use(...)`.

## Example (Babylon)

```ts
import { UptimizrClient } from "@uptimizr/sdk-core";
import { babylonCollector, readDeviceCaps, readSceneMeta } from "@uptimizr/babylon";

const client = new UptimizrClient({
  projectId: "your-project-id",
  endpoint: "https://collect.example.com",
  // Inspect, modify, or drop each event before it is queued. Return null to drop.
  beforeSend: (event) => (event.type === "pointer_move" ? null : event),
});

client.use(babylonCollector({ scene }));
client.start({ device: readDeviceCaps(scene), scene: readSceneMeta(scene) });

// Same API as the trackScene return value:
client.track("add_to_cart", { sku: "ABC-123" });
client.setScene("level-2");
await client.stop("manual");
```

## Client configuration

| Option                       | Default        | Effect                                                                        |
| ---------------------------- | -------------- | ----------------------------------------------------------------------------- |
| `projectId`                  | —              | Your project id (required).                                                   |
| `endpoint`                   | —              | Collector base URL (required).                                                |
| `batchSize`                  | `20`           | Events queued before an early flush (at most one early flush a second).       |
| `flushIntervalMs`            | `5000`         | Max time between flushes (`0` disables the timer).                            |
| `maxQueueSize`               | `1000`         | Events retained while offline. Past it, the oldest samples are dropped first. |
| `beforeSend`                 | —              | Per-event hook; return `null` to drop. Runs after the envelope is filled in.  |
| `transport`                  | fetch / beacon | Custom transport object: `{ send(batch) }`. Resolve `false` to re-queue.      |
| `offload`                    | `main`         | Run aggregation + batching on the main thread or an opt-in worker.            |
| `createWorker`               | —              | Construct the offload worker yourself. Only consulted with `offload: worker`. |
| `captureLifecycle`           | `true`         | Emit `viewport_resize` / `focus_change` / `visibility_change`.                |
| `resizeDebounceMs`           | `250`          | Debounce window for `viewport_resize`.                                        |
| `captureErrors`              | `false`        | Opt-in `runtime_error` capture; not auto-redacted.                            |
| `captureGraphicsDiagnostics` | `false`        | Opt-in `graphics_diagnostic` capture; not auto-redacted.                      |
| `captureShaderSource`        | `false`        | Include raw shader source in shader-compile diagnostics.                      |
| `sdkVersion`                 | package value  | Override the reported SDK version.                                            |
| `disabled`                   | `false`        | Collect nothing (e.g. honor Do-Not-Track).                                    |
| `debug`                      | `false`        | Console debug logs.                                                           |

`trackScene` passes only `projectId`, `endpoint`, `flushIntervalMs`, `transport`, `disabled` and
`debug` to the client, so the other options in this table are set by building the client yourself.

`beforeSend` runs on every event after the envelope is filled in; use it to redact fields or sample
a noisy channel. It is **not** exposed through `trackScene` — reach for the custom-client path when
you need it.

A hand-built client only sends what you give `start()`. `trackScene` also fills in `graphics` and
`connector`; pass them yourself to keep them (`readGraphics(scene)` and `readConnector(scene)` on
the Babylon connector).

## Client API

| Member                      | What it does                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------- |
| `sessionId`, `config`       | The in-memory session id and the resolved configuration.                                           |
| `use(collector)`            | Register a capture plugin. After `start`, it starts immediately.                                   |
| `start(meta?)`              | Emit `session_start`, schedule flushing, start collectors.                                         |
| `track(name, props?)`       | Emit a `custom` event.                                                                             |
| `trackInput(action, opts?)` | Emit an `input_action`.                                                                            |
| `reportCapabilityChange(c)` | Emit a `capability_change`.                                                                        |
| `setScene(sceneId)`         | Switch the active scene; emits `scene_change`.                                                     |
| `emit(event)`               | Queue any schema event, minus the envelope. A no-op before `start`, while paused or when disabled. |
| `flush(opts?)`              | Send queued events now. `{ unload: true }` keeps the send on the main thread.                      |
| `pause()`, `resume()`       | [Stop and restart capture](/docs/guides/sessions/#pause-and-resume) in one session.                |
| `isPaused`                  | Whether capture is paused.                                                                         |
| `stop(reason?)`             | Emit `session_end`, flush, and tear down collectors and timers.                                    |
| `setPositionProvider(fn)`   | Supply the camera position stamped on errors and diagnostics.                                      |
| `now()`                     | Current timestamp in epoch ms.                                                                     |

`emit` is how an app reports an event no connector captures for it, such as `asset_load`:

```ts
client.emit({ type: "asset_load", name: "hero.glb", loadMs: 842 });
```

`flush` sends the queue in batches of at most 1,000 events and about 60 KB of JSON, one at a time
and in order, so each fits under the browser's quota for `sendBeacon` and `keepalive` requests. With
`offload: "worker"` the bound is about 900 KB, which stays under the collector's default
1 MiB body limit; see [worker offload](#worker-offload-opt-in). Only one flush runs at a
time; a call made while one is running joins it. When a batch fails, it stays queued in order and
the client retries after 1 s, doubling up to 60 s, instead of on every new event. Each wait is
shortened by a random part of up to half, so that browsers that failed together don't all come back
together. The batch goes out again as it was, before anything queued later. Calling `flush()`
yourself still tries at once, and the page-exit flush ignores the backoff. A custom `transport`
receives the same bounded batches; its `send(batch, options)` gets `options.unload === true` on the
page-exit flush.

### Delivery

While the page is open, the default transport sends each batch with `fetch` and settles it by the
response. A network error, a 5xx, 408 or 429, or no answer within 45 seconds means the batch is sent
again, so a short outage of the collector or its store loses nothing that fits in the queue while the page stays open
(`maxQueueSize`).

- **When the page closes,** what is queued goes out with `sendBeacon`, once. Requests ask for
  `keepalive`, so the browser finishes one that is in flight. If it refuses `keepalive`, because its
  quota is used up or one event is bigger than it, the batch goes out without; when the page is then
  hidden or closed before the answer, the batch is handed to `sendBeacon`.
- **A batch can arrive twice,** when the collector stored it but its answer was lost or came too late.
  The collector doesn't filter repeats. Every request carries `meta.batchId`, a random ID that is the
  same for each attempt of the same events and different for any other set of events, so a server of
  your own can recognise them. It is not a visitor or device ID: each batch gets a new one, kept in
  memory only.
- **In a custom `transport`,** pass `batch.meta` on with the events. Batches go one at a time, so give a
  request that never settles a time limit, and resolve `false` to have the batch sent again.

## Custom collectors

A `Collector` is the extension point every connector is built on: a `name` plus a `start(ctx)` that
returns a handle with `stop()`. `ctx` is a `CollectorContext` carrying `config`, `sessionId`,
`emit`, `track`, `trackInput`, `reportCapabilityChange`, `setScene`, `setPositionProvider`,
`createAggregation` and `now`.

```ts
import type { Collector } from "@uptimizr/sdk-core";

const heartbeat: Collector = {
  name: "heartbeat",
  start(ctx) {
    const timer = setInterval(() => ctx.track("heartbeat"), 30_000);
    return { stop: () => clearInterval(timer) };
  },
};

client.use(heartbeat);
```

`client.pause()` stops a collector and `client.resume()` calls its `start(ctx)` again, so nothing it was
measuring carries over. Keep per-run state inside `start`, and check `ctx.resumed` before emitting
something that belongs in a session once. If `start` creates an object the rest of the app holds on to,
return a `pause` method next to `stop`. The client then calls it instead of restarting the collector,
and calls the function it returns on resume.

A collector that records clicks from the DOM `click` event should drop the click that ends a
camera drag, because the browser fires `click` after any press and release on the same element.
`createClickGuard()` applies the rule the built-in connectors use (a release more than
`CLICK_DRAG_THRESHOLD_PX`, 10 CSS px, from its press is a drag). Under Pointer Lock every click
passes: the click is aimed with the crosshair, and moving the mouse while the button is held is
looking around, not a drag:

```ts
import { createClickGuard } from "@uptimizr/sdk-core";

const guard = createClickGuard(); // or createClickGuard(thresholdPx)
canvas.addEventListener("pointerdown", (e) => guard.press(e));
canvas.addEventListener("click", (e) => {
  if (guard.isDrag(e)) return; // an orbit/pan drag, not a click
  ctx.emit({ type: "pointer_click", screen: [0.5, 0.5] });
});
```

A collector that calls code of the app, such as a raycast passed as an option, should keep its event when that
code throws. `createPickGuard()` does this the way the built-in connectors do. `run` returns what the pick
returned, or `PICK_FAILED` when it threw. That is not the same as a miss: what is under the pointer is
unknown. The first failure of each guard is logged as a console warning, so make one per `start`:

```ts
import { createPickGuard, PICK_FAILED } from "@uptimizr/sdk-core";

const guard = createPickGuard();
canvas.addEventListener("click", (e) => {
  const hit = guard.run(() => raycast(e)); // your option, returning { name } or undefined
  const hitMesh = hit === PICK_FAILED ? undefined : hit?.name;
  ctx.emit({ type: "pointer_click", screen: [0.5, 0.5], ...(hitMesh ? { hitMesh } : {}) });
});
```

## Worker offload (opt-in)

`offload: "worker"` moves the SDK's **processing** phase off the render thread into a same-origin
module worker; `offload: "main"` (the default) keeps everything synchronous and is byte-for-byte
identical. Worker mode is purely a performance valve — correctness never depends on it, and it
falls back to the main thread where workers are unavailable (older embeds, SSR, tests) or the worker
file does not load (a wrong URL, a `worker-src` policy). Events already in the queue are kept;
performance and bone samples captured before the failure may be lost, and if it takes more than about
5 seconds to show, so may later visibility time and node movement.

`stop()` sends what is queued at once, then waits up to 3 seconds for the workers: for a batch that is
still being sent, and for the last events of the connectors. Await it before you tear the page down. If
the server has not answered a batch by then, its events are not sent again, because they may have
arrived; only what was never posted still goes out. A connector's last events, such as an open hover,
are lost if its worker has not answered by then. You can call `start()` at any time after `stop()`,
without awaiting it. It opens new workers.

If you host the worker file yourself and pass it through `createWorker`, take it from the same SDK
version as the page and replace both when you upgrade: the messages between them can change in any
release.

What moves to the worker when enabled:

- **Per-frame aggregation** — frame-time percentiles (p95/p99 + long-frame counts), node/bone
  matrix→position/quaternion/scale decomposition, mesh-visibility bucketing, transform idle-diffing,
  and camera-gesture classification. Connectors read live engine state into plain-number snapshots
  on the main thread (the only place engine state is reachable) and hand them to the aggregator,
  which finalizes the events in the worker.
- **Serialization + steady-state dispatch** — `JSON.stringify` and the `fetch` for ordinary batches,
  by the same [delivery rules](#delivery) as on the main thread: a
  2xx or a definitive 4xx (other than 408/429) is done, while a network error, 5xx, 408, 429 or a
  request over the time limit is re-queued for the next flush. A batch over about 900 KB is split in the worker and posted in parts,
  in order. If a part fails, only that part and what follows it are re-queued.

What always stays on the main thread: reading engine state (frustum tests, bounds, gaze rays, FPS,
pointer/keyboard observers) and the **terminal unload flush** on stop/`pagehide`, whose `sendBeacon`
reliability requires the page context. A batch the worker is sending when the page closes ends with the
page, and may not arrive. No new data is collected and the wire contract
(`@uptimizr/schema`) is unchanged — worker mode is an execution-location choice only. See
[ADR 0031](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0031-optional-worker-offload.md)
and [ADR 0044](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0044-connector-aggregation-offload.md).

## Anonymized users (opt-in)

`user` is opt-in and Uptimizr never derives it — you pass it explicitly and own the anonymization.
`user.id` MUST be pseudonymous or hashed (never an email, username, or raw account id); omit it to
stay fully anonymous. `user.traits` is an open map of non-identifying values for segmentation.

```ts
import { createHash } from "node:crypto"; // server-side, or hash before it reaches the client

const hashedUserId = createHash("sha256").update(`${rawUserId}:${dailySalt}`).digest("hex");

trackScene(scene, {
  projectId,
  endpoint,
  user: { id: hashedUserId, traits: { plan: "pro", locale: "en-US" } },
});
```
