# @uptimizr/sdk-core

> Uptimizr: analytics for 3D scenes on the web, like web analytics but for 3D applications.
>
> [Live demo](https://demo.uptimizr.com) · [Docs](https://www.uptimizr.com/docs/connectors/sdk-core/) · [GitHub](https://github.com/RaananW/Uptimizr)

The framework-agnostic Uptimizr capture runtime. It owns the **session**, an in-memory
**batching queue**, **flush scheduling**, and a cookieless **transport** — but knows nothing
about any specific 3D engine. Engine adapters (e.g. [`@uptimizr/babylon`](../sdk-babylon))
plug in as **collectors**.

Privacy by design: no cookies, no persistent client identifier. The `sessionId` lives only in
memory, and the server assigns the cookieless `visitorId` at ingestion time.

## Usage

```ts
import { UptimizrClient } from "@uptimizr/sdk-core";

const client = new UptimizrClient({
  projectId: "proj_123",
  endpoint: "https://collect.example.com",
});

client.start();
client.track("level_complete", { level: 3 });
// ... later, on teardown
await client.stop();
```

### Pausing capture

`client.pause()` stops recording without ending the session, for example while the app replays a
session or runs a cutscene, and `client.resume()` starts it again. `client.isPaused` tells which. Events
queued before the pause are sent. Nothing emitted during it is, and measurements under way (a hover, a
visibility window, a drag) are dropped. A `setScene()` during the pause shows up as one `scene_change`
on `resume()`, and a changed window size as one `viewport_resize`. `stop()` still sends `session_end`.

## Collectors (the extension point)

A **collector** is a capture plugin. Register one with `client.use()`; it receives a context for
emitting typed events and returns a handle for teardown. This is how new instrumentation is added
without modifying the core.

```ts
import type { Collector } from "@uptimizr/sdk-core";

const myCollector: Collector = {
  name: "my-collector",
  start(ctx) {
    const id = setInterval(() => ctx.emit({ type: "frame_perf", fps: 60 }), 1000);
    return { stop: () => clearInterval(id) };
  },
};

client.use(myCollector);
```

`client.pause()` stops a collector and `client.resume()` calls its `start(ctx)` again, with `ctx.resumed`
set, so keep per-run state inside `start`. If `start` creates something that has to outlive a pause,
return `pause()` next to `stop()`: the client calls it instead, and calls the function it returns on
resume.

Engine adapters are just collectors that translate engine events into `@uptimizr/schema`
events. See the `add-connector` skill.

A collector that records clicks from the DOM `click` event should use `createClickGuard()`: the
browser fires `click` after an orbit or pan drag too, and the guard reports a release more than
`CLICK_DRAG_THRESHOLD_PX` (10 CSS px, Babylon's `Scene.DragMovementThreshold`) from its press as a
drag. Call `guard.press(e)` on `pointerdown` and skip the click when `guard.isDrag(e)` is true.
Under Pointer Lock `isDrag` is always false: a crosshair click counts even if the mouse moved while
the button was held.

A collector that reports `camera_gesture` should also bracket the mouse wheel with
`createWheelGestureBracket()` (ADR 0060). Call `bracket.wheel()` from a capture-phase `wheel`
listener while no press is open, `bracket.flush()` on `pointerdown` and `bracket.cancel()` on stop.
It calls your `close(start, end, durationMs)` once a burst has paused for `WHEEL_GESTURE_IDLE_MS`
(200 ms); classify that pair with `magnifyOnly: true`.

## Configuration

| Option                       | Default       | Notes                                                     |
| ---------------------------- | ------------- | --------------------------------------------------------- |
| `projectId`                  | —             | Required. Public project identifier.                      |
| `endpoint`                   | —             | Required. Collector base URL.                             |
| `sdkVersion`                 | `SDK_VERSION` | Stamped on every event.                                   |
| `batchSize`                  | 20            | Flush when this many events are queued (once a second).   |
| `flushIntervalMs`            | 5000          | Periodic flush; `0` disables the timer.                   |
| `maxQueueSize`               | 1000          | Cap on retained events; samples are dropped first.        |
| `transport`                  | fetch/beacon  | Swap in a custom `Transport`.                             |
| `offload`                    | `"main"`      | `"worker"` runs serialization + dispatch in a Web Worker. |
| `createWorker`               | —             | Custom worker factory for `offload: "worker"`.            |
| `beforeSend`                 | —             | Inspect / modify / drop each event (filtering, privacy).  |
| `disabled`                   | false         | Collect nothing (e.g. honor Do-Not-Track).                |
| `captureLifecycle`           | true          | Capture resize, focus, and visibility timeline markers.   |
| `resizeDebounceMs`           | 250           | Debounce window for `viewport_resize` events.             |
| `captureErrors`              | false         | Opt-in JS error / unhandled rejection capture.            |
| `captureGraphicsDiagnostics` | false         | Opt-in GPU / engine diagnostic capture.                   |
| `captureShaderSource`        | false         | Include raw shader source in diagnostics when opted in.   |
| `debug`                      | false         | Console debug logs.                                       |

## Transport

While the page is open, the default transport sends each batch with `fetch` and settles it by the
response. A network error, a 5xx, 408 or 429, or no answer within 45 seconds means the batch is sent
again, so a short outage of the collector loses nothing that fits in the queue while the page stays open. Requests ask for
`keepalive`, so one in flight outlives the page. If the browser refuses that, because its quota is used up
or one event is bigger than it, the batch goes out without `keepalive`; when the page is then hidden or
closed before the answer, it is handed to `navigator.sendBeacon`.

The page-exit flush (`visibilitychange` → hidden, `pagehide`, `stop()`) uses only `sendBeacon`, once. A
batch the browser refuses there is re-queued.

**A batch can arrive twice**, when the collector stored it but its answer was lost or came too late. The
collector doesn't filter repeats. Every request carries `meta.batchId`, a random ID that is the same for
each attempt of the same events and different for any other set of events, so a server of your own can
recognise them. It is not a visitor or device ID: each batch gets a new one, kept in memory only.

**Behind a proxy**, every answer to the `POST` needs the CORS headers, errors included. The page can't read
one without them, so the batch is sent again and again and later events wait behind it. A cross-origin
`fetch` also sends no cookies, so the proxy must not ask for one. `debug: true` logs a hint after three
attempts in a row without a readable answer.

You can provide your own delivery with the `transport` option. `send(batch, options)` receives
`options.unload === true` on the page-exit flush, and `batch.meta.batchId` to pass on. It resolves `true`
when the batch needs no further attempt — delivered **or definitively rejected** (a 4xx other than
408/429; re-sending an invalid payload can never succeed and would block later flushes) — and `false`
only for transient failures (network error, 5xx, 408, 429), which the client re-queues. Batches go one at
a time, so give a request that never settles a time limit.

A flush sends the queue as batches of at most 1,000 events (`LIMITS.maxBatchEvents`) and about
60 KB of JSON, one at a time and in order, so each fits under the browser's quota for `sendBeacon` and
`keepalive` (64 KiB in Chromium). With `offload: "worker"` a request can hold
up to about 900 KB of JSON, which stays under the collector's default 1 MiB body limit; the worker
splits a larger batch itself and posts the parts in order. If a part fails, only that part and what
follows it are retried. A custom transport receives the same bounded batches. Only one flush runs at a time; a
`flush()` call made while one is running joins it. When a batch fails, it and everything after it
stay queued in order, and the client retries after 1 s, doubling up to 60 s, instead of on every
new event. Each wait is shortened by a random part of up to half, so that browsers that failed together
don't all come back together. The batch goes out again as it was, before anything queued later. The batch-size and interval triggers wait the backoff out; an explicit `flush()` still
tries at once, and the page-exit flush (`visibilitychange` → hidden, `pagehide`, `stop()`) ignores
the backoff and hands every batch to `sendBeacon` straight away.

## Registering scene regions

`registerRegions(sceneId, regions, options)` declares the named places inside a scene — the
authoring counterpart to a connector's `scanSceneProxy`. A region is a labelled world-space box
(`{ id, label, bounds: [minX,minY,minZ,maxX,maxY,maxZ], description? }`); once registered, any
spatial query can be drilled into it by name with `?region=<id>`, and summaries can answer "the
checkout counter" instead of a voxel centre.

```ts
import { registerRegions } from "@uptimizr/sdk-core";

await registerRegions(
  "lobby",
  [
    { id: "entrance", label: "Entrance", bounds: [-5, 0, -5, 5, 3, 0] },
    { id: "counter", label: "Checkout counter", bounds: [-1, 0, 1, 1, 2, 3] },
  ],
  { endpoint: "https://collect.example.com", apiKey: process.env.UPTIMIZR_API_KEY! },
);
```

The call **replaces** the scene's whole set (leaving a region out removes it; `[]` clears them)
and validates locally before sending, so a bad box fails with a precise message.

> **Security.** Unlike event capture — which is deliberately keyless — this is an authenticated
> write that sends a project API key as `x-api-key`, exactly like the scene-proxy upload. The
> key must hold the **`annotate`** capability — mint one with
> `uptimizr new-key <projectId> --capabilities annotate` (or `query,annotate` if the same key
> reads the regions back); a `query`-only key is refused with `403`. Never
> bake that key into a public production bundle: call `registerRegions` from a build/deploy
> script, a server-side route, an internal admin tool, or a developer-only path. It is a one-off
> authoring step, not a per-page-load call.

## Offloading work to a Web Worker

Capture (reading your 3D scene) always runs on the main thread, but the **processing** that
follows — serializing each batch and sending it over the network — does not have to. Set
`offload: "worker"` to move that steady-state work into a Web Worker, keeping it off the frame
loop:

```ts
const client = new UptimizrClient({
  projectId: "proj_123",
  endpoint: "https://collect.example.com",
  offload: "worker",
});
```

This is fully optional and safe by default:

- **Default is `"main"`** — identical to the behaviour without this option.
- **Never required for correctness.** If a worker cannot be created (no `Worker`, server-side
  rendering), or its file does not load (a wrong URL, a restrictive CSP), the client falls back to
  the main thread and keeps the events already in the queue. Performance and bone samples captured
  before the failure may be lost, and if it takes more than about 5 seconds to show, so may later
  visibility time and node movement.
- **`stop()` lets the workers finish.** It sends what is queued at once, then waits up to 3 seconds for
  a batch that is still being sent and for the last events of the connectors. Await it before you tear
  the page down. If the server has not answered a batch by then, its events are not sent again, because
  they may have arrived; only what was never posted still goes out. A connector's last events, such as
  an open hover, are lost if its worker has not answered by then. You can call `start()` at any time
  after `stop()`, without awaiting it. It opens new workers.
- **The final flush on page unload always runs on the main thread**, where `navigator.sendBeacon`
  is reliable. A batch the worker is sending at that moment ends with the page, and may not arrive.
- **Same delivery rules as the default transport.** The worker treats a 2xx or a definitive 4xx
  (other than 408/429) as done and re-queues only network errors, 5xx, 408, 429 and requests over the
  time limit, so a rejected batch never blocks later flushes. Its requests carry batch IDs too.
- **A custom `transport` takes precedence**: supplying one keeps delivery on the main thread
  (the worker cannot run your transport closure).

If your bundler does not understand the default
`new Worker(new URL("./offloadWorker.js", import.meta.url))` pattern, supply your own worker via
the `createWorker` option. If you host the worker file yourself, take it from the same SDK version as
the page and replace both when you upgrade: the messages between them can change in any release.

## Scripts

```bash
pnpm --filter @uptimizr/sdk-core build
pnpm --filter @uptimizr/sdk-core typecheck
pnpm --filter @uptimizr/sdk-core test
```

Licensed under [Apache-2.0](./LICENSE).
