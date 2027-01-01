# Integration & API reference

How to **track** a 3D scene, **replay** a captured session, and **query** the
collected analytics. This is the consumer-facing reference; for design rationale
see the [ADRs](./adr), and for package-level detail see each package README.

Two packages matter for integration, and they are deliberately separate:

| Package                                                        | Role                                                                                | Where it runs              |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------------------- |
| [`@uptimizr/babylon`](../oss/packages/sdk-babylon/README.md)   | **Collector** — reads a Babylon.js scene, writes events                             | every visitor (production) |
| [`@uptimizr/three`](../oss/packages/sdk-three/README.md)       | **Collector** — reads a three.js scene, writes events                               | every visitor (production) |
| [`@uptimizr/web-export`](../oss/packages/web-export/README.md) | **Foundation** — JS-only tier + versioned bridge for Unity/Godot/Unreal web exports | every visitor (production) |
| [`@uptimizr/replay`](../oss/packages/replay/README.md)         | **Replay** — reads events, re-drives the scene, emits nothing                       | the developer (dev/debug)  |

The collector is intentionally tiny so it can ship to every visitor. Replay is an
optional developer tool you run in your own environment; it never emits analytics
(ADR 0006), so it is not bundled into the collector.

The examples below use the Babylon connector; the three.js connector mirrors the
same API (`trackScene` + options) — see its
[README](../oss/packages/sdk-three/README.md) for the few three-specific
arguments (`camera`, `renderer`). `renderer` takes a `WebGLRenderer` or a
`WebGPURenderer` without a cast (the structural `ThreeRenderer` type).

> **Web-export engines (Unity, Godot, Unreal).** Engines that compile to WebAssembly
> and render into a `<canvas>` have no live JS scene to read, so they don't use
> `trackScene`. They share the [`@uptimizr/web-export`](../oss/packages/web-export/README.md)
> foundation and capture in **two tiers**: a **JS-only tier** (pointer heatmaps, FPS,
> JS errors — no engine code) that is live from `trackUnity` / `trackGodot` /
> `trackUnreal`, and a **bridged tier** (camera pose, world-space picks, replay) driven
> by a thin engine-side **copy-in shim** that pushes world-space samples over a
> versioned bridge. The engine is **not** an npm peer dependency. Each engine package
> ships the shim as a copy-in asset — e.g. `@uptimizr/godot` includes a `JavaScriptBridge`
> autoload (`bridge/UptimizrGodot.gd` / `.cs`) you register in **Project Settings →
> Autoload**. See the
> [web-export connector docs](https://www.uptimizr.com/docs/connectors/web-export/) for the
> bridge contract and per-engine native frames. The Godot bridged tier is **verified**
> by an automated headless Godot 4 Web export driven by Playwright in CI; the reference
> integration is [`examples/godot-web-export`](../examples/godot-web-export/README.md)
> (`pnpm godot:fetch && pnpm godot:export && pnpm test:e2e:godot`).
>
> **Unreal is alpha / best-effort** (ADR 0045 / #112): Epic has no official UE5 HTML5/WASM target
> (deprecated after UE 4.24) and Pixel Streaming is server-side, so the bridged tier targets
> the Emscripten-based, client-side web exports that do exist — the community UE4.24–4.27
> HTML5 forks and the experimental UE5.1–5.4 WASM+WebGPU toolchain (Wonder Interactive /
> SimplyStream). Its `EM_JS` / `cwrap` shim ships in
> [`@uptimizr/unreal`'s `bridge/`](../oss/packages/unreal/bridge/README.md) **unverified** (no
> buildable target to test against); the JS-only tier works on any web export regardless.

---

## 1. Track

### Option A — npm (your own build)

```bash
npm install @uptimizr/babylon
# @babylonjs/core is a peer dependency — the connector reads your Babylon instance.
```

```ts
import { trackScene } from "@uptimizr/babylon";

const client = trackScene(scene, {
  projectId: "your-project-id",
  endpoint: "https://collect.example.com",
  meta: { sceneId: "product-configurator" },
});

// On teardown:
await client.stop("manual");
```

`trackScene` returns the [`UptimizrClient`](../oss/packages/sdk-core/README.md),
so you can read `client.sessionId`, emit custom events, or `stop()` on unmount.

### Option B — `<script>` tag (no build step)

For environments where you can't run a bundler (e.g. the Babylon Playground), use
the global IIFE build, which exposes `window.Uptimizr`. Injecting a `<script>`
through the DOM also sidesteps any TypeScript/`import` rewriting on the host page.

```js
const s = document.createElement("script");
s.src = "https://cdn.jsdelivr.net/npm/@uptimizr/babylon/dist/uptimizr-babylon.global.js";
s.onload = () => {
  Uptimizr.trackScene(scene, {
    projectId: "your-project-id",
    endpoint: "https://collect.example.com",
    meta: { sceneId: "playground" },
  });
};
document.head.appendChild(s);
```

> `pnpm playground` prints this snippet pre-filled with a local project id and a
> tunnel/localhost endpoint. See [run-local-stack](../.github/skills/run-local-stack/SKILL.md).

With a bundler, none of this applies: install from npm and your bundler connects Uptimizr to your
engine. Without one, pick by how the page loads code. Neither option includes the engine.

- **A module page** (three.js, Babylon Lite): import the ESM bundle (`uptimizr-three.js`,
  `uptimizr-babylon-lite.js`, `uptimizr-playcanvas.js`) and map the engine with an import map.
  Nothing goes on `window`.
- **A classic page** (PlayCanvas, A-Frame): load the global bundle. It finds the engine on the global
  the engine's own script sets (`window.pc`, or `window.THREE` / `AFRAME.THREE`) when first used, so
  script order doesn't matter, except that the A-Frame bundle must load after `aframe.min.js`. If the
  global is missing, `trackScene` throws an error saying what to do.

See [Install via CDN](../oss/apps/docs/src/content/docs/connectors/cdn.mdx) for the recipes.

### Web-export engines (Unity / Godot / Unreal)

Engines that compile to **WebAssembly** and render into a `<canvas>` (Unity WebGL,
Godot Web, Unreal HTML5) have no live JS scene to read, so they don't use `trackScene`.
They share the [`@uptimizr/web-export`](../oss/packages/web-export/README.md) foundation
and capture in **two tiers**:

- **JS-only tier (no engine code).** `trackUnity` / `trackGodot` / `trackUnreal` start a
  client and capture pointer move/click heatmaps, FPS / long frames, and JS errors
  straight from the `<canvas>` DOM — immediately, with nothing added to the engine.
- **Bridged tier (a thin copy-in shim).** Camera pose, world-space picks, scene proxy,
  and replay need the engine to push its own world-space samples over a small versioned
  bridge. You copy a shim into the engine project; the engine is **not** an npm peer
  dependency.

```ts
import { trackUnity } from "@uptimizr/unity";

const { client, bridge } = trackUnity({
  projectId: "your-project-id",
  endpoint: "https://collect.example.com",
  canvas: () => document.querySelector("#unity-canvas"),
});

// later, on teardown
await client.stop("manual");
```

`trackUnity` registers the JS-only collector, starts the session with Unity's connector
provenance, and exposes the engine `bridge` on `window.__uptimizr_unity__` for the shim
to find.

**Unity bridged setup.** The shim is two copy-in files shipped in the package's
[`bridge/`](../oss/packages/unity/bridge) folder:

1. Copy `Uptimizr.jslib` to `Assets/Plugins/WebGL/Uptimizr.jslib` (Unity compiles
   `.jslib` files under `Plugins/WebGL` into the WebGL build).
2. Copy `UptimizrUnityBridge.cs` under `Assets/` and add the `UptimizrUnityBridge`
   component to a GameObject. It samples the active `Camera` pose, raycast picks (the hit
   GameObject's name + world point), and FPS each interval and pushes them over the
   bridge. It defaults to `Camera.main`.
3. Ensure `trackUnity(...)` runs on the host page **before** the export starts.

The bridged tier is **preview** until verified against a local build: the `.jslib` shim
is sanity-tested under `node:vm` on every `pnpm test`, and the sample Unity project in
[`examples/unity-web-export/`](../examples/unity-web-export) turns full verification into
a single **WebGL build** (Compression Format: Disabled) that
`examples/playground/e2e/unity-export.spec.ts` serves and drives; the spec skips when no
build is present.

Unity's native world frame is **left-handed, y-up, meters** — already Uptimizr's
canonical wire frame — so world-space payloads need no axis conversion; the connector
records the native frame as `connector.coordinateSystem` on `session_start`. The shim
does **no** coordinate math and sends only poses, FPS, and developer-named objects (no
invented IDs, no raw input text — ADR 0003). Godot (negate Z) and Unreal (z-up rebase +
cm→m scale) follow the same two-tier model with their own native frames; see the
[web-export connector docs](https://www.uptimizr.com/docs/connectors/web-export/).

### Native games and other engines (your own client)

There is no SDK for native builds (ADR 0045 leaves them out of scope). The
[ingestion endpoint](#ingestion) takes JSON over HTTP, though, so a native game can send events with
a client of its own. [Write your own client](https://www.uptimizr.com/docs/connectors/write-your-own-client/)
covers the minimum events, delivery, coordinate conversion, privacy and what works differently, and
[`examples/godot-native-client`](../examples/godot-native-client/README.md) is a working native Godot 4
sample.

### Custom events

Beyond the built-in channels, record your own domain events. Custom events are
discrete and always captured at 100% — they are never rate-limited.

```ts
client.track("add_to_cart", { sku: "ABC-123", price: 49 });
```

A `name` is at most 128 characters, and `props` holds at most 64 entries of `string`
(≤ 1024 characters), `number`, `boolean` or `null`.

### Input actions (keyboard, gamepad, …)

Mouse and touch are captured automatically as pointer events. Discrete **input
actions** from other devices — keyboard shortcuts, gamepad buttons, XR controller
buttons — are recorded as `input_action` events (ADR 0023). Each carries a
semantic `action` label (what the input _did_) plus the originating `source` and
the raw `code`/`button` token, so the timeline reflects non-pointer input the same
way it reflects clicks.

Emit one explicitly whenever you handle a binding:

```ts
// In your own keydown / gamepad handler:
client.trackInput("next-camera", { source: "keyboard", code: "KeyN", pressed: true });
client.trackInput("jump", { source: "gamepad", button: 0 });
```

`source` defaults to `"keyboard"`. `input_action` events are discrete and always
captured at 100%.

The Babylon, three.js, and PlayCanvas connectors can capture bound keys for you via
an **allowlist** — pass `keyBindings` mapping a physical `KeyboardEvent.code` to an
action label. Only the listed keys are recorded (privacy-first, ADR 0003); arbitrary
typing is never captured, and auto-repeat is suppressed:

```ts
trackScene(scene, {
  projectId: "your-project-id",
  endpoint: "https://collect.example.com",
  keyBindings: { KeyW: "move-forward", KeyS: "move-back", Space: "jump" },
});
```

> three.js / PlayCanvas (and react-three-fiber via `@uptimizr/r3f`) pass the same
> `keyBindings` option. three has no keyboard observable, so those connectors listen
> on `window` — handy for pointer-lock / FPS scenes where the canvas rarely holds
> focus. The default playground bindings cover **WASD + arrow keys** plus the demo's
> own camera-cycle / jump keys.

### Capability changes (fallbacks & recovery)

Rendering capability isn't constant across your user base: some visitors run on
WebGPU, others fall back to WebGL2; weaker devices auto-downgrade quality or LOD; a
lost GPU device may be re-initialised at a different capability. These transitions
otherwise look like unexplained noise in the aggregate perf/heatmap metrics.

Engines decide their backend at init and expose no reliable runtime hook, so the
connectors do **not** auto-capture this — report it from your app with
`reportCapabilityChange` whenever you perform a fallback or recovery (#49):

```ts
// e.g. after Babylon's WebGPU engine init fails and you fall back:
client.reportCapabilityChange({ kind: "graphics-backend", from: "webgpu", to: "webgl2" });
// or a runtime quality/LOD auto-downgrade:
client.reportCapabilityChange({ kind: "quality", from: "high", to: "low", reason: "low-fps" });
// or a completed XR tracking-degradation episode (#155, ADR 0048):
client.reportCapabilityChange({
  kind: "tracking",
  from: "hand",
  to: "lost",
  reason: "signal-lost",
  source: "hand",
  handedness: "left",
  durationMs: 1200,
});
```

`kind` is one of `graphics-backend` / `quality` / `device-recovery` / `tracking` /
`feature` / `other`; `from` / `to` / `reason` are optional, low-cardinality,
app-defined tokens (never raw device strings or PII, ADR 0003). The `tracking` kind
also carries the input `source` / `handedness` that degraded and an optional
`durationMs` (the completed degraded-episode length — one event per episode, emitted
on recovery), which powers the tracking-quality timeline (`GET /api/v1/xr/tracking`).
The Babylon connector reports coarse tracking loss/recovery automatically when a hand
or controller drops out of the input registry mid-session (toggle with the XR
capture option `tracking`, default on). This pairs with the raw `context_lost`
/ `context_restored` events — it's the higher-level "what we ran as" signal. Read
the rollup from `GET /api/v1/capabilities`.

### Changing scenes / levels (`setScene`)

A single session can span multiple scenes, areas, or levels — you do **not** stop
and restart tracking when the visitor moves between them. Keeping one session
intact preserves the ordered, replay-complete timeline; starting a new session
instead would fragment the visit and break replay continuity.

Set the **initial** scene/area id with `meta.sceneId`, then call
`client.setScene(id)` each time the active scene/area changes (ADR 0010):

```ts
const client = trackScene(scene, {
  projectId: "your-project-id",
  endpoint: "https://collect.example.com",
  meta: { sceneId: "level-1" }, // initial scene/area
});

// Later, when the next level loads:
client.setScene("level-2");
```

`setScene`:

- emits an ordered `scene_change` marker (a discrete event, always captured at
  100%) so replay records the transition, and
- **stamps the new `sceneId` on every subsequent event** until the next call.

The declarative `@uptimizr/aframe` component takes the initial id as the `sceneId`
attribute (`<a-scene uptimizr="…; sceneId: level-1">`). The component has no runtime
scene switch, so a programmatic host imports `trackScene` from `@uptimizr/three`.

It is a no-op when the id is unchanged, and invalid ids are ignored (logged when
`debug` is on). You may call it **before** the session starts — the id is then
applied to `session_start` instead of emitting a marker. The same call works in
the `<script>`-tag form, since `Uptimizr.trackScene(...)` also returns the
client.

Per-scene analytics then come from the optional `scene` query param on the heatmap
and most mesh endpoints (see [§4](#4-http-api)) — e.g. `?scene=level-2` to view a single
level. `/api/v1/meshes/top` and `/api/v1/perf` take no `scene` and ignore one; use
`/api/v1/meshes/sources` and `/api/v1/perf/by-scene` for those questions.

### Session lifecycle (automatic end & `stop`)

The session **starts** automatically when you call `trackScene` (it invokes
`client.start()` for you). It also **ends** automatically:

- When the tab is closed or navigated away (`pagehide`), the client emits
  `session_end` (reason `"hidden"`) and flushes what is queued via
  `navigator.sendBeacon`. The browser finishes a request already in flight.
- When the tab is merely backgrounded (`visibilitychange` → hidden), queued events
  are flushed immediately but the session stays open.

For normal page exits you don't have to do anything. Call `client.stop(reason)`
to end a session **explicitly** — e.g. when a single-page app unmounts the 3D view
without a page navigation:

```ts
await client.stop("manual");
```

`reason` is one of `"manual"` | `"hidden"` | `"unload"` | `"timeout"` (default
`"manual"`) and is recorded on `session_end` alongside `durationMs`. After `stop`
the client emits nothing further; call `trackScene` again to begin a new session.

### Pausing capture (`pause` / `resume`)

The client keeps recording whoever moves the camera. If your app takes over, to replay a recorded
session in the same scene or to run a cutscene, pause capture so that isn't recorded as the
visitor's own movement:

```ts
client.pause();
await playCutscene();
client.resume();
```

While paused (`client.isPaused` is `true`):

- Nothing is recorded, including `track()` calls and errors, and nothing is kept to send later. Events
  queued before the pause are still sent.
- Measurements that were under way, such as a hover or a drag, are dropped rather than finished with
  the paused time included.
- `setScene()` takes effect, and `resume()` emits one `scene_change` if the scene is then a different
  one. A changed window size is reported the same way, as one `viewport_resize`.
- The session stays open, and the paused time counts towards its `durationMs`. `stop()` and closing
  the tab still send `session_end`.

One `resume()` ends the pause, however many times `pause()` was called. Pausing before
`client.start()` sends `session_start` and holds everything else until `resume()`.

`trackScene` returns the client in both the npm and the `<script>`-tag form, `trackUnity` /
`trackGodot` / `trackUnreal` return it as `client` (their bridge stays valid while paused, and what it
pushes is ignored), and `useUptimizr()` in `@uptimizr/r3f` returns a ref to it. The declarative
`@uptimizr/aframe` component doesn't expose it, so a host that needs to pause imports `trackScene`
from `@uptimizr/three`.

Connectors stop sampling for the duration of a pause and start afresh on `resume()`. So does a custom
collector; see
[custom collectors](../oss/packages/sdk-core/README.md#collectors-the-extension-point).

### Delivery and retries

A flush sends the queue as one or more batches, one at a time and in order. Each
batch holds at most 1,000 events (`LIMITS.maxBatchEvents`) and about 60 KB of
JSON, so it fits under the browser's quota for `sendBeacon` and `keepalive` requests
(64 KiB in Chromium). With `offload: "worker"` the worker
sends up to about 900 KB of JSON per request, under the collector's default 1 MiB body
limit (`COLLECTOR_BODY_LIMIT`). It splits a larger batch itself, off the main thread,
and posts the parts in order. If a part fails, only that part and what follows it are
retried; the parts already accepted are not sent again. A custom `transport` receives the same bounded batches;
its `send(batch, options)` gets `options.unload === true` on the page-exit flush.

If the worker cannot be created, or its file does not load (a wrong URL, a `worker-src`
policy), the client moves the work to the main thread and keeps the events already in the
queue. Performance and bone samples captured before the failure may be lost, and if it takes more
than about 5 seconds to show, so may later visibility time and node movement. A worker file
you host yourself and pass through `createWorker` must come from the same SDK version as
the page.

`stop()` sends what is queued at once, then waits up to 3 seconds for the workers: for a batch
that is still being sent, and for the last events of the connectors. Await it before you tear the
page down. If the server has not answered a batch by then, its events are not sent again, because
they may have arrived; only what was never posted still goes out. A connector's last events, such
as an open hover, are lost if its worker has not answered by then. You can call `start()` at any
time after `stop()`, without awaiting it. It opens new workers.

While the page is open, the default transport sends each batch with `fetch` and settles it
by the response: a network error, a 5xx, 408 or 429, or no answer within 45 seconds means it
is sent again. So a short outage of the collector or its store loses nothing that fits in the
queue while the page stays open. Requests ask for `keepalive`, so one in flight outlives the page. If the browser refuses
that (the quota is used up, or one event is bigger than it), the batch goes out without it at
once; when the page is then hidden or closed before the answer, the batch is handed to
`sendBeacon`. The page-exit flush uses only `sendBeacon`, once, and nothing reports how the
collector answered it. With `offload: "worker"`, a batch the worker is sending when the page
closes ends with the page, and may not arrive (ADR 0064).

A batch can arrive twice, when the collector stored it but its answer was lost or came after
the time limit. The collector doesn't filter repeats. Every request carries `meta.batchId`, a
random ID that is the same for each attempt of the same events and different for any other set
of events, so a server of your own can recognise them. It is not a visitor or device ID: each
batch gets a new one, kept in memory only.

Only one flush runs at a time; a `flush()` call made while one is running joins it.
The batch-size trigger starts at most one flush a second, and each flush sends everything
queued. A scene that emits hundreds of events a second (an animated character's
`node_transform` samples, say) then sends about one request per 60 KB of data rather than one
per round trip, and stays under the collector's ingest rate limit.
When a batch fails, it and everything queued after it stay queued in order, and the
client retries after 1 s, then 2 s, 4 s and so on up to 60 s, rather than on every
new event. Each wait is shortened by a random part of up to half, so that browsers that
failed together don't all come back together. The failed batch goes out again as it was,
before anything queued later. The batch-size and interval triggers wait the backoff out; calling
`client.flush()` yourself still tries at once. The page-exit flush
(`visibilitychange` → hidden, `pagehide`, `stop()`) ignores the backoff and hands
every batch to `sendBeacon` straight away. If the queue passes `maxQueueSize`
during an outage, events are dropped: the oldest samples (`camera_sample`,
`pointer_move`, `frame_perf`, `node_transform`, `resource_sample`) first, and the oldest other
events only once no sample is left, so clicks, picks and custom events outlast an outage
(ADR 0054). Samples of a batch that is waiting to be sent again go after the ones that were
never sent.

### Browser & engine lifecycle events

So the timeline reflects everything happening around the scene — not just camera
and pointer activity — the SDK also records these discrete lifecycle events
(privacy-safe: dimensions, booleans, and enum states only):

| Event                 | Source                     | When                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `viewport_resize`     | `sdk-core`                 | Window resized (debounced) + once at session start.                                                                                                                                                                                                                                                                                                                                                      |
| `focus_change`        | `sdk-core`                 | Window gained/lost focus (`{ focused }`).                                                                                                                                                                                                                                                                                                                                                                |
| `visibility_change`   | `sdk-core`                 | Tab shown/hidden (`{ state: "visible" \| "hidden" }`).                                                                                                                                                                                                                                                                                                                                                   |
| `context_lost`        | Babylon, three, PlayCanvas | Engine lost its GPU context (rendering suspended).                                                                                                                                                                                                                                                                                                                                                       |
| `context_restored`    | Babylon, three, PlayCanvas | Engine recovered its GPU context.                                                                                                                                                                                                                                                                                                                                                                        |
| `compile_stall`       | `@uptimizr/babylon`        | Main-thread shader/pipeline compilation hitch (`durationMs`, `phase`).                                                                                                                                                                                                                                                                                                                                   |
| `capability_change`   | _app-reported_             | Fallback/recovery transition (`kind`, `from`, `to`, `reason`) — e.g. WebGPU→WebGL2, or an XR `tracking` degradation (`source`, `handedness`, `durationMs`; #155).                                                                                                                                                                                                                                        |
| `runtime_error`       | `sdk-core`                 | Uncaught JS error / unhandled promise rejection (opt-in). Optional best-effort `position` (camera pose when it fired) powers the spatial error heatmap (#154).                                                                                                                                                                                                                                           |
| `graphics_diagnostic` | engine connector           | Opt-in GPU-health signal — today: WebGPU `device.lost` (`category: device-lost`), `uncapturederror` rollup (`validation`/`out-of-memory`), and context-creation failure (`category: context-loss`, `fatal`). Babylon + three; WebGL device-loss no-op. Optional best-effort `position` powers the spatial error heatmap (#154).                                                                          |
| `ar_placement`        | `@uptimizr/babylon`        | AR object-placement settle (#156, ADR 0048): emitted **once per placement settle** (not per frame) for retail "view in your room" AR. Carries `mesh`, final world `position`, coarse `surface` (`floor`/`wall`/`table`/`ceiling`/`unknown`), `attempts` (re-placements), `timeToPlaceMs`, `scale` (1 = authored real-world size), and `final`. App-driven via `babylonArPlacementCollector` (see below). |

The generic browser events are captured by `sdk-core` and controlled by
`captureLifecycle` (default `true`); `viewport_resize` is debounced by
`resizeDebounceMs` (default `250`). Both are `UptimizrClient` options. The engine
context-loss events are captured by the Babylon, three.js and PlayCanvas connectors
and controlled by `capture.contextLoss` (default `true`).
Shader/pipeline `compile_stall` events (#42) are captured by the Babylon connector
and controlled by `capture.compileStall` (default `true`) — they time Babylon's
main-thread shader-compilation span, the #1 source of first-interaction hitches.
The three.js connector has no equivalent engine hook, so `compile_stall` is
Babylon-only.

`capability_change` events (#49) are **app-reported**, not auto-captured: engines
pick their backend at init and expose no reliable runtime "I downgraded" hook. When
your app falls back (WebGPU→WebGL2), auto-downgrades quality/LOD, re-initialises
after a lost device, or observes XR tracking degrade (#155, ADR 0048), report the
transition with
`client.reportCapabilityChange({ kind, from?, to?, reason?, source?, handedness?, durationMs? })`
(`kind` is one of `graphics-backend` / `quality` / `device-recovery` / `tracking` /
`feature` / `other`). The `tracking` kind additionally carries the input
`source` / `handedness` that degraded and the completed episode's `durationMs`. It
pairs with the raw `context_lost` / `context_restored` events and explains perf and
visual-fidelity variance across your user base. Pass low-cardinality, app-defined
tokens only — never raw device strings or PII (ADR 0003).
The session flush-on-hidden and end-on-`pagehide` behavior above is always active,
independent of `captureLifecycle`.

#### Error capture (opt-in)

`runtime_error` capture is **off by default** and gated by `captureErrors` (see
[ADR 0013](./adr/0013-error-capture-privacy.md)), an `UptimizrClient` option that
`trackScene` does not take. When enabled, `sdk-core` listens
for `window` `error` and `unhandledrejection` and emits a `runtime_error` event:

```jsonc
{
  "type": "runtime_error",
  "kind": "error", // or "unhandledrejection"
  "message": "…", // ≤ 1024 chars
  "source": "https://app.example/main.js", // ≤ 1024 chars, optional
  "lineno": 42,
  "colno": 7,
  "stack": "…", // ≤ 4096 chars, optional
  "position": [12.5, 1.7, -3.2], // optional [x,y,z]: camera position at the moment the error fired (#154)
}
```

Error payloads can carry user data (messages, stack frames, URLs), so capture is
**opt-in** and **not auto-redacted**. Sanitize or drop fields in your
[`beforeSend`](#advanced-setup-custom-client-beforesend) hook before they leave the
browser. To limit
noisy loops, consecutive identical `message`+`stack` errors are de-duplicated and
capture is capped at 50 events per session.

Web exports use their own switch: in `@uptimizr/web-export` (and so Unity, Godot and
Unreal), opt in with `capture: { errors: true }` rather than `captureErrors`. The
default, the de-duplication and the cap are the same, and `beforeSend` is an option
of `trackWebExport`.

The optional `position` is the best-effort camera position at the moment the error
fired, stamped connector-side (Babylon reads the tracked camera's `globalPosition`;
other connectors omit it when no camera resolves). It reuses the promoted `position`
column and powers the [spatial **error heatmap**](#query-read)
(`GET /api/v1/heatmaps/errors`) so you can see _where_ in the scene errors cluster,
not just _when_. It is additive and backward-compatible — older events simply omit it.

#### Engine diagnostics (opt-in)

`graphics_diagnostic` capture is **off by default** and gated by
`captureGraphicsDiagnostics` ([ADR 0021](./adr/0021-graphics-backend-and-engine-diagnostics.md)),
an `UptimizrClient` option that `trackScene` does not take.
It carries engine-authored GPU-health signals — GPU errors/warnings, shader-compile/link
failures, richer context-loss reasons, WebGPU `uncapturederror`, and sampled
`gl.getError()` — in one engine-agnostic shape:

```jsonc
{
  "type": "graphics_diagnostic",
  "severity": "error", // info | warning | error | fatal
  "category": "validation", // context-loss | validation | out-of-memory | shader-compile | device-lost | fallback
  "backend": "webgpu", // optional; reuses the graphics.api enum
  "message": "…", // optional, ≤ 1024 chars
  "code": "…", // optional, ≤ 64 chars (e.g. GL error / GPUError subtype)
  "count": 12, // optional: present ⇒ per-session rollup of N incidents; absent ⇒ one discrete marker
  "position": [12.5, 1.7, -3.2], // optional [x,y,z]: camera position when the diagnostic fired (#154)
}
```

Like error capture, the text can leak application IP (shader source, driver
strings), so it is opt-in and **not auto-redacted** — sanitize via
[`beforeSend`](#advanced-setup-custom-client-beforesend). The default emission is a
rate-limited **per-session rollup** (`count` + first `message`) so an error storm can't
flood ingestion; discrete markers are the high-fidelity opt-in. `context_lost` /
`context_restored` are exempt and stay always-on, and the `fallback` category stays in the
app-reported `capability_change` event (it is reserved here, never emitted by a connector).

> Capture wiring per signal lands incrementally in the engine connectors. **Wired
> today** in the Babylon (`@uptimizr/babylon`) and three (`@uptimizr/three`) connectors:
> WebGPU `device.lost` → `category: device-lost` (`info` for a requested
> loss, `reason: "destroyed"`; `fatal` otherwise; WebGL is a no-op — its interruption is
> the always-on `context_lost`); WebGPU `uncapturederror` → rate-limited rollup
> (`category: validation` / `out-of-memory`, `count` + first `message`); WebGL/WebGPU
> **context-creation failure** → `category: context-loss` (`severity: fatal`, `backend: unknown`
> when undetermined; fires once at connector init and queues before the first flush); shader
> compile/link **failures** → `category: shader-compile` (`error`; WebGL
> `getShaderInfoLog`/`getProgramInfoLog` on failure, WebGPU shader-module `getCompilationInfo`);
> and sampled WebGL `gl.getError()` → `category: validation` (low-rate **rollup**, never per-frame
> — `getError` forces a sync GPU stall; no-op on WebGPU). **Shader source redaction:** the info log
> can embed shader source, so raw source is stripped unless the separate `captureShaderSource`
> sub-opt-in is set (off by default — application IP, ADR 0021).

### Session context (`meta`, `sceneDescription`, `user`)

`trackScene` attaches context to the one-time `session_start` event. `device` and
`scene` are auto-detected from Babylon; you supply the rest. The collector also
**derives a coarse `device.browser` / `device.os`** from the request User-Agent at
ingestion (e.g. `Chrome` / `Windows`) and merges them into the `device` block — a
non-PII, server-authoritative segment for the performance panels; the raw
User-Agent is never stored (ADR 0003 / ADR 0042). There are three
inputs, all optional:

- **`sceneDescription`** — a free-text label for the experience, merged into the
  auto-detected scene metadata.
- **`meta`** — page/area context: `sceneId` (initial scene/area id, ADR 0010; 1–64
  chars of `[A-Za-z0-9._:-]`, anything else is ignored), `url` (defaults to
  `location.href`), and `pageMeta`.
- **`user`** — caller-supplied, **anonymized** user context (see below).

```ts
const client = trackScene(scene, {
  projectId: "your-project-id",
  endpoint: "https://collect.example.com",

  // Free-text label for this experience.
  sceneDescription: "product-configurator",

  // Page / area context.
  meta: {
    sceneId: "configurator.step-1",
    url: location.href,
    pageMeta: { title: document.title },
  },

  // Anonymized user context — opt-in, never PII (see below).
  user: {
    id: hashedUserId, // pseudonymous/hashed, NOT an email or raw user id
    traits: { plan: "pro", returning: true },
  },
});
```

The same `sceneDescription` / `meta` / `user` fields work in the `<script>`-tag
form (`Uptimizr.trackScene(scene, { ... })`).

#### Adding an anonymized user

`user` is **opt-in** and Uptimizr never derives it — you pass it explicitly and
own the anonymization (ADR 0003):

- `user.id` MUST be pseudonymous or hashed — never an email, username, or raw
  account id. Omit it entirely to stay fully anonymous.
- `user.traits` is an open map of **non-identifying** values (`string` / `number`
  / `boolean` / `null`) for segmentation, e.g. `{ plan, locale, returning }`.

```ts
import { createHash } from "node:crypto"; // server-side; or hash before it reaches the client

const hashedUserId = createHash("sha256").update(`${rawUserId}:${dailySalt}`).digest("hex");

trackScene(scene, {
  projectId,
  endpoint,
  user: { id: hashedUserId, traits: { plan: "pro", locale: "en-US" } },
});
```

The user descriptor is surfaced per session at `GET /api/v1/sessions/:id/meta`.

### Advanced setup (custom client, `beforeSend`)

`trackScene` is the one-call path. For finer control — a custom transport, a
`beforeSend` hook to inspect/modify/drop events, or registering multiple
collectors on one session — build the [`UptimizrClient`](../oss/packages/sdk-core/README.md)
yourself and attach the Babylon collector with `client.use(...)`:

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

`beforeSend` runs on every event after the envelope is filled in; use it to redact
fields or sample a noisy channel. It is **not** exposed through `trackScene` —
reach for the custom-client path when you need it.

### Right-handed scenes (`useRightHandedSystem`)

World-space data is sent left-handed and y-up (ADR 0018). That is Babylon's default; if
the scene sets `useRightHandedSystem = true`, `@uptimizr/babylon` converts every position,
direction, rotation and bounding box. It reads the setting for every sample, so it can
be set after `trackScene` as long as no content is loaded yet. On `session_start`,
`connector.coordinateSystem` is the scene's own frame and
`connector.worldFrame: "canonical"` says the data was converted.

Versions before 1.2.0 sent raw right-handed values, which are mirrored along Z. Stored
events are not changed, so a heatmap over old and new sessions mixes both. What to do
after the update is listed in the
[Babylon.js connector docs](https://www.uptimizr.com/docs/connectors/babylon/#right-handed-data-from-before-120).

### AR placement capture (WebXR "view in your room")

Retail AR placement is app-driven — only your app knows when the visitor enters
placement mode, taps to (re-)place the model, and finally commits it. Wire those
three moments (Babylon `Observable`s you already own) into
`babylonArPlacementCollector` and it emits exactly **one** `ar_placement` per settle
(#156, ADR 0048), counting re-placement `attempts`, timing `timeToPlaceMs`, and
classifying the coarse `surface` from the WebXR hit-test normal:

```ts
import { babylonArPlacementCollector } from "@uptimizr/babylon";

client.use(
  babylonArPlacementCollector({
    mesh: "Sofa",
    // Your placement UI's observables:
    onPlacementStartObservable, // fires with { mesh } when the user enters placement mode
    onPlaceObservable, // fires on each (re-)place with { position, normal? }
    onSettleObservable, // fires on confirm with { position, scale?, final? }
    // Optional: let the collector classify the surface for you.
    hitTest: xrHitTest, // Babylon WebXRHitTest feature (onHitTestResultObservable)
    scene, // required if the scene is right-handed, to convert `position`
  }),
);
```

Signals are coarse and on-device only (ADR 0003): no plane polygons, no room
dimensions, no PII — only the coarse surface bucket, counts, and durations leave the
client; world `position` is voxel-binned downstream like every spatial signal. The
three query endpoints (`/api/v1/ar/placement/*`) power the dashboard's **AR placement
funnel** panel.

### Privacy

No cookies, no persistent client id; the `sessionId` is in-memory only. Never put
PII in `meta`, `track` props, or `user` — `user.id` must be pseudonymous/hashed
(ADR 0003). Reading raw per-session streams through the API (needed for replay) is
opt-in on the collector via `ENABLE_RAW_SESSION_RETENTION=true`, **and** additionally
requires an API key holding the `query:raw`
[capability](#api-keys-capabilities-rate-limits-and-the-audit-log) — a plain
`query` key reads aggregates only, whatever the flag is set to.

Despite its name, the flag gates access, not storage. The collector always writes
every event to the store, including each event's full payload, because aggregates are
computed from those rows at query time. With the flag off, raw streams cannot be read
through the API but remain in the store.

Events are kept indefinitely by default. Setting `EVENT_RETENTION_DAYS` to a positive
number deletes older events, including `node_transform` samples, at startup and every
six hours (ADR 0052). Aggregates are computed from those rows, so a purge also removes
those days from every aggregate, permanently. It does not shrink a DuckDB file; see
[Event retention](https://www.uptimizr.com/docs/deploy/privacy/#event-retention).

---

## 2. Tracking options (how to raise or lower the rate)

Options live on three layers. `trackScene(scene, options)` forwards a fixed set of
options to the connector's collector and to the client, and ignores anything else:

| Accepted by                    | Options                                                                                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `trackScene` and the collector | `sampling`, the legacy ms knobs, idle suppression, `capture`, `gaze`, `actors`, `keyBindings`; on Babylon also `camera`, `jankFrameMs`, `meshVisibility`                                         |
| `trackScene` only              | `projectId`, `endpoint`, `flushIntervalMs`, `transport`, `disabled`, `debug`, `meta`, `sceneDescription`, `user`, `xr`                                                                           |
| The collector only             | `hoverDwell`, `resourceSample`, `cameraGestureSensitivity`, `raycast`; on three, PlayCanvas and Babylon Lite also `meshVisibility`                                                               |
| `new UptimizrClient()` only    | `batchSize`, `maxQueueSize`, `offload`, `createWorker`, `beforeSend`, `sdkVersion`, `captureLifecycle`, `resizeDebounceMs`, `captureErrors`, `captureGraphicsDiagnostics`, `captureShaderSource` |

To set a collector-only or client-only option, build the client yourself as in
[Advanced setup](#advanced-setup-custom-client-beforesend). The samples below use
Babylon's `babylonCollector`.

### Which camera is recorded (`camera`)

By default the view-direction / pose timeline records the engine's current active
camera. **For multi-camera scenes — picture-in-picture insets, split-screen, or
render-target rigs — set `camera` explicitly**, because the "active" camera is
ambiguous there and may resolve to a secondary/inset camera. Recording the wrong
camera produces a constant, incorrect pose: the gaze/view-direction heatmap
collapses to a single direction and replay starts from the wrong viewpoint.

```ts
trackScene(scene, {
  projectId,
  endpoint,
  camera: mainCamera, // the camera the viewer actually flies
});
```

If multiple cameras are active and `camera` is omitted, the SDK logs a one-time
console warning naming the camera it fell back to.

### Capture fidelity (`sampling`) — preferred

The `sampling` profile (ADR 0012) is a per-channel dial for the **continuous**
channels. Each rate is one of:

- a **positive number** — target rate in **Hz** (samples/second),
- `"frame"` — emit on every render tick (100% / per-frame),
- `0` — turn the channel off.

```ts
trackScene(scene, {
  projectId,
  endpoint,
  sampling: {
    camera: 10, // 10 Hz camera pose
    pointerMove: 60, // 60 Hz pointer movement
    perf: 0.5, // a perf sample every 2 s
  },
});
```

There is **no enforced ceiling** — higher fidelity simply costs more storage.
Omitted channels keep the conservative defaults (≈1 Hz camera, ≈4 Hz pointer,
≈0.5 Hz perf). To capture _everything_, set the channel to `"frame"`.

`sampling.perSource` is reserved: the type accepts it, but no connector applies it
yet. XR pose cadence is set with `xr.sampleMs`.

**Discrete** events — `pointer_click`, `pointer_down`/`pointer_up`,
`mesh_interaction`, `scene_change`, `session_start`/`session_end`, `custom`,
`input_action`, `viewport_resize`, `focus_change`, `visibility_change`,
`context_lost`/`context_restored` — are always captured at 100% and cannot be
rate-limited.

### Scene actors (`actors` + `sampling.nodes` / `sampling.bones`) — opt-in

Replay re-drives the visitor's **own inputs**, but a scene often contains objects
that move on their **own** — an ambient NPC, a sliding door, an elevator, a
vehicle, a rigged character's wave. Those are driven by your app's
animation/AI/physics loop, not by the visitor, so by default the session has no
memory of where they were. Opt in to record them as `node_transform` events
(ADR 0027) and replay re-applies (does **not** re-simulate) their motion.

Capture is **off by default** and **allowlisted** — there is no "track
everything" switch. You declare a stable `nodeId` → engine-node mapping once via
`actors`, then dial each actor under `sampling`:

```ts
trackScene(scene, {
  projectId,
  endpoint,
  // Declare the developer-id → engine-node mapping once. Accepts a resolver
  // function (preferred — robust to load order/clones), an engine name/id
  // string the connector looks up, or a direct engine ref.
  actors: {
    "npc-guard": () => scene.getMeshByName("Guard_root"), // resolver (preferred)
    elevator: "Elevator.001", // engine name/id string
    "showroom-door": doorMeshRef, // direct engine ref
  },
  sampling: {
    // Tier 1 — node/root transform (world frame): locomotion + heading.
    nodes: {
      "npc-guard": 10, // Hz
      elevator: "frame",
      // unlisted actors: never tracked
    },
    // Tier 2 — skeleton bones (opt-in, skeleton-local; Babylon, three,
    // PlayCanvas). Higher cost & privacy; replay needs the same rig in the
    // target scene.
    bones: {
      "npc-guard": { include: ["mixamorig:RightHand", "mixamorig:LeftHand"], hz: 30 },
      // include: "*" => full rig (explicitly expensive); omit => no bone capture
    },
  },
});
```

`sampling.nodes` / `sampling.bones` keys MUST reference ids declared in `actors`;
an unknown id is a no-op with a dev-mode warning. Tier-1 transforms are sampled in
the canonical **world** frame; Tier-2 bone transforms are **skeleton-local** (the
only frame portable across differing world placements of the same rig). Idle
suppression applies — a static actor or an unmoving bone emits nothing.

A `sampling.nodes` value may also be an object, so one actor stands in for a moving
hierarchy (ADR 0033): `{ hz, include, maxDepth, maxNodes, exclude }`. `include` is a
list of descendant names or `"*"` (omitted ⇒ root only), `maxDepth` defaults to `8`
and `maxNodes` to `64`, and `exclude` skips named subtrees. Descendants are emitted
as `node_transform` samples carrying a `childPath`. Subtree capture works on Babylon,
three and PlayCanvas.

> **`actors` is engine-typed.** Each connector adds `actors` to its own
> `TrackSceneOptions`, and the resolver's return type is that engine's node type:
> Babylon returns `AbstractMesh | TransformNode | null`
> (`scene.getMeshByName(…)`), three returns `Object3D | null`
> (`scene.getObjectByName(…)`), PlayCanvas returns `Entity | null`
> (`app.root.findByName(…)`). Tier-2 bone capture is supported on Babylon, three
> (a `SkinnedMesh`'s `skeleton.bones`), and PlayCanvas (a skinned entity's
> `skinInstance.bones`). The `babylon-lite` connector has no named-bone API
> (its skeleton is flat GPU-skinning data), so it supports Tier 1 only.

**Trackable node types** — the mechanism is "any node that exposes a world
transform," but _what may be tracked_ is a closed, normative list connectors
honor (ADR 0027 §7):

| Category                                       | Examples                                                                | Status                           | Notes                                                                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Meshes / skinned-mesh root**                 | NPC body, door, vehicle shell, prop                                     | **In scope (Tier 1)**            | The common case; root transform = locomotion/heading.                                                        |
| **Transform-only nodes / groups / pivots**     | `TransformNode`, three `Object3D`/`Group`, empties, sockets, a rig root | **In scope (Tier 1)**            | Often the _preferred_ target: one stream drives a whole parented assembly. No geometry needed.               |
| **Skeleton bones**                             | `mixamorig:RightHand`, head bone                                        | **In scope (Tier 2, opt-in)**    | Per-bone allowlist; skeleton-local; needs matching rig in target scene.                                      |
| **Moving lights**                              | swinging lamp, flashlight, patrolling spotlight, sun                    | **Allowed, default OFF**         | Visually meaningful when they move. Replay only matches if the target scene has the same light.              |
| **Non-active cameras**                         | security-monitor feed, scripted cutscene camera                         | **Allowed, default OFF (niche)** | Track its parent transform; rarely worth it.                                                                 |
| **The active / visitor camera**                | the camera the visitor is looking through                               | **Excluded**                     | Already captured as `camera_sample`; re-recording it violates "events live once." Connectors MUST refuse it. |
| **Particle systems**                           | fire, smoke, sparks                                                     | **Out of scope**                 | GPU/simulation-driven, no per-node transform.                                                                |
| **Morph targets / blend shapes**               | facial animation, lip-sync, visemes                                     | **Out of scope**                 | Driven by weight scalars, not a transform.                                                                   |
| **Instanced meshes / thin-instances / crowds** | a crowd of 500 instances under one node                                 | **Out of scope (v1 non-goal)**   | N transforms inside one node; needs an `instanceId` dimension and has extreme volume. A future extension.    |

The active/visitor camera is **rejected with a dev-mode warning** (it is already
`camera_sample`); particle/morph/instance targets are rejected (they cannot
produce a single `node_transform`).

Equivalent older knobs in milliseconds (a `sampling` channel overrides the
matching one):

| Option                  | Default | Effect                                      |
| ----------------------- | ------- | ------------------------------------------- |
| `sampleCameraMs`        | `1000`  | Camera-pose sampling interval.              |
| `samplePerfMs`          | `2000`  | Perf (FPS) sampling interval.               |
| `pointerMoveThrottleMs` | `250`   | Minimum gap between `pointer_move` samples. |

On Babylon, three.js and PlayCanvas, a pointer move the throttle drops costs no ray
cast: the connector picks only for the moves it records (and for hover, when
`hoverDwell` is on, at most once per `pickIntervalMs`). While the pointer is locked,
Babylon reuses one viewport-centre pick per frame.

### Idle suppression & dedupe

| Option                    | Default | Effect                                                                                                                                    |
| ------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `suppressIdleSamples`     | `true`  | Skip timer-based **camera** samples while the pose is unchanged (the first sample is always emitted).                                     |
| `cameraEpsilon`           | `1e-3`  | Max per-axis pose change treated as "unchanged".                                                                                          |
| `suppressIdlePerfSamples` | `false` | Dedupe `frame_perf` while FPS is steady. Off by default — a stable FPS is meaningful telemetry, so the perf channel reports continuously. |
| `perfFpsThreshold`        | `1`     | Max FPS change treated as "unchanged" (only applies when `suppressIdlePerfSamples` is on).                                                |

The camera channel is deduped by default because a repeated pose carries no new
information; the perf channel is **not**, because a steady frame rate is itself a
useful signal. To capture even more camera detail, set `suppressIdleSamples: false`
and/or raise the sampling rate; to dedupe a stable FPS, set
`suppressIdlePerfSamples: true`.

### Channel toggles (`capture`) and delivery

| Option                                                                                                                            | Default      | Effect                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capture.camera` / `pointerMove` / `clicks` / `buttons` / `cameraGesture` / `meshPicks` / `perf` / `contextLoss` / `compileStall` | all `true`   | Enable/disable individual channels. `compileStall` is Babylon-only.                                                                                                                                                                                                                                                                                                                   |
| `capture.keyboard` / `nodes` / `bones`                                                                                            | `true`       | Set `false` to disable key, actor or bone capture even when `keyBindings`, `actors` + `sampling.nodes` or `sampling.bones` are configured. Without those they capture nothing.                                                                                                                                                                                                        |
| `capture.assetLoad`                                                                                                               | `true`       | PlayCanvas only: `asset_load` capture.                                                                                                                                                                                                                                                                                                                                                |
| `captureLifecycle`                                                                                                                | `true`       | `UptimizrClient` option. Emit `viewport_resize` / `focus_change` / `visibility_change`.                                                                                                                                                                                                                                                                                               |
| `resizeDebounceMs`                                                                                                                | `250`        | `UptimizrClient` option. Debounce window for `viewport_resize`.                                                                                                                                                                                                                                                                                                                       |
| `captureErrors`                                                                                                                   | `false`      | `UptimizrClient` option. Opt-in `runtime_error` capture (ADR 0013); not auto-redacted.                                                                                                                                                                                                                                                                                                |
| `captureGraphicsDiagnostics`                                                                                                      | `false`      | `UptimizrClient` option. Opt-in engine `graphics_diagnostic` capture (ADR 0021); not auto-redacted. Gates GPU-health signals; `context_lost`/`context_restored` stay always-on.                                                                                                                                                                                                       |
| `captureShaderSource`                                                                                                             | `false`      | `UptimizrClient` option. Sub-opt-in to `captureGraphicsDiagnostics`: include raw shader source in shader-compile diagnostics. Off by default — shader source is application IP (ADR 0021); even with diagnostics on, source is stripped unless this is set. Still length-capped + passes through `beforeSend`.                                                                        |
| `meshVisibility`                                                                                                                  | _off_        | Opt-in object-dwell capture (`mesh_visibility`, ADR 0003). Enable `capture.meshVisibility` and (optionally) pass an options object; off by default for privacy. See below.                                                                                                                                                                                                            |
| `hoverDwell`                                                                                                                      | _off_        | Opt-in hover-hesitation capture (`hover_dwell`, ADR 0003). Enable `capture.hoverDwell`; the options object is a collector option. Off by default for privacy. See below.                                                                                                                                                                                                              |
| `resourceSample`                                                                                                                  | _off_        | Opt-in GPU/memory footprint capture (`resource_sample`, ADR 0003). Enable `capture.resourceSample`; the options object is a collector option. Off by default. See below.                                                                                                                                                                                                              |
| `gaze`                                                                                                                            | _off_        | Opt-in world-space gaze capture (`camera_sample.hitPoint` / `hitMesh`, ADR 0030). Enable `capture.gaze` and (optionally) pass a `gaze` options object; off by default for privacy + cost. See below.                                                                                                                                                                                  |
| `jankFrameMs`                                                                                                                     | `50`         | A rendered frame slower than this counts toward `frame_perf.longFrames`. Babylon and web exports only.                                                                                                                                                                                                                                                                                |
| `flushIntervalMs`                                                                                                                 | `5000`       | Max time between network flushes. `0` disables the timer.                                                                                                                                                                                                                                                                                                                             |
| `transport`                                                                                                                       | fetch/beacon | Custom transport object, `{ send(batch) }`, e.g. to observe sends. Resolve `false` to re-queue a batch.                                                                                                                                                                                                                                                                               |
| `offload`                                                                                                                         | `main`       | `UptimizrClient` option. `"worker"` moves per-frame aggregation (percentiles, transform decomposition, visibility bucketing, idle-diffs, gesture classification) + serialization off the render thread into an opt-in same-origin worker; engine reads and the terminal unload flush stay main-thread. Opt-in, byte-for-byte identical output, silent fallback (ADR 0031 / ADR 0044). |
| `disabled`                                                                                                                        | `false`      | Collect nothing (e.g. honor Do-Not-Track).                                                                                                                                                                                                                                                                                                                                            |
| `debug`                                                                                                                           | `false`      | Console debug logs.                                                                                                                                                                                                                                                                                                                                                                   |
| `sceneDescription`, `user`, `meta`                                                                                                | —            | Extra `session_start` context.                                                                                                                                                                                                                                                                                                                                                        |

### Object dwell (`meshVisibility`) — opt-in

Off by default (ADR 0003). When enabled, the Babylon connector emits one
**bucketed** `mesh_visibility` summary per tracked object per window (ADR 0012) —
never per frame. Each summary carries `visibleMs` (time the object was in view),
`centeredMs` (time it was within `centeredAngleDeg` of the camera forward axis),
and `maxScreenFraction` (its peak apparent size, 0–1).

```ts
trackScene(scene, {
  // ...
  capture: { meshVisibility: true }, // this is what turns it on
  meshVisibility: {
    windowMs: 5000, // one summary per object every 5 s (default)
    meshes: ["product-hero"], // allowlist; omit to track all visible meshes
    maxMeshes: 50, // cap when no allowlist is given (default)
    centeredAngleDeg: 12, // "looking at it" half-angle (default)
    boundingBox: true, // ride each object's world AABB along (off by default)
  },
});
```

The `meshVisibility` object is a `trackScene` option on Babylon. On three, PlayCanvas
and Babylon Lite, `trackScene` takes `capture.meshVisibility` only; pass the object to
the connector's collector to tune it.

With `boundingBox: true`, each summary may also carry `bounds` — the object's
world-space axis-aligned box `[minX, minY, minZ, maxX, maxY, maxZ]` (the
scene-proxy convention). The box is sent **once per object** and re-sent only
when it moves/resizes (bounds are near-static), so the dashboard can render a
coarse "ghost" reconstruction of the scene — one box per observed object — and
lay dwell heat on it without the host's real geometry. Off by default: it adds
volume and discloses scene layout (ADR 0003).

In the dashboard's 3D panels (Flow Sankey, Click rays, World/Gaze heatmap,
View-direction dome), hovering one of these proxy boxes — or a flow mesh
node/ribbon — shows the **mesh name** in a pointer tooltip, so you can identify a
hotspot without guessing; the dome names the look-direction bin instead. The
tooltip clears on pointer-out and never hijacks orbit/zoom. Those panels orbit
the scene center by default; **double-click any point** to re-center the orbit
pivot there (handy in large walkable scenes) and use the on-canvas **recenter**
button to return focus to the default framing.

### Hover hesitation (`hoverDwell`) — opt-in

Off by default (ADR 0003). When `capture.hoverDwell` is enabled, the
connector watches the object under the pointer and emits one **bucketed**
`hover_dwell` summary per hover _episode_ (ADR 0012) — never per frame. An
episode ends when the pointer moves to a different object (or off all geometry);
its `dwellMs` is reported only if it lasted at least `minDwellMs`. Crucially, an
episode is **suppressed if the object was clicked** during the hover: a click is
an action, not hesitation. High dwell with few interactions is the "this looks
interactive but isn't (or isn't obviously clickable)" signal.

```ts
trackScene(scene, {
  // ...
  capture: { hoverDwell: true },
});
```

To tune it, pass a `hoverDwell` object to the connector's collector on a
[hand-built client](#advanced-setup-custom-client-beforesend); `trackScene` does not
take it:

```ts
client.use(
  babylonCollector({
    scene,
    capture: { hoverDwell: true },
    hoverDwell: {
      minDwellMs: 500, // ignore pass-overs shorter than this (default)
      meshes: ["product-hero"], // allowlist; omit to track every hovered mesh
      pickIntervalMs: 100, // min gap between hover picks (default); not on Babylon Lite
    },
  }),
);
```

Each `hover_dwell` event carries `mesh`, `dwellMs`, and the originating input
`source` (ADR 0011).

The Babylon connector finds the object under the pointer with its own read-only
`scene.pick`, so hover works on **any mesh a click can pick**: pickable, visible
and enabled, or whatever your `scene.pointerDownPredicate` admits. You do not
need `mesh.enablePointerMoveEvents`, an action manager, or
`scene.constantlyUpdateMeshUnderPointer` (Babylon's own pointer-move pick skips
meshes without one of those), and the connector never changes them. The same pick
fills `pointer_move.hitMesh` / `hitPoint`.

On Babylon, three.js and PlayCanvas, hover picks are bounded: at most one per
`pickIntervalMs` while the pointer moves, plus one on the next frame once it comes
to rest, so a resting pointer is always resolved and `dwellMs` is timed to within
about `pickIntervalMs`. A hover that lasts barely longer than `minDwellMs` can
therefore fall on either side of it. react-three-fiber and A-Frame capture through the three.js
connector and always use the default. Babylon Lite has no `pickIntervalMs`: its hover
picks follow `pointerMoveThrottleMs`.

### GPU / memory footprint (`resourceSample`) — opt-in

Off by default (ADR 0003). When `capture.resourceSample` is enabled, the connector
samples the _actual cost the scene asks of the device_ on a slow timer (default
every 15 s — ADR 0012), separate from per-frame `frame_perf`. Each
`resource_sample` carries whatever the engine can cheaply report, all optional:
`textureBytes`, `geometryBytes` (resident GPU memory), `triangles`, `vertices`
(submitted last frame), and `jsHeapBytes` (JS heap). Pair it with the device caps
on `session_start` to spot scenes that overspend their target hardware.

```ts
trackScene(scene, {
  // ...
  capture: { resourceSample: true },
});
```

To change the cadence, pass a `resourceSample` object to the connector's collector on a
[hand-built client](#advanced-setup-custom-client-beforesend); `trackScene` does not
take it:

```ts
client.use(
  babylonCollector({
    scene,
    capture: { resourceSample: true },
    resourceSample: {
      intervalMs: 15000, // one footprint sample per window (default)
    },
  }),
);
```

Connector coverage differs by what each engine exposes structurally (the SDK never
mutates the engine): the **Babylon** connector reports `triangles` (active
indices ÷ 3) and `vertices`; the **three.js** connector reports `triangles`
(`renderer.info.render.triangles`); the **PlayCanvas** connector reports `triangles`
(the mesh instances drawn last frame, each counted once however many passes or cameras
draw it; one drawn only into a shadow map or by another camera counts too, and one drawn
with multi-draw or indirect draw commands doesn't); the **Babylon Lite** connector reports only
`jsHeapBytes`. `jsHeapBytes` comes from `performance.memory.usedJSHeapSize`, which is
**Chromium-only** — it's omitted on other browsers rather than zeroed. Resident
`textureBytes`/`geometryBytes` aren't reported by any connector, so they're left
unset; the read API's averages ignore unreported metrics (so an absent metric never
reads as `0`). Compare `triangles` only between sessions on the same engine: PlayCanvas
counts each object once, while three.js's `WebGLRenderer` also counts the shadow pass from 0.185 on, so
upgrading three.js can change the number too.

### World-space gaze (`gaze`) — opt-in

Off by default (ADR 0030, privacy + cost). When `capture.gaze` is enabled, the
connector raycasts the **camera-forward ray into the scene** on each frame that
already emits a `camera_sample`, and attaches the surface hit to that sample as
`hitPoint` (world-space point) + `hitMesh` (the hit object's name) — exactly the
columns the world heatmap already reads, so **no migration** is needed. This
answers "where did the audience's _gaze_ rest on the actual geometry" for every
camera style (orbit, first-person, XR), distinct from the click-only world
heatmap and the abstract view-direction sphere.

Gaze is **cheap by design**: one pick per _emitted_ pose. It rides the existing,
idle-suppressed camera cadence (`sampleCameraMs`, default 1 s) — it never adds a
timer or picks at frame rate, and a pose-deduped (static) frame costs nothing.

```ts
trackScene(scene, {
  // ...
  capture: { gaze: true },
  gaze: {
    maxDistance: 1000, // ignore hits farther than this along the ray (default)
    meshes: ["product-hero"], // allowlist; omit to hit any mesh
    predicate: (mesh) => mesh.name !== "ground", // exclude skybox/helpers (sync connectors)
  },
});
```

The hit is normalized to the canonical coordinate frame at the emission boundary
(ADR 0018), so the `gaze` heatmap aligns with the pointer world heatmap across
engines. Connector parity (same `capture.gaze` flag + `GazeOptions`):

- **`@uptimizr/babylon`** — `scene.pickWithRay()` from `camera.getForwardRay()` (sync); `predicate` supported.
- **`@uptimizr/three`** — single reused `THREE.Raycaster` from NDC centre (sync); `predicate` over `Object3D`.
- **`@uptimizr/playcanvas`** — single reused `pc.Ray` vs mesh-instance AABBs (sync, physics-free); `predicate` over `GraphNode`.
- **`@uptimizr/babylon-lite`** — async GPU picker at the centre pixel; the hit rides the **next** sample (≤ 1 sample latency) and there is **no `predicate`** (name allowlist + `maxDistance` only).
- **`@uptimizr/r3f`** — inherits three's options verbatim; pass `capture.gaze` + `gaze` through `useUptimizr` / `<Uptimizr>`.
- **`@uptimizr/aframe`** — flat HTML schema exposes a boolean toggle only: `<a-scene uptimizr="gaze: true">` (three's `GazeOptions` defaults apply; no allowlist/predicate).

Head-forward gaze is a **proxy**, not eye-tracked gaze: a centered model can
over-attribute gaze to whatever sits at screen center. Read the result via
`GET /api/v1/heatmaps/gaze` (below); it reuses the world heatmap's voxel grid,
params, and 3D renderer.

### WebXR in-scene hits (`xr.raycast`)

In an immersive session the three-based connectors map controller/gaze pose to
`pointer_move` rays and `select`/`squeeze` to `pointer_click` / `mesh_interaction`
(ADR 0011). Resolving those rays to a world hit (`hitPoint`/`hitMesh` on the ray
samples, the object a `mesh_interaction` attaches to) takes a probe. Babylon is
opt-in instead: it has no scene-global XR handle, so you pass the experience.

- **`@uptimizr/babylon`** — `trackScene(scene, { xr: { experience, sampleMs?, capture?, raycast? } })`, or `babylonXrCollector` with the same options on a hand-built client. `experience` is what `scene.createDefaultXRExperienceAsync()` returns; `capture` toggles `pointerMove`, `clicks`, `meshPicks` and `tracking`; `raycast` is an `(origin, direction) => { point, name } | undefined` probe.
- **`@uptimizr/three`** — `createXrRaycaster(scene, { maxDistance?, predicate? })` builds a world-space ray probe (single reused `THREE.Raycaster`; `uptimizr-` overlays skipped). Pass it as `trackScene(…, { xr: { raycast } })`. Without a probe, rays and clicks are still captured.
- **`@uptimizr/r3f`** — same `xr` option through `useUptimizr` / `<Uptimizr>`.
- **`@uptimizr/aframe`** — **on by default**: the component builds the probe over the live scene graph; `<a-scene uptimizr="…; xrRaycast: false">` opts out (rays + clicks only).

### Raycasts and predicates that throw

Your own code can run inside a pick: `raycast` on `threeCollector` / `playcanvasCollector`, `gaze.probe`,
`xr.raycast`, a `predicate`, Babylon's `scene.pointerDownPredicate`, or `picker` on Babylon Lite. If it
throws during one of the connector's picks, the event is still sent with its position but without
`hitPoint` / `hitMesh`, and the exception does not reach your page. On Babylon Lite a `camera_sample` keeps
the gaze hit of the last pick that worked. A `hover_dwell` whose length or outcome a failed pick makes
uncertain is left out.

Babylon.js also calls `scene.pointerDownPredicate` itself on a press, before any observer runs. If it throws
there, Babylon stops handling the press: the exception reaches your page, and there is no `pointer_down`. In
the same way, a `scene.pointerUpPredicate` that throws costs the `pointer_up` and the `pointer_click`. Either
one also costs the `mesh_interaction` of the click.

The first failure after each start is logged with `console.warn`, whether `debug` is on or not (WebXR capture
counts separately). `window.onerror` does not see it, so neither does error monitoring or `runtime_error`.
To have it reported there, catch it in your own function and report it, for example
with `reportError()`.

A resolver in `actors` that throws costs only that actor that sample. The first failure of each actor is
logged in the same way.

### Frame performance (`frame_perf`) fields

Beyond `fps`/`frameTimeMs`/`drawCalls`, a `frame_perf` sample can report percentiles
and render resolution measured over the sampling window. The percentiles and
`longFrames` come from Babylon and web exports; three, PlayCanvas and Babylon Lite
report FPS without them, so `/api/v1/perf/frame-time` and `/api/v1/perf/jank` have no
data on those engines:

| Field                              | Meaning                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `frameTimeP95Ms`, `frameTimeP99Ms` | 95th/99th-percentile frame time over the window (jank tail).                                                                                                                                                                                                                                                                                           |
| `longFrames`                       | Count of frames slower than `jankFrameMs` in the window.                                                                                                                                                                                                                                                                                               |
| `dpr`                              | Device pixel ratio.                                                                                                                                                                                                                                                                                                                                    |
| `renderScale`                      | Engine hardware-scaling factor (`1` = native, `<1` = downscaled).                                                                                                                                                                                                                                                                                      |
| `position`                         | Optional `[x, y, z]` camera world-position at the sample (#145). Lets the collector build a **spatial FPS heatmap** — _where_ FPS drops, not just _when_. The Babylon connector fills it from the tracked camera automatically; other connectors may set it on the emitted event. Omitted when no camera resolves, so it is fully backward-compatible. |

Because `frame_perf.position` reuses the same promoted `position` column as other
spatial events, no migration is needed and older SDKs (which never send it) keep
working — their perf samples simply don't appear in the spatial heatmap. The
collector exposes these binned samples at
[`GET /api/v1/heatmaps/perf`](#query-read), and the dashboard renders them as the
**Performance heatmap (3D)** panel (hot = slow: each voxel's colour/size scales
with slowness so your worst spots stand out, and hovering a cell shows its
avg/min FPS and sample count).

`asset_load` likewise carries an optional `ttiMs` (time-to-interactive for the
asset) alongside `loadMs`/`ttffMs`. The **PlayCanvas** connector emits `asset_load`
automatically by hooking the `app.assets` registry load lifecycle (name + `loadMs`,
and `bytes` when known; on by default, disable via `capture.assetLoad`). Other
connectors leave `asset_load` to the host app — emit it on the `UptimizrClient`
when your loader finishes. See
[Connectors → asset-load capture](/docs/connectors/overview/#asset-load-capture-asset_load)
for the per-engine parity table.

### Clicks versus camera drags

A press and release within **10 CSS px** of each other is a click; a release further away ends
an orbit or pan drag. Babylon applies this rule itself (`Scene.DragMovementThreshold`), and the
three.js, react-three-fiber, A-Frame, PlayCanvas, Babylon Lite and web-export connectors apply the
same rule to the DOM `click` event, which the browser fires after a drag too. A drag records no
`pointer_click` and no `mesh_interaction` pick; it is still captured as a `camera_gesture` (and
as `pointer_down` / `pointer_up` when `capture.buttons` is on). A custom collector that captures
DOM clicks can reuse the rule with `createClickGuard()` from `@uptimizr/sdk-core`.

A mouse wheel has no press, so a burst of `wheel` events is a `camera_gesture` bracket of its own
([ADR 0060](./adr/0060-wheel-camera-gesture-bracket.md)). It opens on the first event and closes
after 200 ms without one (`WHEEL_GESTURE_IDLE_MS`); a press closes it first, and a wheel during a
press belongs to the press. The DOM connectors listen in the capture phase, so the start snapshot
comes before the app's camera controls move the camera. A custom collector can reuse this with
`createWheelGestureBracket()` from `@uptimizr/sdk-core`, passing `magnifyOnly: true` to
`classifyCameraGesture` so a camera with no pivot that moves along its view is a `dolly`.

Under Pointer Lock the rule is off and every click counts: there is no cursor to drag, the click
is aimed with the crosshair, and moving the mouse while the button is held is looking around.

Quick repeat clicks all count. Babylon reports the second click of a quick pair as a double tap
instead of a tap, but only when something listens for double taps, so the Babylon connector does
not subscribe to them and leaves your scene's tap handling as it was. If your scene listens for
double taps itself, the connector records each one as a click too.

### Pointer lock (first-person / FPS scenes)

First-person / walkable scenes (ADR 0026) navigate with the browser **Pointer
Lock API** — `PointerLockControls` (three), `Mouse.enablePointerLock()`
(PlayCanvas), or `engine.enterPointerlock()` (Babylon). While locked the OS cursor
is hidden and its absolute position freezes, so the aim point is the fixed
**crosshair at the viewport centre**, not a cursor.

The connectors handle this automatically (ADR 0034): when the rendering canvas
holds the pointer lock, `pointer_move` / `pointer_down` / `pointer_up` /
`pointer_click` report `screen = [0.5, 0.5]` and pick from NDC `(0, 0)`, so
`hitMesh` / `hitPoint` describe what the visitor actually aimed at. No
configuration is required, and nothing changes for cursor (orbit/viewer) scenes.

Consequently the **2D pointer/click heatmap degenerates to a centre cluster**
while locked (that is the truthful signal — "FPS aiming"). The meaningful spatial
reads for a locked first-person scene are the cursor-independent ones: the
**world-space gaze heatmap** (above), the **floor-plan position heatmap**, and the
**session trajectory** (ADR 0026).

### Texture-space attention (`uv`) — automatic

When a pointer/gaze ray hits a mesh, the connector also reads the hit's **UV
(texture) coordinate** from the raycast result (Babylon
`PickingInfo.getTextureCoordinates()`) and attaches it as an optional
`uv: [u, v]` on `pointer_click`, `mesh_interaction`, and `hover_dwell` (#149). It
answers _where on a single object's surface_ attention lands — the per-mesh,
texture-space companion to the world-space heatmap. No configuration is required:
`uv` rides the existing `clicks` / `meshPicks` / `hoverDwell` capture channels and
is simply omitted when the engine can't resolve a coordinate (a mesh with no UVs,
a miss, or a non-Babylon connector that doesn't expose it yet).

`uv` is **not clamped** — values may fall outside `[0, 1]` under texture
wrapping/tiling, matching the engine's own coordinate. It rides in the event
`payload` (no promoted column, no migration), and the collector bins it into a
per-mesh grid via `GET /api/v1/heatmaps/mesh-uv` (§4), surfaced by the dashboard's
**Mesh UV heatmap** panel.

---

## 3. Replay

Replay plays a captured session in **your own** scene: it moves your camera as the visitor
moved theirs, can draw their pointer, clicks and heat over the scene, and passes every event
to your code. Reading a session needs `ENABLE_RAW_SESSION_RETENTION` on the collector and a
`query:raw` key; the flag gates access through the session-events endpoint, not storage.

### Option A — npm

```bash
npm install @uptimizr/replay
```

#### In one call (`replaySession`)

For Babylon.js, Babylon Lite, three.js and PlayCanvas. It loads a session, plays it, and follows it while it is live
(ADR 0058):

```ts
import { replaySession } from "@uptimizr/replay/three"; // or /babylon, /babylon-lite, /playcanvas

const replay = await replaySession({
  scene, // PlayCanvas: `app` instead
  camera, // Babylon.js and Babylon Lite: optional, the default is the camera the scene renders with
  renderer, // three.js only
  controls, // three.js: your OrbitControls or similar. PlayCanvas: the script(s) that move the camera
  source: { endpoint, sessionId, getToken }, // your backend mints a token for this session
  live: "auto", // follow it if it is live now; true: always; false (default): play what is stored
  client, // your app's own client, paused until dispose()
  overlay: { cursor: true, clicks: true, meshLabel: true, heat: true },
  onEvent: (event) => {
    // every event as it plays, in the canonical frame (left-handed, y-up)
    if (event.type === "mesh_interaction") highlight(event.mesh);
  },
});

replay.seek(4_000); // the controls of ReplayPlayer
replay.goLive();
replay.dispose(); // the scene is as it was before
```

- **The camera belongs to the replay until `dispose()`.** In Babylon.js its controls, behaviors and
  locked target are off. In three.js the `controls` you pass are off, and their `update()` does nothing.
  In PlayCanvas the `controls` are off: one or more scripts, or an object of your own with an `enabled` flag.
  In Babylon Lite the camera ignores its controls and your code. That works with an `ArcRotateCamera` and a
  `FreeCamera`; other cameras stay still, with a warning.
  `dispose()` restores them and the view your user had, including the field of view.
- **Your own code** must not move the camera meanwhile, and must keep rendering. If you render on demand,
  use `replay.on("progress", render)`. In Babylon.js and three.js the camera must not have a parent that
  moves. Actors passed in `nodes` stay where the replay left them.
- **`onError`** means that following failed for good, as in `createReplaySession`. An error that was recorded
  in the session is a `runtime_error` in `onEvent`.
- **React Three Fiber** uses `@uptimizr/replay/three` with the `scene`, `camera`, `gl` and `controls` of
  `useThree()`. The [replay guide](https://www.uptimizr.com/docs/guides/replay/#react-three-fiber) has a component.
- **Right-handed Babylon.js scenes** work, also with sessions that a connector recorded before it converted
  their coordinates.
- All other options are those of
  [`createReplaySession`](#load-play-and-follow-in-any-engine-createreplaysession), which does the same for
  an engine of your own.

#### Playback controls (`<uptimizr-replay-controls>`)

A control bar for a replay, as a custom element without dependencies:

```ts
import { createReplayControls } from "@uptimizr/replay/controls";

const bar = createReplayControls(replay); // a ReplaySession or a ReplayPlayer
document.body.append(bar);

replay.on("dispose", () => bar.remove()); // whoever ended the replay
bar.addEventListener("close", (event) => event.preventDefault()); // optional: you dispose it yourself
```

- **It has** play and pause, speed, a timeline with marks for interactions, custom events, scene changes and
  errors, and **LIVE** while the session can still grow. The close button calls `replay.dispose()`.
- **In markup,** call `defineReplayControls()` once and set the element's `session` property. It is hidden
  without a session.
- **Input stays in the bar,** so using it doesn't orbit the scene. It works with the keyboard.
- **Light and dark** follow `color-scheme`. Colors are the `--uptimizr-replay-*` custom properties, and
  `::part()` reaches the rest.
- **For controls of your own,** a session and a player have `events` and `startTs` (an event plays at
  `event.ts - startTs`), and report `playing`. A session also has `isDisposed` and reports `dispose`.

The [controls guide](https://www.uptimizr.com/docs/guides/replay/controls/) lists the keys, marks and styles.

#### A driver and a player

`replaySession` is built from a driver, which applies events to your scene, and a player, which is the clock.
Use them directly when you already have the events:

```ts
import { fetchSessionEvents, ReplayPlayer } from "@uptimizr/replay";
import { createBabylonReplayDriver } from "@uptimizr/replay/babylon";

const events = await fetchSessionEvents({ endpoint, apiKey, sessionId });
const driver = createBabylonReplayDriver({
  scene,
  onEvent: (event) => {
    /* draw a cursor, highlight a mesh, mark a timeline */
  },
});
const player = new ReplayPlayer(events, driver, { speed: 1 });
player.play();
// player.pause(); player.seek(ms); player.stop(); player.setSpeed(2);
// player.on("progress" | "playing" | "complete" | "mode" | "append", callback) returns an unsubscribe function
```

A driver on its own leaves your camera controls and your client alone. You can use the player's controls in
any callback. `pause()` stops the playback at the event that called it, but doesn't cut a seek short.

Every driver calls `onEvent`. The positional callbacks `onPointer`, `onMeshInteraction`, `onNodeTransform`,
`onCustom`, `onInputAction`, `onLifecycle` and `onError` still work, but are deprecated.

The player can also follow a session that is **still being recorded** (ADR 0058). Pass `live: true` and
hand it new events with `append()`:

```ts
const player = new ReplayPlayer(events, driver, { live: true }); // events may be empty
player.play();

player.append(newEvents); // repeats are dropped, so batches may overlap
player.seek(4_000); // pause(), seek() and stop() switch to "review" mode
player.goLive(); // back to "follow"
```

Follow mode plays `liveDelayMs` (default `6000`) behind the newest event, which hides the gaps between
the SDK's 5-second batches. `player.mode` is `"follow"` or `"review"`. `player.canFollow` turns false, and
`complete` fires, once the session's `session_end` has played. If you know the session is over but no
`session_end` arrived, call `player.end()`. The
[replay guide](../oss/apps/docs/src/content/docs/guides/replay.mdx) has the details.

To replay **scene actors** (`node_transform`, ADR 0027), pass a `nodes` map from
each recorded `nodeId` to the engine node to drive, to `replaySession` or to a
driver. The Babylon, three, and PlayCanvas drivers
re-apply Tier-1 root transforms **and** Tier-2 skeleton bones (finding each bone
by name on the node's skeleton — three's `SkinnedMesh.skeleton.bones`, PlayCanvas'
`skinInstance.bones`). The `babylon-lite` driver drives the Tier-1 root and
passes samples of bones and of an actor's children to `onEvent` only (no named-bone API):

```ts
const driver = createBabylonReplayDriver({
  scene,
  nodes: {
    "npc-guard": () => scene.getMeshByName("Guard_root"), // the node, or a function that finds it
  },
});
```

Unknown `nodeId`/`boneId` are skipped without error (forward/back-compatible).

For **three.js**, import the three driver from `@uptimizr/replay/three` instead.
three has no `scene.activeCamera`, so the `camera` is a required option:

```ts
import { createThreeReplayDriver } from "@uptimizr/replay/three";

const driver = createThreeReplayDriver({
  scene,
  camera, // required
});
```

The same `fetchSessionEvents` + `ReplayPlayer` drive it; only the driver differs.

PlayCanvas and Babylon Lite follow the same shape:
`createPlayCanvasReplayDriver({ camera: cameraEntity, … })` from
`@uptimizr/replay/playcanvas`, and `createBabylonLiteReplayDriver({ camera, … })` from
`@uptimizr/replay/babylon-lite` (Lite's `ArcRotateCamera` or `FreeCamera`).

`fetchSessionEventsStream` takes the same options as `fetchSessionEvents` (plus
`onMalformedLine(count)`) and yields events as they arrive, over NDJSON when the
collector supports it. Prefer it for long sessions: the collector then reads the
session from its store in pages and never holds all of it in memory (ADR 0063).
`ReplayPlayer`'s third argument also takes `onProgress(elapsedMs, durationMs)` and
`onComplete()`.

`ReplayPlayer` is deterministic — seeking backward resets the driver and replays
from the start. `player.durationMs` gives the total length.

#### Rigid subtree reconstruction (`reconstructRigidSubtree`, ADR 0033)

The capture side samples one moving node's world transform per frame
(`node_transform`). To re-pose an entire **rigid** sub-hierarchy from that single
sample, `@uptimizr/replay` exposes a pure, engine-agnostic helper that combines the
sampled root pose with the scene proxy's scan-time `path`/`world` fields:

$$\text{childWorld}(t) = \text{rootWorld}(t)\;\cdot\;\text{rootWorld}(t_0)^{-1}\;\cdot\;\text{childWorldAtScan}$$

```ts
import { reconstructRigidSubtree } from "@uptimizr/replay";

const meshes = reconstructRigidSubtree({
  proxy, // the registered SceneProxy (carries per-mesh path + scan-time world)
  rootPath: "Forklift/Mast", // the captured node's path
  rootWorld: sampledRootTransform, // its live { position, rotation, scale } at time t
  // rootWorldAtScan is optional; falls back to the proxy mesh whose path === rootPath
});
// → [{ name, path, world: { position, rotation, scale } }, …] for strict descendants
```

It returns only **strict descendants** of `rootPath` (the mesh at `rootPath`
itself is driven directly by the sample). It is rigid-only: non-rigid deformation
isn't reconstructed, and a directly captured `childPath` sample always wins over a
reconstructed pose. If no scan-time root transform is available (or the root matrix
is singular) it returns `[]`.

#### Loading a scene backdrop (`loadSceneBackdrop`)

Replay normally re-drives into the scene you already have. When you only have the
captured stream and no scene to host it — a hosted drag-and-drop viewer, for
example — load an arbitrary asset as a **backdrop** first, then replay over it. The
Babylon helper accepts a URL **or** a dropped `File`:

```ts
import { loadSceneBackdrop } from "@uptimizr/replay/babylon";

const backdrop = await loadSceneBackdrop(scene, urlOrFile); // ".glb" / ".gltf"
console.log(`${backdrop.meshes.length} meshes added`);

backdrop.dispose(); // remove it (e.g. to swap one dropped model for the next)
```

`loadSceneBackdrop(scene, source, options?)` returns a handle
(`{ rootNodes, meshes, container, dispose() }`). Its `dispose()` removes everything
it added and releases the GPU resources. The default loader **lazily** imports
Babylon's glTF `SceneLoader`, so the lean replay path never pulls it in unless a
backdrop is requested; pass `options.load` for a custom loader or
`options.pluginExtension` to force a parser. Actor/subtree nodes from the loaded
model re-drive exactly like any other scene node (`node_transform`, ADR 0033).

A Babylon Lite scene uses the same helper from `@uptimizr/replay/babylon-lite`, with the same
signature and handle (`container` is Lite's `AssetContainer`):

```ts
import { loadSceneBackdrop } from "@uptimizr/replay/babylon-lite";

const backdrop = await loadSceneBackdrop(scene, urlOrFile); // scene: a Lite SceneContext
```

It adds only the asset's nodes: unlike Lite's own `addToScene(scene, container)`, it leaves out the
file's camera, clear color and animations, so a backdrop never takes over your view. The default
loader lazily imports Lite's `loadGltf`, which reads `.glb` and self-contained `.gltf` files and
detects the format from their content, so there is no `pluginExtension`. Pass `options.load` for
a custom loader.

The dashboard's **Session replay** birdview exposes this with no code: a **Load
model (.glb)** control under the timeline loads a `.glb`/`.gltf` and replaces the
wireframe proxy boxes with the real model, re-driving the session over it (**Replace
model** swaps files, **Remove model** restores the boxes). The model stays in the
browser for that view — nothing is uploaded.

### Option B — `<script>` tag (`replayInScene`)

The global build exposes `window.UptimizrReplay` for Babylon.js pages without a bundler. Its
`replayInScene` runs [`replaySession`](#in-one-call-replaysession) on the page's own Babylon.js:

```js
const r = document.createElement("script");
r.src = "https://cdn.jsdelivr.net/npm/@uptimizr/replay/dist/uptimizr-replay.global.js";
r.onload = async () => {
  const replay = await UptimizrReplay.replayInScene({
    scene,
    endpoint: "https://collect.example.com",
    apiKey: "your-project-api-key", // in a public page: getToken, a token for this one session
    sessionId: "<copy from the dashboard Sessions table>",
    live: "auto", // follow the session if it is live right now
    overlay: { cursor: true, clicks: true },
    backdropUrl: "https://example.com/room.glb", // optional — load a model first
    debug: true, // log each step to the console
  });
};
document.head.appendChild(r);
```

`pnpm playground` prints a snippet like this with the endpoint filled in (paste the API key from
`VITE_API_KEY` in your `.env`) and serves the bundle at
`/uptimizr-replay.global.js`.

It takes the options of `replaySession`, with the fields of `source` next to them, and resolves to the same
`ReplaySession`. The differences:

- **`onError`** is called for a recorded `runtime_error`. When following fails for good, `onStatus` gets
  `"idle"` and the reason is logged with `console.error`.
- **`onProgress(elapsedMs, durationMs)` and `onComplete()`** are options, and `debug` logs each step.
- **The user can move the camera whenever nothing plays:** while the replay is paused, and after it has stopped
  or completed. The view stays where the replay left it. Only `dispose()` brings back the view from before.
- **`dispose()`** also removes the backdrop. Call it if you use `overlay` or `client`, and before you replay
  another session in the same scene.

`backdropUrl` loads a `.glb`/`.gltf` into the scene before replay. To keep the
global bundle from shipping a second copy of Babylon's `SceneLoader`, it **reuses
the host page's loader**: expose Babylon as `window.BABYLON` (with
`LoadAssetContainerAsync` and a glTF loader registered) or pass an explicit
`loadBackdrop` callback. When no loader is found it warns and replays without a
backdrop.

`replayInScene` starts playback by itself; it does not wait for the scene to be
"ready", so call it once `scene` exists and has an active camera. It warns about the
common "nothing happens" causes — an empty session, a session with no
`camera_sample` events (camera won't move), or a scene with no active camera. A `403`
from the events endpoint means `ENABLE_RAW_SESSION_RETENTION` is off (ADR 0003) or the
key lacks `query:raw`; the response body says which.

If a session returns **0 events** (a `200` with an empty array), the most common
cause is an **API-key / project mismatch**: reads are scoped to the key's project,
so a valid session id looked up with another project's key returns nothing. Copy
the session id and the API key from the **same** dashboard project.

### Load, play and follow in any engine (`createReplaySession`)

`createReplaySession` is what [`replaySession`](#in-one-call-replaysession) runs on. It knows no engine: you
pass a driver for yours, and to draw over the scene also a projector from `@uptimizr/overlay`.

```ts
import { createReplaySession } from "@uptimizr/replay";

const replay = await createReplaySession({
  driver, // your own { apply, reset, dispose? }, or one of ours without the rest of replaySession
  source: { endpoint, sessionId, getToken }, // or a ReplaySource of your own
  live: "auto",
  client,
  // projector and overlay: to draw over the scene, with your own SceneProjector or one of ours
});

replay.seek(4_000); // the controls of ReplayPlayer
replay.goLive();
replay.status; // connecting | open | reconnecting | ended | idle
replay.dispose();
```

- **Playback starts by itself.** `liveDelayMs` and `speed` are passed to the player.
- **If loading fails** the promise rejects, usually with a `ReplayAccessError`, after everything has been
  cleaned up. An `AbortSignal` as `signal` ends the replay at any time, also while it loads.
- **`dispose()`** stops the playback and the live connection, removes the overlay, disposes the driver
  (if it has `dispose`) and the projector, and resumes the client. A client that was already paused
  stays paused.
- **`onError`** is called when following failed for good. The player then finishes the events it has.
  **`onStatus`** reports the live connection, and **`onWarning`** a session without events or without
  `camera_sample`. Errors and warnings go to the console by default.
- **Positions:** clicks, the mesh label and heat use `hitPoint`, so they are right at any aspect ratio. The
  cursor uses `screen`, corrected with the `aspect` of `camera_sample`, and `hitPoint` if that is missing.

Our drivers don't turn off your camera controls. Do it before the replay, and undo it after `dispose()`, or
in the `dispose()` of your own driver.

The [replay guide](https://www.uptimizr.com/docs/guides/replay/#load-play-and-follow-in-one-call) has
complete examples and the options of each overlay layer.

### Following a live session (`createCollectorSource`)

`createCollectorSource` loads a session and then delivers new events while it is live. It
needs no engine and no player, and the same access as replay (`ENABLE_RAW_SESSION_RETENTION`
and `query:raw`).

```ts
import { createCollectorSource, ReplayPlayer } from "@uptimizr/replay";

const source = createCollectorSource({ endpoint, sessionId, getToken });

const recorded = [];
for await (const event of source.backfill()) recorded.push(event); // what is stored so far

const live = await source.isLive();
const player = new ReplayPlayer(recorded, driver, { live });
player.play();

if (live) {
  const stop = source.follow((events) => player.append(events), {
    // connecting | open | reconnecting | ended | idle
    onStatus: (status) => status === "ended" && player.end(),
    onError: (error) => {}, // a ReplayAccessError, and the source has stopped
  });
}
```

- **Repeats:** `follow()` reconnects by itself. When events could have been missed it loads
  the whole session again and delivers all of it, so the callback must accept events it
  already has. `player.append()` does.
- **`loadedUntil`:** pass it to `follow()`, next to `onStatus`, if you loaded the session without
  `backfill()`: the `ts` of the newest event you hold. `Infinity` starts with the recent events the
  collector sends on connect and loads nothing older.
- **Authentication:** pass exactly one option. In a browser, use `getToken`: it returns a
  [token for this one session](#tokens-for-one-session) from your backend. `getHeaders` returns
  the headers for a proxy on your own backend. Both are called for every request. `apiKey` is for
  development only, because a `query:raw` key in a page opens every session of the project.
- **`transport`** replaces the live connection, for example with your own WebSocket.
  **`fetchImpl`** replaces `fetch`.
- **Errors:** `backfill()`, `isLive()`, `fetchSessionEvents` and `fetchSessionEventsStream`
  throw a `ReplayAccessError` with a `reason` (`retention_off`, `missing_capability`,
  `unauthorized`, `token_expired`, `token_scope` or `network`), a `hint` that says how to fix
  it, and the HTTP `status` if there was a response.

The [live session guide](https://www.uptimizr.com/docs/guides/replay/live/) has a complete
example and lists what a proxy must forward.

### In-scene heatmap & gaze overlays (`@uptimizr/heatmap`)

Beyond the dashboard viewers, you can paint analytics **into your own running
scene** (the Tier 0 "dev-integrated overlay", ADR 0010) with `@uptimizr/heatmap`.
The core is engine-agnostic; the Babylon adapter draws everything as a single
thin-instanced mesh.

```ts
import { showWorldHeatmap, showGazeDome, showGazeSkydome } from "@uptimizr/heatmap/babylon";

// World-space pointer heatmap (GET /api/v1/heatmaps/world) as voxel blocks.
const world = await showWorldHeatmap({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  cellSize: 0.5, // must match how the grid is binned
  style: { opacity: 0.85, maxVoxels: 2000 },
});

// Gaze dome (GET /api/v1/heatmaps/camera): view-direction distribution as
// markers on a sphere, optionally centered on the live camera.
const gaze = await showGazeDome({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  bins: 36, // grid resolution per axis
  followCamera: scene.activeCamera ?? undefined,
  style: { radius: 8, opacity: 0.9 }, // radius is in the host scene's units
});

// Gaze skydome (same camera query): the continuous form — bins are splatted into
// an equirectangular heat texture on an inward dome you stand inside (great in XR).
const sky = await showGazeSkydome({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  bins: 36,
  followCamera: scene.activeCamera ?? undefined,
  radius: 50,
  texture: { width: 256, blurBins: 1.5, opacity: 0.95 },
});

world.setVisible(false); // toggle any overlay
gaze.dispose(); // remove from the scene when done
sky.dispose();
```

All helpers return an overlay handle (`render` / `clear` / `setVisible` / `dispose`).
There is no scene registry at this tier, so `cellSize` and the gaze `radius` have no
inherent units — supply values that fit your scene (or expose them as controls).
Gaze has two in-scene forms — `showGazeDome` (discrete markers) and
`showGazeSkydome` (continuous equirectangular field, with the engine-free
`buildGazeEquirect` builder exported for non-Babylon hosts). A Babylon Lite scene
uses `@uptimizr/heatmap/babylon-lite`, which has `showWorldHeatmap` and `showGazeDome`
but no skydome.
In a right-handed Babylon scene, or a right-handed build of Babylon Lite, the helpers convert the data back to
the scene's frame.
For a no-bundler page, the package also ships an ESM build
(`dist/uptimizr-heatmap.babylon.js`) you can import from a
`<script type="module">` (it expects the host page to provide `@babylonjs/core`).

#### Heatmap over the scene (`@uptimizr/heatmap/screen`)

`showScreenHeatmap` draws soft 2D heat on a transparent canvas over the scene. It works with every engine that
has a projector in [`@uptimizr/overlay`](#marks-over-the-scene-uptimizroverlay) and adds nothing to the scene:

```ts
import { fetchScreenHeatmap, showScreenHeatmap } from "@uptimizr/heatmap/screen";
import { createThreeProjector } from "@uptimizr/overlay/three"; // or the projector of your engine

const options = {
  endpoint: "https://collect.example.com",
  apiKey: "your-project-api-key",
  sceneId: "showroom", // also sessionId, source, since, until
  cellSize: 0.1, // clicks this close together, in world units, may become one point. Default 0.5
};
const heatmap = await showScreenHeatmap({
  ...options,
  projector: createThreeProjector({ scene, camera, renderer }), // disposed with the heatmap
  style: { radius: 24, opacity: 0.75 }, // also max, colorRamp
});

heatmap.render(await fetchScreenHeatmap(options)); // update it
heatmap.setVisible(false);
heatmap.dispose();
```

- **`kind: "clicks"`** (default) shows the hit points from `GET /api/v1/heatmaps/click-rays`. They are world
  positions, so the heat stays on the objects while the camera moves.
- **`kind: "pointer"`** shows the screen positions from `GET /api/v1/heatmaps/pointer` in a grid of `bins` (default 100) per axis. It is **for a fixed camera only**: with any other, one place on the canvas showed something
  different to each visitor. Positions are stretched over your canvas, so its shape should be close to your
  visitors'.
- **Limit:** the click-rays endpoint returns at most 1,000 groups of viewpoint and clicked spot. When it returns
  that many, `onWarning` (default `console.warn`) is called, and `fetchScreenHeatmap` returns `truncated: true`.
- Heat is drawn on top of everything, so clicks on the back of an object shine through. Use `showWorldHeatmap`
  if objects must hide the heat, and in WebXR.

---

### Marks over the scene (`@uptimizr/overlay`)

`@uptimizr/overlay` draws dots, ripples, labels and heat on a transparent 2D canvas over a Babylon.js,
Babylon Lite, three.js or PlayCanvas scene (ADR 0058). The marks stay on their world position, and the scene isn't
changed:

```ts
import { createRippleLayer, createScreenOverlay } from "@uptimizr/overlay";
import { createThreeProjector } from "@uptimizr/overlay/three";
// or createBabylonProjector from /babylon, createBabylonLiteProjector from /babylon-lite,
// createPlayCanvasProjector from /playcanvas

const projector = createThreeProjector({ scene, camera, renderer });
const overlay = createScreenOverlay(projector);
const clicks = createRippleLayer();
overlay.addLayer(clicks);

clicks.add(event.hitPoint); // [x, y, z] in the event's frame, or [x, y] from 0 to 1 on the canvas

overlay.dispose();
projector.dispose();
```

The other layers are `createDotLayer`, `createLabelLayer` and `createHeatLayer`. The
[overlay guide](../oss/apps/docs/src/content/docs/guides/screen-overlay.md) lists their options.

## 4. HTTP API

The collector exposes one ingestion endpoint and a set of read endpoints. Reads
are authenticated with a project API key (`x-api-key`); the project is resolved
from the key, so a client can only ever read its own data.

### API keys: capabilities, rate limits and the audit log

A key carries a **set of capabilities** (ADR 0051 §7), not a single role:

| Capability  | Grants                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`     | The aggregate analytics API — everything in the tables below, plus the scene registry, the live token exchange and `/api/v1/audit`.                                               |
| `query:raw` | Raw **per-session** data: `GET /api/v1/sessions/:id/events`, the live per-session follow `GET /api/v1/live/sessions/:id`, and the compacted `GET /api/v1/sessions/:id/narrative`. |
| `annotate`  | The project **metadata** write path (annotations, glossary, saved analyses, panel specs, scene proxies and regions). Never events — events stay read-only.                        |
| `ingest`    | Reserved for server-side write paths. Public ingestion is keyless (see below), so issued keys are normally read keys.                                                             |

`uptimizr init` and `uptimizr new-project` mint one key, the operator's **owner**
key: `query`, `query:raw` and `annotate`, labelled `owner`. That is the key the
dashboard, session replay, the live per-session follow and scene-region authoring
all run on, so none of them needs a second key later. `query:raw` is inert until
`ENABLE_RAW_SESSION_RETENTION` is also on (both halves of the gate are required),
so granting it up front turns nothing on.

Every other key comes from `uptimizr new-key` (ADR 0029), which stays read-only
(`query`) by default — the key to hand an agent or MCP client:

```bash
# A read-only key (the default)
uptimizr new-key <projectId> --label "weekly-report"

# An agent key that may also write metadata, with its own request budget
uptimizr new-key <projectId> \
  --capabilities query,annotate \
  --label "weekly-report-agent" \
  --rate-limit-max 120 --rate-limit-window-ms 60000

# A key that may read raw session streams (replay, live-follow)
uptimizr new-key <projectId> --capabilities query,query:raw --label "replay"
```

> **Breaking change (from the release that adds this section).** `query:raw` is
> new, and the raw per-session endpoints now require **both** halves of the gate:
> `ENABLE_RAW_SESSION_RETENTION` on the collector **and** `query:raw` on the key.
> Previously, the flag alone was enough and any `query` key could read the raw
> stream. **Existing keys keep working for every aggregate endpoint**, but a key
> that drives session replay or live-follow must be re-minted with `query:raw`
> (or a new one issued alongside it). Keys minted by `uptimizr init` /
> `uptimizr new-project`, `pnpm db:seed` and the repo's local provisioning
> scripts already carry it.

**Listing and revoking keys.** `uptimizr list-keys [projectId]` prints each key's
id, prefix, label, capabilities, rate limit and created/revoked times, never the
key or its hash. `uptimizr revoke-key <keyId>` revokes one by id, permanently.
On DuckDB, stop the collector first (one process per file); on the other stores
the key is refused within 5 seconds, which is how long a collector remembers a
valid key. A live token the key already minted works until `LIVE_TOKEN_TTL_MS` passes, even after a restart, and an open live
stream stays open. To cut off a leaked key at once, revoke it, set
`LIVE_TOKEN_SECRET` to a new value and restart the collector. Don't change
`VISITOR_HASH_SECRET` for this: it also makes the visitor hashes.

**Per-key rate limits.** `--rate-limit-max` / `--rate-limit-window-ms` give a key
its own budget, bucketed on the key id rather than the client IP. Keys without
one fall back to the collector's `COLLECTOR_RATE_LIMIT_*` defaults. Ingestion is
deliberately untouched: it is keyless, and keeps its own
`COLLECTOR_INGEST_RATE_LIMIT_*` budget.

**`GET /api/v1/whoami`** reports the calling key's identity so an agent (or the
MCP server) can register only the tools its capabilities permit:

```json
{
  "projectId": "3f2a…",
  "keyId": "9c41…",
  "capabilities": ["query", "query:raw"],
  "label": "replay",
  "rateLimit": { "max": 600, "windowMs": 60000 },
  "rateLimitSource": "default"
}
```

`keyId` is the key's row id, never the key itself. `rateLimit` is always the
budget actually in force; `rateLimitSource` says whether it came from the key
(`"key"`) or the collector defaults (`"default"`).

**Agent audit log.** Every authenticated request made with a key that is not the
dashboard's own session is recorded: `{ id, projectId, keyId, at, surface,
toolOrPath, params, rowCount, durationMs, status }`. Refusals (401/403) are
recorded too — they are precisely what a project owner wants to see.

- `toolOrPath` is the **route pattern** (`/api/v1/sessions/:id/events`), so rows
  group cleanly and never carry a path-embedded value.
- `params` is a bounded (512-byte) JSON document with credential-shaped keys
  (`token`, `apiKey`, `secret`, `password`, `authorization`, …) dropped, nested
  values summarized, and long strings clipped. **A key never appears in a row.**
- `surface` records **how** the request reached the collector: `http` for a plain
  HTTP read — including the `npx @uptimizr/mcp` stdio server, which is an
  ordinary HTTP client of the collector — and `mcp-http` for a tool call that
  arrived over the collector-hosted MCP transport at `/mcp` (below).
  `mcp-stdio` / `assistant` stay reserved.
- "The dashboard's own session" means a request carrying
  `x-uptimizr-client: dashboard` — the header `@uptimizr/react`'s `CollectorApi`
  sends by default, so a dashboard's panel refreshes do not drown the agent
  activity the log exists to surface. The in-browser assistant identifies itself
  as `assistant` and **is** recorded. This is a volume filter, not a security
  boundary: anyone holding the key could send the header, and anyone holding the
  key can already do everything the key allows. Set `AUDIT_DASHBOARD_REQUESTS=1`
  to record every authenticated request without exception.
- Writes are asynchronous — they happen after the response is flushed and can
  never block or fail a request.
- Rows older than `AUDIT_RETENTION_DAYS` (default `30`) are removed by a
  periodic, idempotent sweep. `0` keeps them indefinitely.

```bash
# The project's agent activity, newest first (needs a `query` key)
curl -H "x-api-key: $KEY" \
  "$COLLECTOR/api/v1/audit?since=1757000000000&limit=100"
```

| Method | Path             | Purpose                                                                          | Capability | Extra params              |
| ------ | ---------------- | -------------------------------------------------------------------------------- | ---------- | ------------------------- |
| `GET`  | `/api/v1/whoami` | The calling key's project, key id, capabilities, label and effective rate limit. | `query`    | —                         |
| `GET`  | `/api/v1/audit`  | The project's agent audit trail, newest first.                                   | `query`    | `since`, `until`, `limit` |

### Hosted MCP (`/mcp`, Streamable HTTP)

With `COLLECTOR_MCP_HTTP=1` the collector also speaks the **Model Context
Protocol** over its own HTTP surface (ADR 0051 §7), so a remote agent connects
with a URL plus a key instead of running `npx @uptimizr/mcp` locally. It is
**off by default** — without the variable the route is not registered and `/mcp`
404s. The tools, resources and prompts are exactly the stdio server's: both are
built by the same `createMcpServer()` factory in `@uptimizr/mcp`.

| Method   | Path   | Purpose                                                                | Capability |
| -------- | ------ | ---------------------------------------------------------------------- | ---------- |
| `POST`   | `/mcp` | JSON-RPC. Without `Mcp-Session-Id`, only `initialize` opens a session. | `query`    |
| `GET`    | `/mcp` | The server→client SSE stream for an existing session.                  | `query`    |
| `DELETE` | `/mcp` | End a session and release its slot.                                    | `query`    |

- **Auth on every request**, via `x-api-key` or `Authorization: Bearer <key>`
  (the bearer form is an alias accepted on this route only). Missing/unknown key
  → `401`; a key without `query` → `403`. A session id presented by a different
  key than opened it → `403`, so a leaked session id is not a credential.
- **One MCP server per session**, constructed with the key's resolved capability
  set, so a session's surface can only narrow to what its key may do.
- **Tool calls are dispatched in process** to the collector's own query routes —
  not over a loopback socket — so a tool call and the equivalent `curl` run the
  same handler, validation, project scoping and result envelope.
- **Bounded**: `COLLECTOR_MCP_MAX_SESSIONS` (default `50`, one too many → `503`),
  `COLLECTOR_MCP_SESSION_TTL_MS` (default 30 min idle), `COLLECTOR_BODY_LIMIT`
  for bodies, and the caller's ordinary per-key rate-limit budget.
- **Audited** with `surface: "mcp-http"` and the underlying route pattern as
  `toolOrPath`.

### Server settings

Beyond the settings in the sections around this one:

| Variable                  | Default   | Effect                                                                                      |
| ------------------------- | --------- | ------------------------------------------------------------------------------------------- |
| `COLLECTOR_HOST`          | `0.0.0.0` | Bind address.                                                                               |
| `COLLECTOR_CSP`           | `strict`  | Content-Security-Policy for the bundled dashboard: `strict` or `off`.                       |
| `COLLECTOR_DASHBOARD_DIR` | unset     | Path to a pre-built static dashboard (`out/`) to serve. Unset keeps the collector headless. |

The `uptimizr-collector` bin is kept for compatibility and does what `uptimizr serve` does.

### Storage backends (`COLLECTOR_STORE`)

The API is identical whichever store backs it — the dashboard, SDKs and this
reference never see the engine (ADR 0020). Select the store with
`COLLECTOR_STORE`:

| Store        | When to use                                                                                                       | Connection settings                                                                                                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `duckdb`     | **Default.** Single-file embedded store, zero services, one collector process per file.                           | `DUCKDB_PATH` (default `./data/uptimizr.duckdb`)                                                                                                                                                                      |
| `postgres`   | You already run PostgreSQL and want a multi-writer relational backend (several collector instances).              | `POSTGRES_URL` (or `DATABASE_URL`), optional `POSTGRES_SCHEMA` (`public`), `POSTGRES_POOL_MAX` (`10`)                                                                                                                 |
| `mssql`      | Your team is standardized on Microsoft SQL Server / Azure SQL and wants the same multi-writer relational backend. | `MSSQL_URL` (ADO.NET connection string) or `MSSQL_SERVER` / `MSSQL_PORT` / `MSSQL_DATABASE` / `MSSQL_USER` / `MSSQL_PASSWORD` (+ `MSSQL_ENCRYPT`, `MSSQL_TRUST_SERVER_CERTIFICATE`), optional `MSSQL_POOL_MAX` (`10`) |
| `clickhouse` | High-volume ingestion / large historical ranges (the scale tier).                                                 | `CLICKHOUSE_URL`, `CLICKHOUSE_DATABASE`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`                                                                                                                                     |
| `memory`     | Dependency-free in-memory store for local dev / E2E only.                                                         | `COLLECTOR_MEMORY_PROJECT_ID`, `COLLECTOR_MEMORY_API_KEY`                                                                                                                                                             |

Every analytics endpoint below returns **identical results** on all four SQL
stores — each aggregation is authored once against the dialect-agnostic query
layer in `@uptimizr/db` and verified by the cross-engine parity suite. On
Postgres and SQL Server the ASOF (nearest-in-time) joins behind the click↔gaze
ray, flow, reachability and navigation reads are emulated with an indexed
nearest-row lookup (`LATERAL` / `CROSS APPLY`), and the daily rollups are
recomputed at query time; SQL Server additionally stores vector columns as JSON
arrays and computes percentiles through a small T-SQL helper function. See the
[self-hosting guide](https://www.uptimizr.com/docs/deploy/collector/) for the
full walkthrough of each store.

### Ingestion

| Method | Path              | Notes                                                                                                                |
| ------ | ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/collect` | Batched events. The SDK uses `fetch` while the page is open, and `navigator.sendBeacon` (credentialed) on page exit. |

The body is `{ schemaVersion?, events, meta? }` with 1–1000 events, and the response is
`{ accepted, rejected }`. The SDK sends a batch ID in `meta.batchId`; the collector accepts it and does
not use it yet, so a batch that is sent twice is stored twice. Ingestion is keyless: every event's public `projectId` must
match (`400` otherwise) and name an existing project (`401 unknown project`). Bodies are
capped by `COLLECTOR_BODY_LIMIT` (default `1048576` bytes, `413` above it), and each
client by `COLLECTOR_INGEST_RATE_LIMIT_MAX` (default `300`) per
`COLLECTOR_INGEST_RATE_LIMIT_WINDOW_MS` (default `60000`, `429` above it).

#### Ingestion behind a proxy

While the page is open, the SDK waits for the answer to each batch, so whatever stands in front of the
collector has to answer the browser properly:

- **Every answer to the `POST` needs the CORS headers, errors included**, not only the answer to the
  `OPTIONS` preflight. The collector sends them itself. A proxy that strips them, or answers with an error page
  of its own, must add `Access-Control-Allow-Origin`. The browser hides an answer without it from the page, so it
  looks like a network error: the SDK sends the same batch again and again, it can be stored each time,
  and later events wait behind it.
- **Don't ask for a cookie.** A cross-origin `fetch` sends none, unlike `sendBeacon`, so a proxy that checks one
  refuses every batch sent while the page is open.

With `debug: true`, the SDK logs a hint after three attempts in a row without a readable answer.

### Query (read)

> Querying this API as a contributor or agent? See the
> [`query-analytics`](../.github/skills/query-analytics/SKILL.md) skill for the workflow, unit
> pitfalls, and the read-only [`@uptimizr/mcp`](../oss/packages/mcp/README.md) server. The tool
> catalog behind MCP lives in the framework-agnostic
> [`@uptimizr/agent-core`](../oss/packages/agent-core/README.md) package (one read-only entry per
> endpoint below, plus a headless provider-adapter interface and tool-calling loop), so the same
> contract drives MCP and any in-browser or headless agent without duplication (ADR 0050). That
> catalog is **generated** from the semantic metric registry in
> [`@uptimizr/metrics`](../oss/packages/metrics/README.md) (ADR 0051 §1): every read endpoint with a registry
> entry is a tool (76 today, of which 75 need only a `query` key), each carrying the metric's
> interpretation notes and caveats and an output schema covering every `format` envelope it can
> answer with (rows, `table`, `summary`).
> Adding an endpoint without a registry entry fails the build, so the
> agent surface cannot fall behind this table.
>
> Beyond tools, the MCP server exposes capability-discovery **resources** —
> `uptimizr://capabilities` (a machine-readable descriptor of event types, the tool catalog, and
> parameter semantics), `uptimizr://context` (the live project context document),
> `uptimizr://scenes` (the live scene ids) and `uptimizr://skills` (the packaged methodology
> catalog) — plus one curated **prompt per packaged skill** that drives the existing tools.
> The collector can also **host that same server itself** over MCP's Streamable HTTP transport (see
> below), so a remote agent connects with a URL and a key. See the
> [MCP guide](https://www.uptimizr.com/docs/guides/mcp/) for the full resource/prompt/tool reference.

All query endpoints take `x-api-key` and the shared params `since`, `until`
(epoch ms), and (where binned) `bins`. The aggregate endpoints also accept an
optional `session` to scope results to a single session id. The heatmap endpoints
accept an optional `scene` to scope results to one scene/area/level id (the value
passed to `setScene` / `meta.sceneId`); the pointer heatmap additionally accepts
`source` (input source, e.g. an XR controller, ADR 0011). Several endpoints accept
an optional `cameraMode` (`viewer` | `first-person`, ADR 0026) that restricts the
aggregate to sessions whose camera was an orbit/arc-rotate (`viewer`) or a
free/walkable (`first-person`) camera.

The world and gaze heatmaps additionally support **large-scene resolution** (ADR
0040): omit `cellSize` and the collector derives it from the selected scene's
registered world bounds (or, when a `region` is given, from that box) so big
scenes stay legible instead of collapsing into a few coarse voxels; pass an
explicit `cellSize` to override. A `region=minX,minY,minZ,maxX,maxY,maxZ` filter
restricts a world/gaze/position heatmap or the aggregate paths to an axis-aligned
box for drill-down, and the companion `/stats` endpoints report the **true** occupied-cell and hit
totals behind the truncated top-N voxel list (so cold spots and coverage read
correctly).

`region` also accepts the **id of a registered scene region** — `region=entrance`
instead of six numbers (ADR 0051 §2, see
[Scene regions](#scene-regions-named-places)). The collector resolves the id to
that region's stored box before the query runs, so named drill-down and ad-hoc
boxes behave identically. A region is defined within a scene, so the request must
also pass `scene=`; an id the project has never registered returns `400` (never a
silently empty result). The dashboard's 3D world heatmap also normalizes color/size to the
95th-percentile cell, so a few hotspots no longer wash out the rest of the scene.

On `/api/v1/paths`, `region` **clips** each path to the box. A camera sample is
returned when its position is inside on all three axes (edges included), so a
visitor who never enters the box returns no rows, and height counts: a box one
storey high leaves out the floor above. A visitor who leaves and comes back keeps
both visits under one `session_id`, with a jump in `ts` between them. Break the
line at that jump when you draw it, or it joins the exit to the re-entry straight
through places the visitor may not have walked. `DesireLinesView` in
`@uptimizr/react` doesn't break it: it joins all of a session's points. A jump
can also mean that the visitor stood still, because the SDK skips samples while
the camera doesn't move. A path that crosses the box between two samples returns
nothing, because no sample was taken inside.

`cellSize` keeps its default of 1 on `/api/v1/paths`, as on the position heatmap,
while a [DSL query](#query-dsl-post-apiv1query) derives it from the box or
the scene's bounds. Pass it explicitly when you compare the two, or to look into
a small box.

#### Result formats (`format=full | table | summary`)

Every aggregate endpoint in the table below accepts a shared `format` parameter
(ADR 0051 §2). It narrows nothing — it selects the **envelope** the rows come
back in. Omit it on the HTTP endpoint and nothing changes: `full` is the default
and returns exactly the bare rows it always has, which is what the dashboard
uses.

The generated **agent tools** (`@uptimizr/agent-core`, `@uptimizr/mcp`) default
to `table` instead and send it explicitly, so a model always gets the `meta`
context alongside its rows; the endpoint default is untouched by that.

`table` keeps the rows and adds a `meta` envelope, so a result is
self-describing without a second lookup:

```jsonc
// GET /api/v1/meshes/top?since=…&limit=100&format=table
{
  "meta": {
    "metric": "top_meshes",
    "range": { "since": 1757000000000, "until": 1757600000000 },
    "filters": { "limit": 100 },
    "sampleSize": { "sessions": null, "events": 9130 },
    "rows": 63,
    "truncated": false,
    "limits": { "maxRows": 1000, "maxSummaryRows": 10 },
  },
  "rows": [{ "mesh": "checkout_button", "count": 2210 }],
}
```

`truncated` is `true` when rows were left out, and when the result fills its cap exactly,
because then nothing shows whether more exist. The cap is the `limit` you send. Without one it is
the metric's own default, `limits.defaultLimit` in the registry: 25 rows for `top_meshes`, 2,000
for `position_heatmap`. That is usually far below `maxRows`, which is the most you can ask for. A
metric without a `defaultLimit` always returns all its rows, except `session_narrative`, which stops
at `maxEntries` (200 unless you set it). For `insight_movers` the limit applies to risers, fallers
and unmoved metrics separately. `summary` has no such field; its `caveats` say that there may be
more, and its `reading` says that shares and totals are of the returned rows. The bare rows of `full`
can't say it at all.

`summary` is the one to reach for from an agent: a **bounded** digest capped at
the metric's `limits.maxSummaryRows`, so a 500-bin heatmap costs the same number
of tokens as a 5-bin one. Its shape follows the metric's grain:

| Grain              | `kind`     | What you get                                                                    |
| ------------------ | ---------- | ------------------------------------------------------------------------------- |
| mesh/scene/session | `ranked`   | `top[]` (label, value, share, Wilson interval, drill hints) and a `rest` bucket |
| `bucket`           | `series`   | `first` / `last` / `min` / `max` / `trend` / `slope` over the ordered axis      |
| `bin`, `voxel`     | `clusters` | merged hotspots — centroid, extent, cells, weight, share                        |
| `project`          | `record`   | the single row, plus every rate the registry declares via `rateOf`              |

`ranked` rows run highest first unless the measure says otherwise. A signed measure
(`insight_movers`, `insight_anomalies`) ranks by magnitude, so `top` holds the biggest
moves in either direction and each `value` keeps its sign. `insight_scene_health` ranks
lowest first, so the digest leads with the scene in the most trouble. Below-sample
movers rank after every mover that cleared its minimum sample.

The `label` names its row. Different rows have different labels, save for rare cases such as a value that
is literally `(unattributed)`. Where a row is more than one mesh, scene or session, its label joins
everything that tells it apart: `door · mouse` in `mesh_sources`, `s1 · door · 2026-12-14T09:31:04.000Z`
in `rage_clicks`. A missing value among them reads `(unattributed)`, and a bare number comes with the
name of its column, as in `door · bucket 3`. Four metrics would get very long labels: `perf_by_device`,
`rendering_technology`, `aggregate_paths` and `session_trajectory`. Theirs have only the parts that this
result needs, so `Apple GPU` in one answer can be `Apple GPU · macOS` in another.

A label is for reading. To read the values one by one, use `table` or `full`. To narrow a query, use the
row's `drill` or `drillQuery` where it has one. A `drill` has only what the metric's own endpoint can
filter by, which can be less than the whole row, and `drillQuery` comes only with the query endpoint.

```jsonc
// GET /api/v1/meshes/top?since=…&limit=100&format=summary
{
  "kind": "ranked",
  "metric": "top_meshes",
  "range": { "since": 1757000000000, "until": 1757600000000 },
  "filters": { "limit": 100 },
  "sampleSize": { "sessions": null, "events": 9130 },
  "total": 9130,
  "measure": { "column": "count", "unit": "count", "additive": true },
  "top": [
    {
      "label": "checkout_button",
      "value": 2210,
      "share": 0.242,
      "shareInterval": { "low": 0.233, "high": 0.251 },
    },
    { "label": "door_left", "value": 1490, "share": 0.163 },
  ],
  "rest": { "rows": 61, "value": 5430, "share": 0.595 },
  "confidence": {
    "kind": "wilson",
    "level": 0.95,
    "note": "Shares are proportions of 9130 events; …",
  },
  "reading": "Most-interacted meshes: checkout_button leads on count with 2,210 (24.2% of 9,130), followed by door_left with 1,490 (16.3%). The remaining 61 meshes hold 59.5%. Sample: 9,130 events.",
  "caveats": ["Rows backed by fewer than ~30 events are directional only — …"],
}
```

Worth knowing before you build on it:

- **`reading` is templated, never generated.** It is assembled from the metric's
  registry column semantics (`unit`, `label`, `measure`, `rateOf`) by pure code in
  `@uptimizr/metrics` — no model is involved, so the same rows always produce the same
  sentence.
- **`sampleSize` is derived from column units.** `sessions` is the row count when
  one row _is_ a session, otherwise the sum of the first column declared
  `unit: "sessions"` (an upper bound when rows can share a session); `events` is
  the sum of the first column declared `unit: "count"`. Either is `null` when the
  metric declares nothing that could answer the question — never `0`.
- **Shares are only reported where they are true.** A measure in FPS, a ratio or a
  percentile cannot be summed across rows, so `total` and every `share` come back
  `null` and the `reading` says why. `confidence` (a 95% Wilson interval, which
  stays inside `0..1` at the small counts a long tail produces) appears only when
  the shares really are proportions of a count.
- **Clusters are merged, then named.** A `bin`/`voxel` summary merges adjacent
  occupied cells whose weight clears a density threshold (the mean weight per
  occupied cell; 8-neighbourhood for 2D bins, 26 for voxels) and ranks them by
  summed weight. Coordinates are **grid indices** — multiply by the effective
  `cellSize` to place them. Where the metric accepts `region`, each cluster also
  carries a `drill.region` hint you can send straight back — see
  [labelled clusters](#labelled-clusters) below.
- **`drill` hints are actionable.** A hint only names a filter the metric itself
  accepts, so re-issuing the query with it always narrows the result.
- An unknown `format` is a `400`. Note that `GET /api/v1/sessions/:id/events`
  has its own, older `format=json|ndjson` for the raw replay stream — that route
  is not an aggregate and is unaffected.
- `GET /api/v1/sessions/:id/narrative` (below) takes `format=full|table|text`.
  It is the only route with a `text` envelope, and it offers no `summary`: a
  narrative is already a digest, and digesting it twice would say nothing.

### Session narrative (`query:raw`)

`GET /api/v1/sessions/:id/narrative` compacts one session's raw stream into an
ordered account of what it did — scene changes, per-mesh dwell above
`minDwellMs`, interactions, frame-rate dips below `fpsThreshold`, errors,
capability changes, XR entry/exit and the end reason — with every timestamp
**relative to the session's first event** and a closing `summary` entry carrying
the totals. It is bounded by `maxEntries` (default `200`, hard cap `1000`).

It sits behind the **same two gates as the raw stream** (ADR 0003 / ADR 0051 §7):
`ENABLE_RAW_SESSION_RETENTION` on the collector **and** `query:raw` on the key;
either one missing is a `403`, and an unknown session is a `404`.

```bash
curl -H "x-api-key: $KEY" \
  "$COLLECTOR/api/v1/sessions/$SESSION/narrative?format=text&minDwellMs=2000"
```

Each entry is `{ tMs, kind, summary, refs }` — `kind` being one of `scene`,
`dwell`, `interaction`, `perf_dip`, `error`, `diagnostic`, `capability`, `xr`,
`end`, `summary`, and `refs` naming at most a mesh, a scene and a custom-event
or input-action name. A narrative is a **projection**, not the stream: it never
carries the `visitorId`, the URL or `pageMeta`, any position or ray, any
`device` field beyond the rendering engine, anything from the app-supplied
`user` descriptor, or custom-event property _values_ (only their keys). The
compaction itself is `buildSessionNarrative` in `@uptimizr/db`, so it is a pure
function you can run over events you already hold.

For agents it is exposed as the **`session_narrative`** tool, which
`@uptimizr/mcp` registers only for a key that holds `query:raw`
(`createMcpServer(client, { capabilities })`; the `uptimizr-mcp` binary reads
them from `/api/v1/whoami` at start-up).

##### Labelled clusters

A world-space hotspot reported as `centroid: [7, 2, 11]` tells a reader nothing.
When the selected scene has a registered [proxy](#scene-registry-representations)
and [regions](#scene-regions-named-places), every cluster of a world-space heatmap
(`world_heatmap`, `gaze_heatmap`, `position_heatmap`, `click_rays`,
`scene_coverage`, the error and boundary heatmaps, aggregate paths and
trajectories) is labelled with the scene's own vocabulary:

| Field         | What it is                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------- |
| `region`      | the **smallest** containing region by volume, or `null` when none contains it                   |
| `regions`     | _every_ containing region id, ascending — regions may overlap                                   |
| `nearestMesh` | a proxy mesh whose box contains the centroid, else the nearest box centre within `cellSize × 2` |
| `distance`    | world units to that mesh, `0` when its box contains the hotspot                                 |

```jsonc
// GET /api/v1/heatmaps/world?scene=lobby&format=summary
{
  "kind": "clusters",
  "axes": ["vx", "vy", "vz"],
  "clusters": [
    {
      "centroid": [7, 2, 11],
      "extent": { "min": [6, 2, 10], "max": [8, 3, 12] },
      "cells": 14,
      "weight": 2210,
      "share": 0.242,
      "region": "counter",
      "regions": ["counter", "shop-floor"],
      "nearestMesh": "checkout_button",
      "distance": 0,
      "drill": { "region": "counter" },
    },
  ],
  "reading": "3D world-space pointer heatmap: 3 hotspots over 412 occupied voxels. The densest spans 3x2x3 voxels on `checkout_button` in region `counter`, centred at (7, 2, 11) on vx/vy/vz, holding 2,210 (24.2%). …",
}
```

Notes:

- The scene is the request's `scene` filter, or the project's only registered
  scene when it has exactly one. With several scenes and no filter, nothing is
  labelled — the collector will not guess which vocabulary applies.
- **`drill.region` becomes the region id** once a region contains the hotspot,
  because `?region=<id>` resolves server-side to that region's stored box. Without
  a containing region it stays the ad-hoc `minX,…,maxZ` world box.
- **`null` is honest, not missing.** A scene with no proxy gets `nearestMesh: null`
  plus the caveat _"No proxy registered for scene `lobby` …"_; a scene with no
  regions gets `region: null` and the matching caveat. A mesh further than
  `cellSize × 2` is reported as `null` rather than guessed.
- Grids that are not world-space — the viewport pointer/UV bins (`gx`/`gy`) and
  the angular view-direction grid — carry no label fields at all.
- Labelling is `summary`-only. `full` and `table` return exactly the rows they
  always have.

**Machine-readable reference.** The collector serves an OpenAPI 3.1 document for everything below at
**`GET /api/v1/openapi.json`** — unauthenticated, because it is documentation and contains no project
data. It is generated from the same [semantic metric registry](./adr/0051-ai-first-analytics-layer.md)
as the table below, so it lists exactly the aggregations that collector can compute, with each
parameter's real validation schema and each response's row schema. The semantics OpenAPI cannot
express travel as `x-uptimizr-*` extensions per operation: `grain` (what one row is), per-column
`units`, `caveats`, `interpretation`, `source-channels`, `dimensions` and `limits`. Point an API
explorer at it, or generate a typed client
(`npx openapi-typescript <collector>/api/v1/openapi.json -o collector.d.ts`).

The table below is **generated** from the metric registry (`pnpm gen:docs`); CI fails when it drifts.

<!-- generated:registry-endpoints:start — generated by `pnpm gen:docs`; edit the metric registry, not this table -->

| Method | Path                                     | Metric                       | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ---------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/sessions`                       | `list_sessions`              | One row per session seen in the range: its id, the server-derived daily-rotating visitor hash, how many events it produced, and its first/last event timestamps. The entry point for 'what traffic did this project get' and for picking a session to drill into.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET`  | `/api/v1/sessions/:id/meta`              | `session_meta`               | The coarse descriptor for one session — start time, the device/graphics block reported at `session_start`, the scene metadata and the app-supplied anonymous user descriptor. A single-object resource read from the store, not an aggregation, and deliberately not the raw event stream.                                                                                                                                                                                                                                                                                                                                                                            |
| `GET`  | `/api/v1/sessions/:id/narrative`         | `session_narrative`          | An ordered, compacted account of what one session did — scene changes, the meshes it dwelled on, its interactions, performance dips, errors and how it ended — timestamps relative to its first event, plus a closing totals entry. A compaction of the raw per-session stream, gated on `query:raw` and raw-session retention (ADR 0003).                                                                                                                                                                                                                                                                                                                            |
| `GET`  | `/api/v1/scenes/:sceneId/representation` | `scene_representation`       | The registered proxy geometry for one scene (ADR 0014): its world bounds, up-axis and unit scale, and the named proxy boxes when one was uploaded. A metadata resource read, not an aggregation — it is what turns the voxel coordinates of the spatial metrics into named places.                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/scenes`                         | `list_scenes`                | The distinct developer-assigned scenes (ADR 0010) that saw activity in the range, with their event count and most recent activity. One row per scene; the orientation query before any scene-scoped question.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET`  | `/api/v1/timeseries`                     | `timeseries`                 | Event volume bucketed into fixed `interval`-second windows, with the average FPS of any `frame_perf` samples in the same bucket. One row per bucket: the shape of traffic with the coarse perf trend beside it.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET`  | `/api/v1/event-counts`                   | `event_counts`               | How many events of each type were recorded in the range, optionally for one scene. One row per event type. The scene-health overview: error rate, context losses, focus/visibility gaps and interaction volume all read off this single query.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET`  | `/api/v1/heatmaps/pointer`               | `pointer_heatmap`            | Screen-space pointer activity binned into a `bins × bins` grid over the normalized viewport. One row per occupied cell. Answers 'where on screen do people point and click' — the classic web heatmap, for a 3D canvas.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`  | `/api/v1/heatmaps/mesh-uv`               | `mesh_uv_heatmap`            | Interaction hits on one object binned into a `bins × bins` grid over that object's own `[0,1]` UV space (#149). One row per occupied cell. Answers 'which part of this product model gets attention', independent of where the object sits in the scene.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/heatmaps/world`                 | `world_heatmap`              | Pointer raycast hit points voxel-binned into a uniform grid of `cellSize`-sized cubes. One row per occupied voxel, busiest first. Answers 'where in the scene do people point and click' in world coordinates rather than on screen.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`  | `/api/v1/heatmaps/world/stats`           | `world_heatmap_stats`        | The un-truncated totals behind `world_heatmap` (ADR 0040 §3): how many voxels are occupied and how many hits they hold, computed with no row cap. Always a single row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET`  | `/api/v1/heatmaps/gaze`                  | `gaze_heatmap`               | Where the camera-forward (gaze) ray landed on real geometry, voxel-binned into a uniform grid (ADR 0030). One row per occupied voxel, busiest first. This is 'what did people actually look at', as opposed to what they clicked.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET`  | `/api/v1/heatmaps/gaze/stats`            | `gaze_heatmap_stats`         | The un-truncated totals behind `gaze_heatmap` (ADR 0040 §3): occupied voxels and total gaze hits, with no row cap. Always a single row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`  | `/api/v1/heatmaps/camera`                | `camera_heatmap`             | Camera forward vectors binned by spherical angle into a `bins × bins` azimuth/elevation grid. One row per occupied direction bin. The abstract 'which way did people look' dome — it needs no scene geometry, so it works even without the gaze raycast.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/coverage/view-histogram`        | `view_coverage_histogram`    | How much of the view dome each session actually looked at, bucketed across sessions (#146). One row per 25-point coverage band. Answers 'how many visitors saw less than a quarter of the product'.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET`  | `/api/v1/heatmaps/position`              | `position_heatmap`           | Camera positions binned onto the X/Z ground plane in `cellSize`-sized cells, with the mean height per cell (ADR 0026). One row per occupied cell, busiest first. The 'where do visitors stand and linger' map for a walkable scene.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET`  | `/api/v1/sessions/:sessionId/trajectory` | `session_trajectory`         | One session's ordered camera positions, oldest first (ADR 0026). One row per sampled point. The single-visitor path behind the crowd view in `aggregate_paths`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET`  | `/api/v1/paths`                          | `aggregate_paths`            | Every session's camera path binned onto the ground grid and returned as ordered, session-keyed points (#73, ADR 0037). One row per (session, sampled point). Overlaying the poly-lines makes the routes visitors actually walk self-reinforce into desire lines.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET`  | `/api/v1/coverage`                       | `scene_coverage`             | Camera _positions_ voxel-binned into a uniform 3D grid. One row per occupied voxel with its visit count. Exploration completeness and never-visited regions are computed by comparing the occupied voxels against the scene's registered bounds.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET`  | `/api/v1/camera/distance`                | `camera_distance`            | Histogram of the distance from each camera sample to a reference point (by default the world origin; pass the scene-AABB centre for a product view). One row per `bucketSize`-wide distance band. A proxy for engagement intensity — how close visitors get to the subject.                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET`  | `/api/v1/heatmaps/click-rays`            | `click_rays`                 | Each click aggregated into a ray from an origin voxel to the hit voxel, sharing the world heatmap's grid. One row per (origin voxel, hit voxel, mesh). Shows not just _what_ was clicked but _from where_ — the standpoint an interaction was made from.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/heatmaps/flow`                  | `flow_links`                 | Weighted links from a camera-direction bin to the mesh that was clicked while facing that way. One row per (direction bin, mesh), or per (standpoint voxel, direction bin, mesh) in position-aware mode. Connects where people looked from to what they acted on.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET`  | `/api/v1/meshes/top`                     | `top_meshes`                 | Meshes ranked by how many events referenced them. One row per mesh. The 3D analogue of a top-pages report: which objects in the scene draw activity.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`  | `/api/v1/meshes/sources`                 | `mesh_sources`               | The mesh leaderboard broken out by the input source that drove each interaction (#74, ADR 0011). One row per (mesh, source). Scoped to **active** interactions, so passive gaze never inflates popularity.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET`  | `/api/v1/meshes/trend`                   | `mesh_trend`                 | The active-interaction tally per mesh, bucketed into fixed `interval`-second windows (#74). One row per (mesh, bucket), oldest bucket first — the per-mesh sparkline behind the leaderboard.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET`  | `/api/v1/meshes/dwell`                   | `mesh_dwell`                 | How long each object spent on screen and near the view centre, from `mesh_visibility` summaries (#37). One row per mesh, ranked by total on-screen time. The 3D analogue of time-on-element.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET`  | `/api/v1/meshes/blind-spots`             | `mesh_blind_spots`           | Per mesh, how long it was visible against how much it was engaged with (#143). One row per mesh that was seen at least once, most-seen-yet-least-touched first. A product detail with high visibility and near-zero interaction is a blind spot.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET`  | `/api/v1/meshes/kinds`                   | `mesh_interaction_kinds`     | Per-mesh counts of each interaction _kind_ — hover, pick, click, drag, select, squeeze, grab, release, teleport (#72, ADR 0023). One row per (mesh, kind). Separates an object that is merely hovered from one that is actually picked or dragged.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/meshes/reachability`            | `mesh_reachability`          | How far each interacted mesh sat from where the visitor actually stood (#151). One row per (mesh, distance band) with the mean distance in the band. Meshes whose interactions cluster in far bands are consistently reached from an uncomfortable range.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET`  | `/api/v1/clicks/dead`                    | `dead_clicks`                | Of all clicks in the range, how many hit nothing at all (#46). Always a single row. A high dead-click share is a 3D discoverability problem: visitors click where they expect something interactive and get no response.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/clicks/rage`                    | `rage_clicks`                | Rapid repeated clicks on the same mesh inside one time window (#47) — the 'I keep clicking and nothing happens' frustration signal. One row per (session, mesh, window) that reached `minRepeats`, biggest burst first.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`  | `/api/v1/hover/dwell`                    | `hover_dwell`                | Per mesh, how long visitors lingered on an object _without clicking it_, over how many episodes, and the longest single hover (#48). One row per mesh. High dwell with few interactions flags objects that look interactive but are not.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/interactions/sources`           | `interaction_sources`        | For every interaction event that carries an input source, how many fired per (event type, source) and across how many distinct sessions (ADR 0011). One row per pairing. Turns `source` from a filter into the modality mix of the audience.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET`  | `/api/v1/input-actions/top`              | `top_input_actions`          | App-level `input_action` labels — bound keyboard chords and gamepad buttons — ranked by how often they fired, split by input source (#75, ADR 0023). One row per (action, source).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/vocabulary/custom-events`       | `custom_event_vocabulary`    | Which developer-defined `custom` event names the project actually emits, how often, over how many distinct sessions, and the union of `props` keys observed on each name with a coarse type per key (ADR 0051 §5). One row per custom-event name. This is how an agent learns that `add_to_cart` exists and carries `sku` and `qty` — nothing else in the read surface enumerates an application's own event vocabulary.                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/camera-gestures`                | `camera_gestures`            | How often visitors moved the viewpoint and for how long, per gesture kind — orbit, pan, dolly, zoom, roll, fly, navigate (ADR 0025). One row per kind. Separates deliberate navigation intent from object selection.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET`  | `/api/v1/navigation`                     | `navigation_stats`           | Per session, how far the camera travelled and how much of that travel was active rather than idle dwell. One row per session. A high segment count with low active distance flags a stuck or lost visitor.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET`  | `/api/v1/backtrack`                      | `backtrack_ratio`            | Per scene, the share of coarse-grid cell entries that re-entered an already-visited cell (#153). One row per scene. A high ratio flags a dead end, a missed cue, or a puzzle that is not reading clearly.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET`  | `/api/v1/perf`                           | `perf_summary`               | The pooled FPS headline over the range: how many `frame_perf` samples were seen and their average, minimum and median FPS. Always a single row. The quickest 'is this scene smooth' check.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET`  | `/api/v1/perf/render-scale`              | `render_scale_truth`         | The FPS headline paired with the resolution the engine actually rendered at (#71, ADR 0021). Always a single row. A scene can report a healthy frame rate only because an adaptive renderer quietly dropped the render scale below 1.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`  | `/api/v1/perf/distribution`              | `perf_distribution`          | FPS percentiles computed per session and then aggregated (ADR 0028 §1): the median across sessions of each session's p05 / p50 / p95. Always a single row. The honest smoothness headline — one visitor, one vote.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/perf/fps-histogram`             | `fps_histogram`              | How many sessions fell into each FPS band, where a session contributes a single data point — its median FPS (ADR 0028 §1). One row per `bucket`-wide band. Answers 'how many _experiences_ were smooth', not how many frames.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET`  | `/api/v1/perf/frame-time`                | `frame_time_percentiles`     | Frame cost in milliseconds, computed per session then aggregated (ADR 0028 §1): the typical frame and the tail. Always a single row. Milliseconds are the budget developers actually work in — FPS is the reciprocal.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`  | `/api/v1/perf/jank`                      | `jank_rate`                  | How often frames ran long, per session then aggregated (ADR 0028 §1): the median session's long-frames-per-window rate and the worst decile's. Always a single row. Surfaces the janky minority instead of averaging it away.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET`  | `/api/v1/perf/churn`                     | `perf_churn`                 | Does a stutter actually cost sessions (#144)? Of the sessions that ended in range, how many ended shortly after an FPS dip or a compile stall, with the cause attributed. Always a single row of aggregate counts.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/perf/by-device`                 | `perf_by_device`             | Median FPS attributed to the graphics backend, mobile flag, GPU renderer and the coarse browser/OS families derived at ingestion (ADR 0028 §2, ADR 0042). One row per device combination. Where a bimodal FPS histogram gets explained.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET`  | `/api/v1/perf/by-scene`                  | `perf_by_scene`              | Median FPS attributed to each scene, per session then aggregated (ADR 0028 §1). One row per scene. The comparison that tells you which level is expensive.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET`  | `/api/v1/heatmaps/perf`                  | `perf_heatmap`               | `frame_perf` samples voxel-binned by the camera position they were captured at (#145), with each cell's sample count, mean FPS and worst sample. One row per occupied voxel, worst-FPS-first. Answers _where_ performance degrades.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET`  | `/api/v1/perf/compile-stalls`            | `compile_stalls`             | Per compile phase, how many main-thread compile hitches happened and their total, average and worst duration (#42). One row per phase. Compilation is the biggest single source of first-interaction jank, and frame-rate averages hide it.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET`  | `/api/v1/perf/resources`                 | `resource_summary`           | The average and peak of each footprint metric over the range (#44): JS heap, submitted triangles and vertices, resident texture and geometry bytes. Always a single row — the actual cost the scene asked of the device.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/perf/resource-percentiles`      | `resource_percentiles`       | Footprint percentiles computed per session then aggregated (ADR 0028 §1): a typical (p50) and peak (p95) JS heap, texture bytes and triangle count per session, summarised as the median across sessions. Always a single row.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET`  | `/api/v1/perf/stability`                 | `stability_counts`           | GPU context losses and shader/pipeline compile stalls over the range, plus their total. Always a single row. These are the hard failures a frame-rate average cannot show — a context loss blanks the canvas, a compile stall freezes first interaction.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/graphics-diagnostics`           | `graphics_diagnostics`       | Opt-in engine diagnostics crossed by (severity, category, backend) with a rollup-aware incident total (ADR 0021 part 2). One row per combination. Surfaces validation errors, shader-compile failures and context-loss detail the engine reports.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET`  | `/api/v1/heatmaps/errors`                | `error_heatmap`              | Positioned runtime errors and engine diagnostics voxel-binned into a uniform grid (#154). One row per occupied voxel, busiest first. Reveals _where_ in the scene things break, not only when.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET`  | `/api/v1/rendering-technology`           | `rendering_technology`       | Session counts crossed by (api, backend, api version, shading language) from the always-on `session_start` graphics block (ADR 0021 part 1, ADR 0046). One row per combination — WebGPU vs WebGL2 adoption, and which shading language is in play.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/capabilities`                   | `capability_changes`         | How often the app reported a capability fallback or recovery, per (kind, from, to) (#49). One row per transition. Explains perf and visual-fidelity variance — e.g. how many sessions fell back from WebGPU to WebGL2.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET`  | `/api/v1/xr/rotation`                    | `xr_rotation`                | Per session, how fast the view turned over the camera pose stream — the angular path, the worst single jerk, and how many steps cleared the rapid-turn threshold. One row per session. A motion-sickness proxy.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET`  | `/api/v1/xr/sources`                     | `xr_sources`                 | The immersive input mix: one row per XR input source (hand, controller, gaze, transient) with its interaction count and how many sessions used it. Flat-screen sources are excluded so the split is purely XR.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET`  | `/api/v1/xr/abandonment`                 | `xr_abandonment`             | For every session that used an XR input source, its wall-clock bounds and event / interaction counts. One row per XR session. A short span with few interactions is headset drop-off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`  | `/api/v1/xr/locomotion`                  | `xr_locomotion`              | Per XR session, its locomotion-style mix — fly and navigate gestures, discrete teleports, and total time in locomotion — plus the session's wall-clock span (#148). One row per XR session. Constant smooth locomotion is a motion-sickness risk; teleport-dominant sessions are not.                                                                                                                                                                                                                                                                                                                                                                                 |
| `GET`  | `/api/v1/xr/tracking`                    | `xr_tracking_quality`        | Per session that reported a tracking transition, how much of it ran with degraded or lost spatial tracking, split by hand vs controller (#155, ADR 0048). One row per session. A session that looked fine on FPS can still have been unusable because the hands kept disappearing.                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/heatmaps/boundary`              | `boundary_heatmap`           | Where room-scale VR visitors approached their play-space boundary, voxel-binned into a uniform grid (#157, ADR 0048). One row per occupied voxel, busiest first. The 'where did people keep bumping into their guardian' map.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET`  | `/api/v1/heatmaps/boundary/stats`        | `boundary_heatmap_stats`     | The un-truncated totals behind `boundary_heatmap` (ADR 0040 §3): occupied voxels and total boundary contacts, with no row cap. Always a single row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET`  | `/api/v1/xr/boundary-contacts`           | `xr_boundary_contacts`       | For every session that touched its play-space boundary, how many approaches it made and how long it spent in the near-boundary zone (#157, ADR 0048). One row per session. Frequent contact means the physical space did not fit the experience.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET`  | `/api/v1/ar/placement/time-to-place`     | `ar_placement_time_to_place` | How long visitors took to place a model on a surface, histogrammed into `bucketMs`-wide bins (#156, ADR 0048 §1). One row per bin, one settle per data point. The felt cost of getting a 'view in your room' model down — the AR analogue of a slow add-to-cart.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `GET`  | `/api/v1/ar/placement/attempts`          | `ar_placement_attempts`      | How many place / re-place actions visitors made before committing (#156, ADR 0048 §1). One row per attempt count. `attempts = 1` is a clean first try; a long right tail is placement friction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `GET`  | `/api/v1/ar/placement/surfaces`          | `ar_placement_surfaces`      | Per coarse surface bucket — floor, wall, table, ceiling, unknown — how many settles landed there and their average committed scale (#156, ADR 0048 §1). One row per surface. Shows where visitors place models and how far off the authored size they settle.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET`  | `/api/v1/funnel`                         | `funnel`                     | An ordered, per-session conversion funnel over caller-supplied step predicates (ADR 0038): how many sessions reached each step in order. One row per step, 0-based. The OSS collector has no authoring surface, so the steps come from the caller.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET`  | `/api/v1/scene-retention`                | `scene_retention`            | Directed scene→scene links weighted by how many distinct sessions made each consecutive transition (#147), derived purely from the observed order of `scene_change` markers. One row per link, busiest first. The zero-config level funnel.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET`  | `/api/v1/load-bounce`                    | `load_bounce_funnel`         | Sessions bucketed by their initial load time, with how many bounced in each band (#152) — a bounce being a session that produced no interaction at or after its first asset load. One row per band. Turns 'slow loads cost you customers' into a number.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `GET`  | `/api/v1/variant-leaderboard`            | `variant_leaderboard`        | For a product configurator (#150): per variant — a custom event grouped by its name — how often it was viewed, over how many sessions, how many of those converted, and the mean dwell before the visitor switched or converted. With `testVariants`, also whether sessions that start with a named variant convert differently from those that start with another (`p` and `ci95`). One row per variant, ranked by views.                                                                                                                                                                                                                                            |
| `GET`  | `/api/v1/insights/baseline`              | `insight_baseline`           | What is normal for one metric in one scene. Buckets a comparable metric's headline column into days or hours over a trailing window and reduces the series to its centre (mean, median), its ordinary spread (MAD, p10, p90) and its drift (least-squares slope per bucket). One row per request: the reference distribution a single later observation should be judged against, so 'is 42 FPS bad here?' has an answer that does not depend on the reader's memory.                                                                                                                                                                                                 |
| `GET`  | `/api/v1/insights/movers`                | `insight_movers`             | What moved, ranked. For every comparable metric in scope, compares the current range with a reference range (the previous equal window by default) and ranks the differences by a robust z-score — the change divided by how much that metric normally swings, so a metric that is always volatile has to move much further than a steady one before it is called a mover. One row per metric: the top risers, the top fallers, and the ones that did not move.                                                                                                                                                                                                       |
| `GET`  | `/api/v1/insights/anomalies`             | `insight_anomalies`          | When one metric stopped behaving, and what inside it accounts for that. Walks a comparable metric's day or hour bucket series and returns only the buckets that do not belong in it: a `spike` or a `drop` when a single bucket sits more than `sensitivity` median absolute deviations from the buckets just before it, and a `shift` at the bucket where a CUSUM change-point says the level moved and stayed moved. Where the metric declares a dimension it can be split by, the row also names the dimension value holding the largest share of the excess — the difference between 'errors tripled on the 14th' and 'graphics diagnostics tripled on the 14th'. |
| `GET`  | `/api/v1/insights/significance`          | `insight_significance`       | Is that difference real? Compares one comparable metric across two windows and reports the effect, its 95% confidence interval and a two-sided p-value, with the test chosen from what the measure _is_: a two-proportion z with Wilson intervals for a declared rate, Welch's t over the per-bucket values for a level, an exact Poisson rate test for a bare count. One row per request, and a `powerNote` saying what these sample sizes could and could not have detected.                                                                                                                                                                                        |
| `GET`  | `/api/v1/insights/scene-health`          | `insight_scene_health`       | Which scene is in trouble, and why. Scores each scene 0-100 over six weighted factors — perf stability, jank, errors, dead clicks, exploration coverage and XR abandonment — each normalised against the project's own baseline over the preceding equal window. One row per scene, least healthy first, and every factor carries the metric id, the raw value, the baseline it was compared with and the weight it contributed, so the score can always be taken apart.                                                                                                                                                                                              |

<!-- generated:registry-endpoints:end -->

The read routes that are **not** registry metrics are the raw per-session event stream that replay
uses, and the two routes that describe the _calling key_ rather than the project's telemetry. None
of them aggregates anything, so none of them takes the result-envelope `format`. The events route
has its own `format=json|ndjson`, and a stray `format=` on the other two is ignored:

| Method | Path                          | Purpose                                                                                                                                                                                         |
| ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/sessions/:id/events` | Ordered raw event stream for replay. Requires **both** `ENABLE_RAW_SESSION_RETENTION` on the collector (ADR 0003) and the `query:raw` capability on the key (ADR 0051 §7); otherwise `403`.     |
| `GET`  | `/api/v1/whoami`              | The calling key's identity — project, key id, capabilities, label and the rate-limit budget in force. See [API keys](#api-keys-capabilities-rate-limits-and-the-audit-log) above.               |
| `GET`  | `/api/v1/audit`               | The project's agent-audit trail, newest first (`since` / `until` / `limit`). Needs the ordinary `query` capability. See [API keys](#api-keys-capabilities-rate-limits-and-the-audit-log) above. |

The events route returns a session by `ts`, and events with the same `ts` in the order the client sent them,
on every store (ADR 0065). `node_transform` samples come after all other events of their millisecond.
Two batches that arrive at the same time, as can happen when a page closes, are ordered by their arrival.
Events that an older version stored on Postgres, SQL Server or ClickHouse have a stable order, but not
always the original one.

The live routes are Server-Sent Events, so they authenticate with a short-lived `?token=`
from `POST /api/v1/live/token` (`{ token, expiresAt }`) rather than a key in a header. A client that
can send headers may use `Authorization: Bearer <token>` instead. A missing or expired
token is `401`, and a stream past `LIVE_MAX_CONNECTIONS` (default `200`) is `503`.

| Method | Path                        | Purpose                                                                                                                     |
| ------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/live/presence`     | `event: presence` snapshots of `{ activeSessions, activeVisitors, sessions }`. Not gated by `ENABLE_RAW_SESSION_RETENTION`. |
| `GET`  | `/api/v1/live/stream`       | `event: event` frames for every arriving event in the project. `types` is a comma-separated allow-list.                     |
| `GET`  | `/api/v1/live/sessions/:id` | The per-session tail. Needs `ENABLE_RAW_SESSION_RETENTION` and a token minted by a `query:raw` key.                         |

Without `ENABLE_RAW_SESSION_RETENTION` and a token minted by a `query:raw` key, each frame of
`/api/v1/live/stream` carries only `type`, `sessionId`, `ts` and `sceneId`. With both, it carries the
full event.

#### Tokens for one session

To replay in a browser without shipping an API key, have your backend mint a token for a single
session. It needs a `query:raw` key and `ENABLE_RAW_SESSION_RETENTION`:

```bash
curl -X POST "$COLLECTOR/api/v1/live/token" -H "x-api-key: $RAW_KEY" \
  -H "content-type: application/json" -d '{ "sessionId": "<id>" }'
# { "token": "s1.…", "expiresAt": 1765000000000, "sessionId": "<id>" }

curl -H "authorization: Bearer $TOKEN" "$COLLECTOR/api/v1/sessions/<id>/events"
```

The token reads that session's events and live tail, and presence reduced to that session. Every other
route refuses it, including the project stream. Its live streams end when it expires, and one session can
have 20 of them open.

Before you mint, check that you have a `sessionId`. Before you pass the token on, check that the answer
repeats it: an older collector ignores the body and returns a token for the whole project.

#### Refusal codes

Next to `error`, a `401` or `403` body has a `code` to branch on:

| `code`               | Status | Meaning                                                            |
| -------------------- | ------ | ------------------------------------------------------------------ |
| `unauthorized`       | `401`  | No API key or token, or an unknown key.                            |
| `token_invalid`      | `401`  | The token is malformed or not signed by this collector.            |
| `token_expired`      | `401`  | The token has expired. Get a new one.                              |
| `token_scope`        | `403`  | The token was minted for one session, and this isn't it.           |
| `missing_capability` | `403`  | The key lacks the capability the route needs, such as `query:raw`. |
| `retention_off`      | `403`  | The collector runs without `ENABLE_RAW_SESSION_RETENTION`.         |

#### Live settings

The live routes' other settings are `LIVE_WINDOW_MS` (`30000`), `LIVE_TOKEN_SECRET` (defaults to
`VISITOR_HASH_SECRET`; set a value of its own in production), `LIVE_TOKEN_TTL_MS` (`900000`) and
`LIVE_PRESENCE_INTERVAL_MS` (`2000`).

### Query DSL (`POST /api/v1/query`)

Every metric in the table above also answers to **one** endpoint. Instead of picking the route that
happens to carry the flag you need, you name the metric, the window, the filters that metric
declares and how you want the result shaped — in one validated JSON document (ADR 0051 §3).

```bash
curl -X POST -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{
        "v": 1,
        "metric": "mesh_sources",
        "range": { "since": 1757000000000, "until": 1757600000000 },
        "filters": { "scene": "lobby", "cameraMode": "first-person" },
        "limit": 20,
        "format": "summary"
      }' \
  "https://collect.example.com/api/v1/query"
```

`GET /api/v1/query?q=<url-encoded JSON>` takes the identical document in a single parameter (capped
at 8 KiB), for GET-only clients such as `@uptimizr/agent-core`'s read-only collector client. Both
forms are **reads**: they need the same `query` capability as everything above, they are audited the
same way, and they can compute nothing the canned endpoints cannot.

#### The grammar

| Field        | Required | What it is                                                                                                                        |
| ------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `v`          | yes      | Grammar version. Always `1`.                                                                                                      |
| `metric`     | yes      | A registry metric id — the `Metric` column of the table above.                                                                    |
| `range`      | yes      | `{ since, until }` in epoch milliseconds, `since` inclusive and `until` exclusive. There is no unbounded query.                   |
| `filters`    | no       | The filters that metric declares, as JSON. Names and meanings are the canned endpoint's querystring parameters.                   |
| `dimensions` | no       | Up to 3 group-by dimensions: the metric's own grain, or — for a metric with a generic tier — any subset it declares.              |
| `segment`    | no       | `{ dimension: value }` held fixed for the whole query. Extra equality filters with a name.                                        |
| `compare`    | no       | `{ range }` or `{ segment }` to measure this query against. The result comes back joined (see below).                             |
| `order`      | no       | `{ by, dir }` over a measure column of a ranked or regrouped result.                                                              |
| `explain`    | no       | `true` returns the compiled plan and its warnings instead of the rows.                                                            |
| `limit`      | no       | Row cap, at most 1000 and at most the metric's own `limits.maxRows`. Default: its `limits.defaultLimit`, or 200 when regrouped.   |
| `format`     | no       | `full` \| `table` \| `summary` — the [result envelope](#result-formats-formatfull--table--summary). **Defaults to `table`** here. |

The grammar is **closed**. There is no raw SQL, no expression language and no free-form value: every
filter is typed, every identifier is checked against the registry, and the output is bounded. Unknown
keys are rejected rather than ignored, so a typo is an error instead of a silently-dropped filter.

Two conveniences over the querystring form, because the DSL is already JSON: `filters.steps`,
`filters.variant` and `filters.conversion` take real [funnel step predicates](#funnels-apiv1funnel--caller-configured-adr-0038-78)
and `filters.testVariants` a real array rather than JSON-encoded strings, and `filters.region` takes either a registered region id or the
`[minX,minY,minZ,maxX,maxY,maxZ]` box as an array.

Rows have only the columns that the metric's registry `row` declares. Those of a regrouped query have its
`dimensions` and measures instead. Any other column that a custom `CollectorStore` returns from
`runMetric` is left out. Only column names are checked, not the values inside a declared column. The
first time this happens for a metric, the collector logs a warning with up to 20 of the names and how
many there were, never the values.

#### Two compilation tiers

A query runs on one of two compilers, and which one is a property of the **metric**, not of the
request:

- **Delegated** — the metric's _existing_ aggregation runs, so the result is byte-for-byte what its
  canned endpoint returns. Every query at a metric's own grain takes this path, and it is the only
  path a spatial heatmap or a percentile has: their measure _is_ the grain (a binning of
  coordinates, a quantile over a set), and neither decomposes onto another one.
- **Generic group-by** — a metric whose measure is a portable count or sum over promoted columns is
  recomputed at any grain it declares, by one shared `SELECT <dimensions>, <measures> … GROUP BY
<dimensions>` builder. This is what lets `top_meshes` answer "per input source" and
  `event_counts` answer "per device OS" without a new endpoint each.

The delegated tier is preferred wherever it can answer, so an unchanged query keeps returning
exactly what it always has.

##### Metrics with a generic tier

<!-- generated:registry-generic-groupby:start (pnpm gen:docs — do not edit by hand) -->

| Metric                   | Default grain          | Can also group by                                                                                                             | Measures                                   |
| ------------------------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `event_counts`           | `event_type`           | `scene`, `session`, `source`, `mesh`, `name`, `cameraMode`, `device.os`, `device.browser`, `device.engine`, `device.renderer` | `count`                                    |
| `top_meshes`             | `mesh`                 | `session`, `scene`, `source`, `event_type`, `cameraMode`, `device.os`, `device.browser`, `device.engine`, `device.renderer`   | `count`                                    |
| `mesh_sources`           | `mesh`, `source`       | `scene`, `session`, `cameraMode`, `name`, `event_type`, `device.os`, `device.browser`, `device.engine`, `device.renderer`     | `count`                                    |
| `mesh_interaction_kinds` | `mesh`, `name`         | `scene`, `session`, `source`, `cameraMode`, `device.os`, `device.browser`, `device.engine`, `device.renderer`                 | `count`                                    |
| `interaction_sources`    | `event_type`, `source` | `scene`, `session`, `cameraMode`, `mesh`, `name`, `device.os`, `device.browser`, `device.engine`, `device.renderer`           | `count`, `sessions`                        |
| `top_input_actions`      | `name`, `source`       | `scene`, `session`, `cameraMode`, `device.os`, `device.browser`, `device.engine`, `device.renderer`                           | `count`                                    |
| `camera_gestures`        | `name`                 | `scene`, `session`, `source`, `cameraMode`, `device.os`, `device.browser`, `device.engine`, `device.renderer`                 | `gestures`, `total_ms`, `avg_ms`, `max_ms` |

<!-- generated:registry-generic-groupby:end -->

Anything not in that table is computed at one fixed grain and says so: asking to group it by
something else is a `400` naming the grain it does support. `device.isMobile` is never a group-by —
it is a boolean, and would key rows as `true`/`false` on one engine and `1`/`0` on another. Filter by
it, or group by `device.os`. A session that doesn't report `cameraMode` or a `device.*` value is
counted under `null`, on every store. In a comparison, that row has an empty name.

For a metric in that table, `format=summary` names each row after the `dimensions` you sent. Two or
more are joined in that order, as in `door · macOS`, and a missing value among them reads
`(unattributed)`, as in `door · (unattributed)`. With one dimension, the `label` of a missing value is
`""`, and `reading` calls it `(unattributed)`. The `reading` also says what the rows are:
"Most-interacted meshes (grouped by device.os): macOS leads on count with 6 …". Without `dimensions`,
and for every other metric, a summary names its rows as the metric's own endpoint does.

#### Comparing two windows or two segments

`compare` runs the same query twice — with the comparison's `range`, or with its `segment`
substituted — and joins the two results on the dimension key **for you**:

```bash
curl -X POST -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{
        "v": 1,
        "metric": "top_meshes",
        "range":   { "since": 1757600000000, "until": 1758204800000 },
        "compare": { "range": { "since": 1756995200000, "until": 1757600000000 } },
        "format": "summary"
      }' \
  "https://collect.example.com/api/v1/query"
```

Each row is `{ key, label, current, previous, delta, deltaPct }`. A key present on one side only is
still a row — `previous: null` is an arrival, `current: null` a disappearance — because those are
usually the answer.

`significance` is attached **only where the data supports it**: when the measure is a count or a
session count (so a row's share of its window really is a proportion) and both windows clear the
metric's own `minSample`. It is then a pooled two-proportion _z_ test with a 95 % Wilson interval on
each share. For a mean-shaped measure (FPS, a ratio, an average duration) the field is absent and a
caveat says why — a p-value the data cannot support is worse than none. A `bucket`-grain metric
additionally gets `meta.overall`: Welch's unequal-variance _t_ test over the two windows'
per-bucket values, which is the one place these two ranges really are two samples.

`format` shapes the comparison the same way it shapes anything else: `full` is the joined rows,
`table` wraps them in the envelope that says which windows they came from, and `summary` returns
the biggest **movers** (`kind: "movers"`) with a one-sentence reading. If you named `dimensions`, it says
what the rows are, as a summary does: "Most-interacted meshes (grouped by device.os): … Biggest mover:
group `macOS`, …".

#### Checking an answer before you quote it (`explain`)

`explain: true` answers with the **plan** instead of the rows:

```jsonc
{
  "metric": "top_input_actions",
  "tier": "delegated",
  "dialect": "duckdb",
  "sql": "SELECT\n  name AS action, …", // parameters left as placeholders
  "params": [{ "name": "since", "type": "timestamp" }], // names and types only, never values
  "rowsScanned": 0,
  "sampleSize": { "sessions": null, "events": 0 },
  "warnings": ["No `input_action` events exist in this project over the selected range, …"],
}
```

The SQL can be shown because there is nothing in it to redact: every caller-supplied value is a
bound parameter, which is precisely what `explain` lets you verify. `params` therefore carries
names and logical types and never values.

`warnings` is the point of the endpoint. It covers the ways an Uptimizr answer is most often empty
and wrong:

| Warning                | When                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| Capture channel silent | One of the metric's `sourceChannels` produced nothing in the window — usually a capture dial   |
|                        | that is switched off (ADR 0012), not an absence of behaviour.                                  |
| Below the minimum      | The window holds fewer events than the metric's own `minSample`.                               |
| No spatial labels      | A binned or voxelised metric in a project with no scene proxy and no regions, so a hotspot has |
|                        | nothing to be named after.                                                                     |

`explain` doesn't run the query, so it can't say whether a cap cuts the result. Read `truncated` on
the answer for that.

`rowsScanned` is how many events of the metric's own capture channels exist in the window. No
supported engine reports true rows-scanned without a second pass, and this number answers the
question anyone actually asks; it is `null` for a metric that declares no channels.

#### Drilling in

Every row of a `format=summary` result carries `drill` (the filter values that narrow to it) and
`drillQuery` — **the whole query, narrowed, ready to send back**. Where the metric has a filter for
the dimension it goes in `filters`; where it has not (`top_meshes` has never taken a `mesh` filter)
it goes in `segment`, which the generic tier honours. Following a drill-down is a copy-paste rather
than a reconstruction, which is where the range or an already-applied scene usually gets lost.

#### Event and device filters

Two filters exist only on the generic tier, because no canned aggregation ever took them:

- **`filters.event`** — an [ADR 0038 step predicate](#funnels-apiv1funnel--caller-configured-adr-0038-78)
  (`{ type, name?, mesh? }`) used as a **cohort**: keep the sessions in which that event happened at
  least once, then compute the metric over them. "What did the people who reached checkout look at."
- **`filters.device`** — `os` and `browser` equality against the session's `session_start`, joined
  by session. Both are derived server-side from the User-Agent at ingestion (ADR 0042), so they are
  coarse families rather than versions. `gpuTier` is part of the published grammar but no connector
  reports one, so it is refused rather than silently matching nothing; group by `device.renderer`
  instead.

On a metric with no generic tier both are a `400` naming the filters it does accept.

#### Errors

A query that names something the registry does not know is a `400` carrying **every** objection, each
with a stable `code`, the path that offended and — where the answer is a closed list — what would
have been accepted. An agent should read `accepted` rather than guess again:

```json
{
  "error": "the query cannot be answered: \"top_meshes\" does not accept the filter \"scene\". It accepts `session`, `bins`, `limit`.",
  "issues": [
    {
      "code": "unsupported_filter",
      "path": "filters.scene",
      "message": "\"top_meshes\" does not accept the filter \"scene\". It accepts `session`, `bins`, `limit`.",
      "accepted": ["session", "bins", "limit"]
    }
  ]
}
```

| `code`                    | Meaning                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `unknown_metric`          | No such metric. Read the vocabulary from `GET /api/v1/openapi.json`.                      |
| `metric_not_queryable`    | A stored record (`session_meta`, `scene_representation`), not an aggregation.             |
| `unknown_dimension`       | The metric does not declare that dimension at all.                                        |
| `dimension_not_native`    | It declares it, but is not keyed by it and has no generic tier — pass it as a filter.     |
| `dimension_not_groupable` | It declares it, but the generic tier cannot render it (`device.isMobile`).                |
| `unsupported_filter`      | The metric does not accept that filter (or takes no row cap).                             |
| `missing_filter`          | A filter the metric cannot be queried without (`funnel.steps`, a trajectory's `session`). |
| `limit_too_large`         | Above the metric's registry cap.                                                          |
| `unsupported_order`       | `order.by` is not a measure column of this result, or the result has no chosen order.     |
| `unsupported_segment`     | The metric can neither filter nor group by that dimension, so it cannot hold it fixed.    |
| `unsupported_feature`     | `filters.event` / `filters.device` on a metric with no generic tier.                      |

### Conditional subscriptions (ADR 0051 §6)

Standing predicates over a registry metric, evaluated in-process and delivered over SSE and/or a
signed webhook. Not metrics — project configuration with an outbound side effect — so they are
outside the generated endpoint table above.

| Endpoint                              | Method                     | Capability               |
| ------------------------------------- | -------------------------- | ------------------------ |
| `/api/v1/subscriptions`               | `GET`                      | `query`                  |
| `/api/v1/subscriptions`               | `POST`                     | `annotate`               |
| `/api/v1/subscriptions/:id`           | `GET` / `PATCH` / `DELETE` | `query` / `annotate`     |
| `/api/v1/subscriptions/:id/events`    | `GET`                      | `query`                  |
| `/api/v1/subscriptions/:id/test`      | `POST`                     | `annotate`               |
| `/api/v1/subscriptions/stream?token=` | `GET` (SSE)                | live token (ADR 0032 §7) |

```jsonc
{
  "name": "FPS drop in lobby",
  "metric": "perf_summary", // registry id; validated against @uptimizr/metrics
  "filters": { "scene": "lobby" },
  "evaluate": { "every": "5m", "window": "1h" }, // every ≥ 1m, window ≥ 1h
  "predicate": { "kind": "threshold", "column": "p50_fps", "op": "<", "value": 40 },
  "cooldown": "1h",
  "delivery": [{ "kind": "sse" }, { "kind": "webhook", "url": "https://…", "secret": "…" }],
  "enabled": true,
}
```

Predicate kinds (closed union): `threshold` {column, op, value, minSample?}, `anomaly`
{sensitivity?}, `movers` {pct, direction?}, `new_value` {dimension}, `presence` {op, value}.
`threshold.column` must be the metric's registry `comparable.primary`; `evaluate.window` is at
least an hour, because the portable bucket series has hour/day grains only.

Bounds: 100 subscriptions per project, last 100 firings retained per subscription, at most
`COLLECTOR_SUBSCRIPTIONS_MAX_CONCURRENT` (default 4) evaluations in flight and one per
subscription. Webhook egress requires `COLLECTOR_WEBHOOK_ALLOWED_HOSTS`; a webhook `secret` is
write-only and reads carry a masked placeholder. Bodies are signed
`X-Uptimizr-Signature: sha256=<hex>` over the raw bytes, with `X-Uptimizr-Delivery` for dedupe,
and retried 3× with backoff. See the
[Subscriptions & webhooks](https://www.uptimizr.com/docs/deploy/collector/#subscriptions--webhooks)
guide.

CLI: `uptimizr subscriptions list | add --file <sub.json> | remove <id> | test <id>`, each with
`--project <projectId>` (or `UPTIMIZR_PROJECT_ID`).

### Scene registry (representations)

A scene can register a **proxy** of its geometry (per-mesh AABBs, ADR 0014) so the
dashboard's 3D heatmap draws hotspots against a recognizable backdrop. The proxy is
produced client-side by `scanSceneProxy(scene, { sceneId })` (`@uptimizr/babylon`,
`@uptimizr/three`, `@uptimizr/playcanvas`) and `PUT` under the matching `sceneId`.
Writes use a `query`-capable project API key, the same as reads.

Each proxy mesh may also carry two optional fields used for **rigid subtree
reconstruction** (ADR 0033). When a mesh has a fully-named ancestor chain,
`scanSceneProxy` records its `path` (slash-joined node names, e.g.
`"Forklift/Mast/Fork"`) and its scan-time world transform `world`
(`{ position, rotation, scale }`, canonical left-handed frame). These let replay
re-pose a whole sub-hierarchy from a single captured node's `node_transform`
stream (see `reconstructRigidSubtree` below). Both fields are emitted together or
not at all; meshes without a named hierarchy or a readable world matrix omit them,
and the proxy content hash is unchanged when they are absent.

| Method | Path                                     | Purpose                                                                             | Body / params       |
| ------ | ---------------------------------------- | ----------------------------------------------------------------------------------- | ------------------- |
| `PUT`  | `/api/v1/scenes/:sceneId/representation` | Register/replace a scene proxy. The body's `proxy.sceneId` must match the path id.  | `{ proxy, label? }` |
| `GET`  | `/api/v1/scenes/:sceneId/representation` | Fetch a scene's stored representation (proxy + bounds). `404` if never registered.  | —                   |
| `GET`  | `/api/v1/scene-representations`          | List registered scenes (summary: id, label, kind, bounds, hash) — omits proxy blob. | —                   |

Example:

```bash
curl -X PUT -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"proxy": <SceneProxy>, "label": "Main Lobby"}' \
  "https://collect.example.com/api/v1/scenes/lobby/representation"
```

### Scene regions (named places)

A proxy says what a scene _looks_ like; **regions** say what its places are
_called_ (ADR 0051 §2). A region is a labelled axis-aligned box inside a scene —
"the entrance", "the checkout counter" — giving humans, dashboards and agents a
shared vocabulary for _where_ things happen, and letting any spatial query be
drilled into a place by name (`?region=entrance`, see above).

```jsonc
{
  "id": "counter", // 1–64 chars of [A-Za-z0-9._:-], unique in the scene
  "label": "Checkout counter", // ≤ 120 chars, shown in dashboards and summaries
  "bounds": [-1, 0, 1, 1, 2, 3], // [minX,minY,minZ,maxX,maxY,maxZ], max ≥ min per axis
  "description": "Where visitors pay.", // optional, ≤ 500 chars
}
```

`bounds` is in the canonical left-handed, y-up frame of all recorded positions. In a
right-handed engine, negate both Z values and swap them.

Regions **may overlap** — a point can be inside several (the enclosing hall and
the counter within it). At most 200 regions per scene. The write **replaces the
scene's whole set**, so removing a region means leaving it out and `[]` clears
them; re-sending the same set is a no-op.

| Method | Path                              | Purpose                                                                                   | Body / params        |
| ------ | --------------------------------- | ----------------------------------------------------------------------------------------- | -------------------- |
| `PUT`  | `/api/v1/scenes/:sceneId/regions` | Declare a scene's regions, **replacing** the stored set.                                  | `{ regions: [...] }` |
| `GET`  | `/api/v1/scenes/:sceneId/regions` | A scene's stored regions (with `updatedAt`). An unregistered scene is `[]`, not `404`.    | —                    |
| `GET`  | `/api/v1/scene-regions`           | Every region in the project as `{ sceneId, regionId, label }` — the vocabulary, no boxes. | —                    |

> **Auth.** The two reads take a `query`-capable project API key, like every
> other read. The **write** takes an `annotate`-capable key — the dedicated
> metadata-write capability — so a read-only key you hand to an agent cannot
> redraw your spatial vocabulary. Mint one with
> `uptimizr new-key <projectId> --capabilities annotate`, or
> `--capabilities query,annotate` for a client that both declares regions and
> reads them back; a `query`-only key is refused with `403`.
> `uptimizr regions set` writes straight to the store the collector serves and
> so needs no key at all — it is an operator command, like `new-project`.

From an SDK (`@uptimizr/sdk-core`), next to the proxy scan:

```ts
import { registerRegions } from "@uptimizr/sdk-core";

await registerRegions(
  "lobby",
  [
    { id: "entrance", label: "Entrance", bounds: [-5, 0, -5, 5, 3, 0] },
    { id: "counter", label: "Checkout counter", bounds: [-1, 0, 1, 1, 2, 3] },
  ],
  { endpoint: "https://collect.example.com", apiKey: process.env.UPTIMIZR_ANNOTATE_KEY! },
);
```

The key passed to `registerRegions` needs the `annotate` capability, as does a scene-proxy upload.

> **Never ship the API key in a public bundle.** Event capture is deliberately
> keyless (ADR 0003), but the scene registry — proxy upload and regions alike — is
> an authenticated write. Call `registerRegions` from a build/deploy script, a
> server-side route, an internal admin tool, or a developer-only path. It is a
> one-off authoring step, not a per-page-load call.

Or over HTTP / from the CLI:

```bash
curl -X PUT -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"regions": [{"id": "entrance", "label": "Entrance", "bounds": [-5,0,-5,5,3,0]}]}' \
  "https://collect.example.com/api/v1/scenes/lobby/regions"

# Offline, straight against the store the collector serves:
uptimizr regions set lobby --file regions.json --project "$PROJECT_ID"
uptimizr regions get lobby --project "$PROJECT_ID"
```

`regions.json` is either a bare array of regions or the `{ "regions": [...] }`
envelope the endpoint takes, so one file works with both. `--project` may be
replaced by the `UPTIMIZR_PROJECT_ID` environment variable.

### Metadata: annotations, glossary, saved analyses

Numbers alone do not carry what a team knows. This is where that knowledge goes:
a note on a spike, a definition of a name only your project uses, a question
worth re-asking with the answer it got. Three small, project-scoped tables
(ADR 0051 §5):

| Table            | What it holds                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `annotations`    | Notes pinned to the project, a scene, a mesh, a region, a metric, or a period of time.        |
| `glossary`       | What a name means **in this project** — a mesh name, a scene id, a custom event, a shorthand. |
| `saved_analyses` | A titled question plus the conclusion drawn from it, so it need not be re-derived.            |

**These rows, like panels, subscriptions, scene regions and proxies, are project
metadata, not events.** Nothing on this path can write, alter or delete an analytics event —
the analytics API stays read-only and aggregate-only (ADR 0051 §9). Every write
needs a key holding [`annotate`](#api-keys-capabilities-rate-limits-and-the-audit-log);
reads need `query`. Every write is recorded in the agent audit log.

| Method   | Path                      | Purpose                                            | Capability | Body / params                                       |
| -------- | ------------------------- | -------------------------------------------------- | ---------- | --------------------------------------------------- |
| `GET`    | `/api/v1/annotations`     | The project's notes, newest first.                 | `query`    | `targetKind`, `targetId`, `since`, `until`, `limit` |
| `POST`   | `/api/v1/annotations`     | Leave a note. Answers `201` with the stored row.   | `annotate` | `{ targetKind, targetId?, since?, until?, text }`   |
| `DELETE` | `/api/v1/annotations/:id` | Remove a note. `204`, or `404` if it is not there. | `annotate` | —                                                   |
| `GET`    | `/api/v1/glossary`        | The whole glossary, ordered by term.               | `query`    | `limit`                                             |
| `PUT`    | `/api/v1/glossary/:term`  | Define (or redefine) a term — idempotent.          | `annotate` | `{ meaning }`                                       |
| `DELETE` | `/api/v1/glossary/:term`  | Undefine a term.                                   | `annotate` | —                                                   |
| `GET`    | `/api/v1/analyses`        | Saved analyses, newest first.                      | `query`    | `limit`                                             |
| `POST`   | `/api/v1/analyses`        | Save an analysis. Answers `201`.                   | `annotate` | `{ title, query, conclusion? }`                     |
| `DELETE` | `/api/v1/analyses/:id`    | Remove a saved analysis.                           | `annotate` | —                                                   |

```bash
# A note about a period of time
curl -X POST -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"targetKind":"window","since":1757000000000,"until":1757003600000,
       "text":"CDN incident — ignore the load-time spike here."}' \
  "https://collect.example.com/api/v1/annotations"

# What a mesh name means in this project
curl -X PUT -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"meaning":"the till cluster by the exit"}' \
  "https://collect.example.com/api/v1/glossary/checkout%20counter"

# A question worth keeping
curl -X POST -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"title":"Lobby FPS after the lighting change",
       "query":{"metric":"perf_summary","scene":"lobby"},
       "conclusion":"p50 fell from 58 to 41 on integrated GPUs."}' \
  "https://collect.example.com/api/v1/analyses"
```

**An annotation's target.** `targetKind` is one of `project`, `scene`, `mesh`,
`region`, `metric` or `window`. The four middle ones name something and need a
`targetId` (the scene id, mesh name, region id or metric id); `window` needs a
`since`; `project` is a standing note about everything. `since`/`until` are epoch
milliseconds, and on a read they are an **overlap** filter — a note matches when
its period intersects the requested window, and a standing note always matches.

**Who wrote it.** Every stored row carries `authorKind` (`user` or `agent`) and
`authorKeyId` (the key's row id, never the key). The collector decides
`authorKind` from the calling client, never from the payload: requests carrying
`x-uptimizr-client: dashboard` — a person clicking in a first-party UI — are
`user`; everything else holding an `annotate` key, including the in-browser
assistant writing up its own answer, is `agent`.

**Bounds.** Free text is capped at the boundary (`text` ≤ 2 000 characters,
`meaning` ≤ 500, `title` ≤ 120, `conclusion` ≤ 4 000, a saved `query` document
≤ 8 000 serialized characters), and each project holds at most 500 annotations,
200 glossary terms and 200 saved analyses. A write past a cap answers `409` —
the payload was fine, the project is full; delete something and retry.

**`query` on a saved analysis** is an opaque JSON object: the collector stores it
and does not interpret it. Put the endpoint and filters that produced the answer
in it, so the next reader can re-run what you actually ran.

**Privacy.** These rows are written by your own operators and agents, not
captured from visitors, so they are the one place in the collector that is not
machine-bounded to non-PII. They are project-scoped, readable only with that
project's key, bounded, and audited — but do not paste personal data into them
(ADR 0003).

**Agents.** `@uptimizr/mcp` exposes the same three writes as the MCP tools
`annotate`, `define_term` and `save_analysis`, plus `list_annotations`,
`list_glossary` and `list_analyses`. They are registered **only** when the
configured key holds `annotate` — the server asks `GET /api/v1/whoami` once at
start-up — so a read-only key yields a read-only server.

### Panels: what an agent leaves on the dashboard

An answer disappears when the chat closes. A **panel spec** is how it stays: a
title, the query that produced it, how to draw the result, and the one-line
reading that made it worth keeping. The dashboard loads a project's specs on
mount and renders them alongside its built-in panels (ADR 0051 §7).

**It is data, never code.** [ADR 0041](./adr/0041-runtime-panel-loading.md) can
load a remote panel _module_ at runtime, and is explicit about what that costs:
such a module runs with the dashboard's full privileges, which is why it is off
by default and guarded by an origin allowlist. A panel written by a language
model would be exactly that. So a spec is a **closed document** — a metric id, a
chart name, some column names. There is nothing to import and nothing to
evaluate, and the dashboard draws it with the panel components it already ships.
Pinning a panel widens the dashboard's trust boundary by nothing.

| Method   | Path                 | Purpose                                            | Capability | Body / params |
| -------- | -------------------- | -------------------------------------------------- | ---------- | ------------- |
| `GET`    | `/api/v1/panels`     | The project's pinned panels, **oldest first**.     | `query`    | `limit`       |
| `POST`   | `/api/v1/panels`     | Pin a panel. Answers `201` with the stored row.    | `annotate` | a `panelSpec` |
| `PUT`    | `/api/v1/panels/:id` | Replace a panel's spec, keeping its id and place.  | `annotate` | a `panelSpec` |
| `DELETE` | `/api/v1/panels/:id` | Unpin a panel. `204`, or `404` if it is not there. | `annotate` | —             |

Oldest first is deliberate: these are positions in a grid, not a feed. Listing
them newest-first would move every panel down the dashboard each time somebody
pinned one.

```json
{
  "v": 1,
  "title": "Meshes people actually touch",
  "query": { "v": 1, "metric": "top_meshes", "range": "inherit", "limit": 10 },
  "chart": "bar",
  "encoding": { "x": "mesh", "y": "count" },
  "span": 1,
  "note": "The crate outsells everything else three to one."
}
```

**`range: "inherit"`** is what keeps a pinned panel worth reading. A spec that
froze the window it was pinned at would answer the same question forever while
the dashboard around it moved; `"inherit"` means "whatever the filter bar
currently says", substituted at render time. A spec _may_ pin an explicit
`{ since, until }` instead — a note about one incident is about one window and
nothing else.

**The chart must suit the metric.** Every spec is validated twice: once for
shape (`panelSpecV1Schema`), and once against the metric registry, which answers
the question that decides whether the panel will draw anything at all.

| `chart`         | Needs                                                                                 |
| --------------- | ------------------------------------------------------------------------------------- |
| `table`         | nothing — any metric's rows can be listed                                             |
| `stat`          | a single-record result (a `project`-grain metric with no grain dimensions)            |
| `bar`           | a label column, a measure column, and a `mesh`/`scene`/`session`/`row`/`bucket` grain |
| `line` / `area` | an ordered axis column — in practice a `bucket`-grain metric                          |
| `heatmap2d`     | a `bin` grain (the metric already bins its input into a grid)                         |
| `world3d`       | a `voxel` grain (the same, in world space)                                            |

A `line` over `top_meshes` is not a crash — it is a chart with no axis to walk
along, which renders as _something_ that somebody reads as a trend a week later.
So it is refused at pin time, with `400` and the validator's issue codes
(`chart_grain_mismatch`, `unknown_encoding_column`, plus every
[query DSL](#query-dsl-post-apiv1query) code), naming the charts that would have
worked:

```bash
curl -X POST -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"v":1,"title":"Meshes over time","chart":"line",
       "query":{"v":1,"metric":"top_meshes","range":"inherit"}}' \
  "https://collect.example.com/api/v1/panels"
# 400 {"error":"the panel cannot be pinned: …",
#      "issues":[{"code":"chart_grain_mismatch","path":"chart",
#                 "accepted":["table","bar"]}]}
```

**`encoding`** names which result column feeds which channel (`x`, `y`,
`series`). Omit it and the metric's own label/axis and measure columns are used;
name a column the result does not carry and the spec is refused
(`unknown_encoding_column`).

**Bounds.** `title` ≤ 120 characters, `note` ≤ 500, each encoding column ≤ 64,
and a project holds at most **50** panels — lower than the other metadata caps
because every spec is a query the dashboard runs on every load. A write past the
cap answers `409`.

**Who pinned it.** Like the other metadata tables, each row carries `authorKind`
(`user` or `agent`) and `authorKeyId`, decided by the collector from the calling
client. An edit through `PUT` keeps the original author: whoever pinned it,
pinned it.

**Agents.** `@uptimizr/mcp` exposes `pin_panel`, `unpin_panel` and `list_panels`,
registered only for a key holding `annotate`. The dashboard's in-browser
assistant offers **"Pin as panel"** on any answer that came from a `query` tool
call — the chart is chosen from the metric's grain, the range becomes
`"inherit"`, and the answer becomes the panel's note.

```bash
curl -H "x-api-key: $KEY" \
  "https://collect.example.com/api/v1/perf?session=<session-id>"
```

> Aggregate columns (`count(*)`, percentiles, sums) come back as JSON **numbers**
> from every store. Each store coerces its driver's output at the single point
> rows leave it, and every query route serialises through the metric registry's
> row schema (ADR 0051 §2), so DuckDB, ClickHouse, Postgres and SQL Server return
> the same types — no client-side coercion is needed. The MCP server and the agent tools
> still parse string-encoded numbers, in case they are pointed at a collector that doesn't.
>
> A `null` is not a `0`: a single-row summary is still returned over a range that
> matched no samples, with its aggregate columns `null`. Read that as "no data",
> and check the row's plain count before dividing by it.

### Project context (`/api/v1/context`) — what an agent should read first

An agent that has never seen your project knows the _shape_ of this API (from the
metric registry) but nothing about _your_ project: what the scenes are called,
which regions have names, which capture channels are on, what your application
calls its own events, whether raw session reads are enabled, or how fresh the data is.
Every one of those is something it would otherwise guess.

`GET /api/v1/context` answers all of it in one read (ADR 0051 §5). It needs a
`query`-capable key, it is bounded (well under 16 KB for a typical project), and
the collector caches it per project for ~30 s.

```bash
curl -H "x-api-key: $KEY" "https://collect.example.com/api/v1/context"
```

```jsonc
{
  "project": {
    "id": "…",
    "store": "duckdb", // COLLECTOR_STORE engine behind this collector
    "schemaVersion": "1.0", // event wire format (@uptimizr/schema)
    "collectorVersion": "2.1.0",
  },
  "dataQuality": {
    "lastEventAt": 1757600000000, // epoch ms, or null for an empty project
    "sessions24h": 91,
    "events24h": 18023,
    "retention": { "rawSessions": false }, // ENABLE_RAW_SESSION_RETENTION
  },
  "capture": {
    // One entry per canonical event type, so an absence is never ambiguous.
    "channels": {
      "camera_sample": { "seen": true, "events28d": 41203 },
      "mesh_visibility": { "seen": false },
    },
  },
  "scenes": [
    {
      "id": "lobby",
      "label": "Main Lobby", // from the scene registry, or null
      "regions": [{ "id": "counter", "label": "Checkout counter" }],
      "proxy": true,
      "events28d": 12043,
    },
  ],
  "vocabulary": {
    "customEvents": [
      {
        "name": "add_to_cart",
        "count28d": 311,
        "sessions28d": 180,
        "props": { "sku": "string", "qty": "number" },
      },
    ],
    "meshes": { "count": 63, "top": ["checkout_button", "door_left"] },
    "inputActions": ["jump", "sprint"],
  },
  "definitions": { "funnels": [], "segments": [], "glossary": [] },
  "annotations": { "recent": [] },
  "metrics": {
    "available": ["top_meshes", "…"], // registry ids this collector serves
    "disabledByCapture": ["mesh_dwell"], // every source channel unseen ⇒ will be empty
  },
  "window": { "since": 1755008000000, "until": 1757600000000 },
  "generatedAt": 1757600000000,
}
```

Read it like this:

- **`scenes[].id` / `regions[].id`** are the exact values for the `scene=` and
  `region=` filters. Do not infer either.
- **`vocabulary.customEvents[].name`** are the exact names for a funnel step or a
  variant predicate; `props` gives each observed key a coarse type
  (`string` / `number` / `boolean` / `null` / `mixed`). Prop **values** are never
  reported (ADR 0003).
- **`metrics.disabledByCapture`** lists metrics whose every source channel is
  unseen. They return empty because the channel is off — say so, rather than
  reporting the zero as a finding.
- **`dataQuality.retention.rawSessions: false`** means the session timeline /
  replay endpoint is unavailable by design, not broken. The events are still stored.

Bounds: at most 40 scenes (20 regions each), 25 custom events (40 prop keys
each), 10 top meshes, 25 input actions, 10 annotations, 50 glossary entries.
`definitions.funnels` / `segments` and `annotations.recent` are present and empty
until the metadata write path stores any.

MCP clients read the same document as the `uptimizr://context` resource; the
in-browser assistant re-reads it on every message and injects a compact rendering
of it into its system prompt.

#### Custom-event vocabulary (`/api/v1/vocabulary/custom-events`)

The vocabulary block above is also a registry metric of its own, so it is a
generated agent tool (`custom_event_vocabulary`) and takes the usual
`since` / `until` / `scene` / `limit` / `format` parameters:

```bash
curl -H "x-api-key: $KEY" \
  "https://collect.example.com/api/v1/vocabulary/custom-events?since=…&limit=50"
```

```json
[
  {
    "name": "add_to_cart",
    "count": 311,
    "sessions": 180,
    "props": { "sku": "string", "qty": "number" }
  }
]
```

`count` and `sessions` are exact over the range. `props` is discovered from the
**20 most recent events per name**, so it is a vocabulary hint rather than a
schema: a key that stopped being sent long ago will be absent, and a rarely-sent
optional key can be missed. A key seen with more than one JSON kind is reported
as `"mixed"`; `"null"` means every sampled value was null.

`POST /api/v1/query` with `"metric": "custom_event_vocabulary"` returns the same rows.
In both, `limit` counts event names.

### Insights (`/api/v1/insights/*`) — baselines, movers, anomalies, significance and health (ADR 0051 §4)

Five questions come up on every look at a dashboard, and none is answerable from
a single metric: **"is this number normal here?"**, **"what changed?"**, **"when
did it go wrong?"**, **"is that change real?"** and **"which scene should I look
at first?"** All five used to be re-derived by hand (or by a model, from raw rows,
differently every time). They are now registry metrics of their own, so they are also
agent tools, OpenAPI operations and `format=summary` answers like any other read.

All five are computed the same way: one **portable bucket series** — a comparable
metric's headline column, aggregated per day or per hour — and then pure
TypeScript over it, p-values and confidence intervals included. No statistics run in SQL, so DuckDB, ClickHouse, Postgres and
SQL Server cannot disagree about what "the median" or "the MAD" means.

> **Windows are snapped down to whole buckets.** A range that ended "now" would
> otherwise end mid-day, and today's third-of-a-day would read as a collapse
> against 27 whole days — every morning. The window that was actually measured is
> echoed back in the `table` and `summary` envelopes. (`scene-health` is the one
> exception, and says why below: none of its factors is a count.)

#### `GET /api/v1/insights/baseline` — what is normal here

| Param             | Default | Meaning                                                                                   |
| ----------------- | ------- | ----------------------------------------------------------------------------------------- |
| `metric`          | —       | **Required.** The registry metric to baseline. Must have a portable bucket series.        |
| `scene`           | all     | Scope to one scene.                                                                       |
| `window`          | `28`    | Window length in days, counted back from `until`. Max 365. Ignored when `since` is given. |
| `bucket`          | `day`   | Time grain of the series: `day` or `hour`.                                                |
| `since` / `until` | —       | Epoch ms, as everywhere else. `until` defaults to the last complete bucket.               |

One row: `{ metric, scene, sampleSize, buckets, mean, median, mad, p10, p90, slope }`.

```bash
curl -H "x-api-key: $KEY" \
  "https://collect.example.com/api/v1/insights/baseline?metric=perf_summary&scene=lobby&window=28"
```

```json
[
  {
    "metric": "perf_summary",
    "scene": "lobby",
    "sampleSize": 18420,
    "buckets": 28,
    "mean": 54.1,
    "median": 55,
    "mad": 2,
    "p10": 48.3,
    "p90": 58.6,
    "slope": -0.21
  }
]
```

Read `median` as the centre and `mad` as the tolerance: a later reading more than
a few MADs away is unusual _for this scene_, one inside `p10..p90` is ordinary.
`slope` is the drift **within** the window — a baseline with a steep slope is not
a stable reference, so re-read it over a shorter window before judging anything
against it. Every statistic is `null` when the window carried no values (and
`slope` is `null` under two buckets): read `null` as "no data", never as `0`.

#### `GET /api/v1/insights/movers` — what changed

| Param                   | Default                    | Meaning                                                  |
| ----------------------- | -------------------------- | -------------------------------------------------------- |
| `scene`                 | all                        | Scope to one scene.                                      |
| `since` / `until`       | last 7 complete days       | The current range.                                       |
| `refSince` / `refUntil` | the equal window before it | The reference the change is measured against.            |
| `bucket`                | `day`                      | Time grain of the series the spread is measured over.    |
| `limit`                 | `10` (max 50)              | How many risers and how many fallers to return.          |
| `metrics`               | a curated set              | Comma-separated allowlist of metric ids to scan instead. |

One row per scanned metric:
`{ metric, dimensionValue, current, previous, delta, deltaPct, z, direction, aboveMinSample, sampleSize }`,
ordered risers → fallers → the ones that did not move.

```bash
curl -H "x-api-key: $KEY" \
  "https://collect.example.com/api/v1/insights/movers?scene=lobby&limit=5"
```

```json
[
  {
    "metric": "error_heatmap",
    "dimensionValue": null,
    "current": 412,
    "previous": 96,
    "delta": 316,
    "deltaPct": 3.2917,
    "z": 39.5,
    "direction": "down",
    "aboveMinSample": true,
    "sampleSize": 412
  }
]
```

Three things make the ranking trustworthy, and all three matter when reading it:

- **`z` is a robust score, not a percentage.** It is `delta` divided by the
  _median absolute deviation_ of the reference window's buckets, so a metric that
  swings by 30% every day has to move much further than a steady one before it is
  called a mover. Under about 2 the move is inside this metric's ordinary noise;
  over about 3 it is worth explaining.
- **`direction` is the registry's opinion, not the direction of the move.** It
  says whether a _rise_ in that metric is good (`up`), bad (`down`) or merely a
  fact (`neutral`). Combine it with the sign of `delta`: the example above is a
  rise in a `down` metric, i.e. a regression.
- **`aboveMinSample: false` is not a finding.** The delta is real arithmetic, but
  the denominator is below the metric's declared minimum, so it is not evidence.
  Those rows are kept — "we cannot tell" is a different answer from "nothing
  changed" — and always sorted below every gated mover.

**Cost is bounded.** Each scanned metric is one grouped scan, and a request scans
at most 24 of them. Without a `metrics` allowlist a curated default set is used,
so a move in a metric outside that set is not reported — name it explicitly to
include it. An allowlist longer than the cap is a `400` rather than a silently
truncated scan.

**Which metrics can be baselined or moved.** Only `comparable` metrics that have a
faithful per-bucket form. Funnels, cohort metrics and anything defined by the
relationship between _consecutive_ events (click→gaze rays, flow links,
reachability, backtracking, rage clusters, perf churn) are outside both
primitives by construction: bucketing them would change what they mean, and an
approximate baseline is worse than none. Asking for one is a `400` that names
every id that _is_ available, so a client can recover on the next call:

```json
{
  "error": "metric 'funnel' is comparable but has no portable bucket series …",
  "metric": "funnel",
  "comparable": ["ar_placement_attempts", "..."],
  "available": ["ar_placement_attempts", "..."]
}
```

#### `GET /api/v1/insights/anomalies` — when it went wrong, and what inside it did

`baseline` says what normal looks like and `movers` says that something changed
between two windows **you** chose. Neither names a day. `anomalies` walks one
metric's bucket series and returns only the buckets that do not belong in it.

| Param             | Default | Meaning                                                                         |
| ----------------- | ------- | ------------------------------------------------------------------------------- |
| `metric`          | —       | **Required.** The registry metric to score. Must have a portable bucket series. |
| `scene`           | all     | Scope to one scene.                                                             |
| `window`          | `28`    | Window length in days, counted back from `until`. Max 365.                      |
| `bucket`          | `day`   | Time grain of the series: `day` or `hour`.                                      |
| `sensitivity`     | `3`     | How far out a bucket must be, in standard deviations. 1–10; higher means fewer. |
| `since` / `until` | —       | Epoch ms. `until` defaults to the last complete bucket.                         |

One row per anomalous bucket, oldest first:
`{ metric, scene, bucketStart, value, expected, z, kind, contributor, sampleSize }`.

```bash
curl -H "x-api-key: $KEY" \
  "https://collect.example.com/api/v1/insights/anomalies?metric=error_heatmap&scene=lobby&window=28"
```

```json
[
  {
    "metric": "error_heatmap",
    "scene": "lobby",
    "bucketStart": 1718064000000,
    "value": 32,
    "expected": 2,
    "z": 1500,
    "kind": "spike",
    "contributor": { "dimension": "event_type", "value": "graphics_diagnostic", "share": 1 },
    "sampleSize": 32
  }
]
```

**Three kinds, two detectors.** A `spike` or a `drop` is one bucket far from the
buckets just before it — a rolling median and MAD over the trailing window (14
buckets at `day` grain, 168 at `hour`), with the bucket itself excluded so a big
enough spike cannot hide inside its own expectation. A `shift` is a **level that
moved and stayed moved**, found by a CUSUM over the same series; it is the case a
point detector structurally cannot see, because a release that costs 6 FPS every
day is never more than a MAD or two off on any single day. A sustained change is
therefore reported twice — once as the `shift` at its change-point, and again as
the `drop` rows for the days right after it, until the trailing window catches
up. Those are two true statements about one event, not a duplicate.

**`z` is in standard deviations.** The denominator is the trailing MAD rescaled
by 1.4826 and floored at 1% of the level, so `sensitivity: 3` means "beyond three
sigma" rather than "beyond two". (`insight_movers` reports the same ratio
_unscaled_, because there it ranks rather than thresholds — the two `z` columns
differ by that constant.)

**`contributor` says where the excess sits.** When the metric declares a
dimension it can be split by — a mesh, a source, an input action, an event type,
a scene — the collector re-reads the anomalous window grouped by that column and
reports the value holding the largest share of the excess. A `share` above ~0.8
means the anomaly _is_ that value; a share near the reciprocal of the number of
values means it was spread evenly and the cause is more likely global. It is
`null` for a metric with no such dimension, and for a `scene`-split metric on a
request already scoped to one scene (the split would return one value with a
share of 1 and cost a scan to say so).

**Cost is bounded.** One grouped scan builds the series; attribution costs **at
most three more**, whatever the data looks like — adjacent findings share one
window, and only the three most extreme windows are re-read. Quieter findings
carry `contributor: null`; narrow `since`/`until` around one to attribute it.

> A bucket with fewer than five buckets of history behind it is never judged, so
> a new project reads "no anomalies" rather than "every day is an anomaly", and
> buckets with no matching events are absent from the series rather than zero —
> a gap in capture is not reported as a drop.

#### `GET /api/v1/insights/significance` — is that difference real

`movers` ranks changes by how unusual they are. This answers the question a
robust z-score deliberately does not: **given how much data is behind each side,
could the difference have come from chance alone?**

| Param                   | Default                    | Meaning                                                                                           |
| ----------------------- | -------------------------- | ------------------------------------------------------------------------------------------------- |
| `metric`                | —                          | **Required.** The registry metric to compare. Must have a portable bucket series.                 |
| `scene`                 | all                        | Scope to one scene.                                                                               |
| `since` / `until`       | last 7 complete days       | The window under test.                                                                            |
| `refSince` / `refUntil` | the equal window before it | The window it is compared with.                                                                   |
| `bucket`                | `day`                      | Time grain. Also the unit a Welch comparison counts observations in, so a finer grain buys power. |

One row:
`{ metric, scene, a: { value, n }, b: { value, n }, effect, ci95, p, test, effectUnit, significant, powerNote }`.

**The test is chosen from what the measure is, never from the caller:**

| The measure is…                                                   | Test                                           | `effect`                    | `ci95`                                                   |
| ----------------------------------------------------------------- | ---------------------------------------------- | --------------------------- | -------------------------------------------------------- |
| a **rate** — its headline column declares a `rateOf` denominator  | two-proportion z (pooled)                      | difference of proportions   | Newcombe hybrid score, from the two **Wilson** intervals |
| a **count** with no denominator                                   | Poisson rate test (exact conditional binomial) | difference in events/bucket | normal approximation on the rate difference              |
| anything else — a level or a summed quantity (`fps`, `ms`, bytes) | **Welch's** t over the per-bucket values       | difference of means         | `effect ± t(0.975, ν) · SE`                              |

```bash
curl -H "x-api-key: $KEY" \
  "https://collect.example.com/api/v1/insights/significance?metric=dead_clicks&scene=lobby&bucket=hour"
```

```json
[
  {
    "metric": "dead_clicks",
    "scene": "lobby",
    "a": { "value": 0.166667, "n": 6 },
    "b": { "value": 0, "n": 8 },
    "effect": 0.166667,
    "ci95": [-0.185333, 0.563503],
    "p": 0.230804,
    "test": "two_proportion_z",
    "effectUnit": "ratio",
    "significant": false,
    "powerNote": "With these sample sizes the smallest difference detectable at 80% power (alpha 0.05) is about 0.4262 in the rate; a smaller true difference would usually go unnoticed here."
  }
]
```

> **Read `ci95` before `p`.** A narrow interval around a small effect is evidence
> that nothing much changed; a wide interval containing 0 is evidence of nothing at
> all, and `powerNote` tells you which of the two you are looking at — it states
> the smallest difference these sample sizes could have detected at 80% power, and
> flags any assumption the data strained (counts too overdispersed for the Poisson
> model, too few buckets for a t-test). `p` is two-sided throughout: it answers "is
> there a difference", not "is it an improvement".

Three things worth knowing before quoting a number from here:

- **Welch counts buckets, not events.** `n` is the number of days (or hours)
  compared. Consecutive frame samples inside one day are anything but
  independent, and treating them as `n` would manufacture a p-value of `1e-40`
  for drift any observer can see is ordinary.
- **Two windows, not two segments.** A device-versus-device contrast needs the
  series split by a promoted dimension, which is not available yet. Passing
  `segment` or `refSegment` is a `400` that names the window parameters rather than
  a p-value for the wrong comparison. To judge a variant's conversion, read `p` and
  `ci95` on the [variant leaderboard](#variant-leaderboard-apiv1variant-leaderboard--configurators-150).
- **Significance is not importance.** A large enough sample makes a difference of
  no consequence significant. `effect` and `effectUnit` are what say whether it
  matters.

#### `GET /api/v1/insights/scene-health` — which scene is in trouble, and why

One score per scene, and — more usefully — the six numbers it was built from.

| Param             | Default            | Meaning                                                               |
| ----------------- | ------------------ | --------------------------------------------------------------------- |
| `scene`           | the busiest scenes | Score one scene instead of a bounded top-N.                           |
| `window`          | `7`                | Window length in days. Max 90. Ignored when `since` is given.         |
| `since` / `until` | —                  | Epoch ms. `until` rounds **up** to a whole bucket (see below).        |
| `bucket`          | `day`              | Time grain each factor's series is bucketed at.                       |
| `limit`           | `5` (max 10)       | How many scenes to score when none is named.                          |
| `weights`         | the declared ones  | JSON object overriding per-factor weights, e.g. `{"error_rate":0.5}`. |

One row per scene, least healthy first:
`{ scene, score, factors: [{ id, metric, raw, baseline, score, weight, unit, note }], sampleSize, since, until }`.

| Factor            | Metric           | Raw value                             | Good is | Weight |
| ----------------- | ---------------- | ------------------------------------- | ------- | ------ |
| `perf_stability`  | `perf_summary`   | 5th-percentile FPS                    | higher  | 0.25   |
| `error_rate`      | `error_heatmap`  | errors + diagnostics per session      | lower   | 0.25   |
| `jank_rate`       | `jank_rate`      | long frames per sampled perf window   | lower   | 0.20   |
| `dead_click_rate` | `dead_clicks`    | share of clicks that hit nothing      | lower   | 0.15   |
| `coverage`        | `scene_coverage` | positioned camera samples per session | higher  | 0.10   |
| `xr_abandonment`  | `xr_abandonment` | interactions per XR session           | higher  | 0.05   |

**The score is a comparison, not a grade.** Every factor is normalised against
**the project's own baseline over the preceding equal window** — the same robust
centre-and-spread `movers` ranks with. A factor exactly at the project norm scores
**50**; four robust deviations better scores 100, the same distance worse scores 0. A project where every scene is equally bad therefore reads 50 everywhere,
which is the honest answer to "which scene should I look at first".

```bash
curl -H "x-api-key: $KEY" \
  "https://collect.example.com/api/v1/insights/scene-health?window=7&limit=3"
```

```json
[
  {
    "scene": "lobby",
    "score": 27.5,
    "factors": [
      {
        "id": "perf_stability",
        "metric": "perf_summary",
        "raw": 19.4,
        "baseline": 47.1,
        "score": 0,
        "weight": 0.25,
        "unit": "FPS",
        "note": "The 5th-percentile FPS of the scene's sampled frames — how bad it gets, not how good it usually is. …"
      }
    ],
    "sampleSize": 214,
    "since": 1757376000000,
    "until": 1757980800000
  }
]
```

Every factor is traceable in one hop: `metric` names the endpoint that explains
it, `raw` is what that metric produced, `baseline` is what it was compared with,
and `weight` is how much of the headline it carried. A factor with `score: null`
could not be measured — its `note` says why — and is excluded from the weighted
mean rather than folded in as an average.

> **This is the one insight window that includes the bucket in progress.**
> `baseline` and `movers` floor `until` down to the last complete bucket because
> they report counts. Every health factor is a rate or a percentile, and a
> partial bucket gives half the numerator _and_ half the denominator — so
> flooring here would only make the score answer about yesterday. The window
> actually measured is echoed as `since` / `until` on every row.

Two more things worth knowing:

- **Default weights are a judgement, and they are declared** in the registry
  entry (so they appear in `capabilities` and in the generated tool catalog)
  precisely so they can be argued with. `weights` overrides any of them;
  factors the object does not name keep their default, and an unknown factor id
  is a `400` listing the ones that exist.
- **Two factors are honest approximations**, named as such in every row's `note`:
  `coverage` is camera samples per session, not a voxel-coverage percentage (that
  needs the registered scene bounds, which have no portable per-bucket form), and
  `jank_rate` is the pooled long-frame rate, while the `jank_rate` metric's own
  endpoint reports a per-session median. Both are only ever read against the
  project's own baseline, never as absolutes.

### Scheduled agent reports (`uptimizr agent report`)

A weekly digest should not need someone to open a chat. `uptimizr agent report`
runs the headless agent loop **once**, from your shell, against this same query
API, and writes Markdown to a file, stdout or a signed webhook (ADR 0051 §6):

```bash
# A read-only key is all it needs
uptimizr new-key <projectId> --capabilities query --label "weekly-report"

export UPTIMIZR_COLLECTOR_URL=https://collect.example.com
export UPTIMIZR_API_KEY=utk_…            # the query-only key
export UPTIMIZR_AGENT_API_KEY=sk-ant-…   # your own provider key

uptimizr agent report --skill weekly_scene_health --scene lobby --window 7d \
  --out report.md --json report.json --webhook https://hooks.example.com/uptimizr
```

| Flag                | Meaning                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--skill <name>`    | The investigation to run (required): `attention_hotspots`, `conversion_investigation`, `performance_regression_triage`, `weekly_scene_health`, `xr_comfort_audit`. `--list-skills` prints them with the metrics each reads. |
| `--scene <id>`      | Scope the report to one scene (required by `attention_hotspots`).                                                                                                                                                           |
| `--window <NdNhNw>` | Window counting back from now (`24h`, `7d` default, `2w`), or `--since`/`--until` in epoch ms.                                                                                                                              |
| `--out <file\|->`   | Markdown destination; default `-` (stdout).                                                                                                                                                                                 |
| `--json <file\|->`  | Structured report: every tool call with arguments, duration and outcome, plus token usage when the provider reports it.                                                                                                     |
| `--webhook <url>`   | `POST {markdown, report}` to an `http(s)` URL.                                                                                                                                                                              |
| `--max-steps <n>`   | Cap on provider turns (default `8`).                                                                                                                                                                                        |
| `--dry-run`         | Print the exact prompt and tool list; call no provider.                                                                                                                                                                     |

Configuration is read from the environment only and never persisted:
`UPTIMIZR_COLLECTOR_URL`, `UPTIMIZR_API_KEY`, `UPTIMIZR_AGENT_PROVIDER`
(`anthropic` | `openai` | `scripted`), `UPTIMIZR_AGENT_MODEL`,
`UPTIMIZR_AGENT_API_KEY`, `UPTIMIZR_AGENT_ENDPOINT`, `UPTIMIZR_WEBHOOK_SECRET`.
The provider key is never logged, echoed or written into a report.

The system prompt is seeded with the `/api/v1/context` document above, so the run
uses your real scene ids and custom-event names; a collector too old to serve it
degrades silently. Every report ends with a **Method** section listing the tool
calls and their arguments, which is what keeps an unattended, model-written
document auditable.

Webhook deliveries carry `X-Uptimizr-Signature: sha256=<hex HMAC-SHA-256 of the
raw body>` keyed with `UPTIMIZR_WEBHOOK_SECRET`, plus a unique
`X-Uptimizr-Delivery` id — verify over the raw bytes, before parsing, with a
constant-time comparison. Exit codes: `0` success, `1` usage/configuration,
`2` provider or delivery failure, `3` report produced but incomplete.

Scheduling is yours — cron, a systemd timer or a GitHub Action. A copy-pasteable
weekly workflow is in the
[collector deployment guide](https://www.uptimizr.com/docs/deploy/collector/#scheduled-agent-reports).

### Funnels (`/api/v1/funnel`) — caller-configured (ADR 0038, #78)

A **funnel** counts how many sessions reach each step of an ordered sequence of
events — e.g. _opened the scene → orbited the camera → clicked the product_. The
collector computes the aggregation; it does **not** author or store funnel
definitions. The OSS dashboard is a passive viewer with no configuration surface
(ADR 0038), so the **caller supplies the steps on every request** (CLI, a seed
script, or the hosted product). Step authoring, persistence, and the saved-funnel
panel live in the hosted product.

`steps` is a URL-encoded JSON array of **2–20** step predicates over the wide event
table:

| Field   | Required | Matches                                                             |
| ------- | -------- | ------------------------------------------------------------------- |
| `type`  | yes      | the event type (e.g. `camera_sample`, `mesh_interaction`, `custom`) |
| `name`  | no       | a gesture/interaction kind or custom-event name                     |
| `mesh`  | no       | a single object name                                                |
| `label` | no       | presentation-only; ignored by the query                             |

**Semantics** — sequential, first-touch, monotonic: step 0 is a session's first
matching event; a session reaches step _N_ iff it has an event matching step _N_'s
predicate at a timestamp **at or after** the first time it reached step _N−1_.
Out-of-order events therefore don't count, and a step can never report more
sessions than the step before it.

```bash
STEPS='[{"type":"camera_sample"},{"type":"mesh_interaction","name":"pick","mesh":"product"}]'
curl -H "x-api-key: $KEY" \
  --get "https://collect.example.com/api/v1/funnel" \
  --data-urlencode "steps=$STEPS" --data-urlencode "scene=lobby"
# → [{ "step": 0, "sessions": 128 }, { "step": 1, "sessions": 37 }]
```

From the client:

```ts
const rows = await api.funnel(
  [{ type: "camera_sample" }, { type: "mesh_interaction", name: "pick", mesh: "product" }],
  { scene: "lobby" },
);
```

### Scene retention (`/api/v1/scene-retention`) — canned preset (#147)

A **zero-config** complement to the caller-authored funnel above, aimed at the
"level 1 → level 2 → level 3 retention" case. It is built directly from
`scene_change` markers (ADR 0010) — each marker's envelope `sceneId` is the scene
now active — so a session's ordered scene targets are the levels it moved through
and **no steps need authoring**.

**Semantics** — for each session, its `scene_change` targets are ordered by time;
every **consecutive pair** is a directed link `from_scene → to_scene`. A link's
weight is the number of **distinct sessions** that made that transition, so it
reads as level-to-level retention. A session with a single `scene_change`
contributes no link (there is no "from"). Results are ordered busiest-first and
capped by `limit` (default 100). There is deliberately no `scene` filter — the
value is the cross-scene flow.

```bash
curl -H "x-api-key: $KEY" \
  --get "https://collect.example.com/api/v1/scene-retention" --data-urlencode "limit=50"
# → [{ "from_scene": "lobby", "to_scene": "gallery", "sessions": 128 },
#    { "from_scene": "gallery", "to_scene": "checkout", "sessions": 37 }]
```

From the client:

```ts
const links = await api.sceneRetention({ limit: 50 });
// → [{ from: "lobby", to: "gallery", sessions: 128 }, …]
```

The dashboard renders this as the **Scene retention funnel** panel (grouped
scene → scene bars with drop-off) — a built-in `PanelDefinition` in
`@uptimizr/react`, registered like every other panel (ADR 0036).

---

### Load → bounce funnel (`/api/v1/load-bounce`) — derived (#152)

Slow first loads quietly kill 3D sessions. This endpoint buckets sessions by the
**load time of their initial `asset_load`** (`loadMs`, read from the event payload)
and reports, per band, how many sessions **bounced** — produced no meaningful
interaction (`pointer_*`, `mesh_interaction`, or `camera_gesture`) **at or after**
that load. It is derived entirely from existing events, so there is **no schema
change** and nothing to instrument beyond the standard collector.

Bands are the **upper bounds in milliseconds**, ascending, supplied as a CSV in the
`bands` param; they default to `[1000, 3000, 5000]`, which yields four bands
(`<1s`, `1–3s`, `3–5s`, `≥5s`). Each row is `{ band, sessions, bounced }` where
`band` is the band's lower bound in ms (`0` for the first). Band **labels** are owned
by the client (the dashboard panel), keeping the DB label-free like funnel steps.

```bash
curl -H "x-api-key: $KEY" \
  --get "https://collect.example.com/api/v1/load-bounce" \
  --data-urlencode "bands=1000,3000,5000" --data-urlencode "scene=lobby"
# → [{ "band": 0, "sessions": 90, "bounced": 12 }, { "band": 1000, "sessions": 44, "bounced": 9 }, …]
```

From the client:

```ts
const rows = await api.loadBounce({ bands: [1000, 3000, 5000], scene: "lobby" });
```

The OSS dashboard ships a **Load → bounce funnel** panel that renders these bands
with a bounce-rate bar per band.

---

### Variant leaderboard (`/api/v1/variant-leaderboard`) — configurators (#150)

A **variant → conversion leaderboard** ranks the variants of a 3D product
configurator — colour, material, or trim swaps your scene emits as `custom` events
— by how much attention each gets and how well each converts. A variant is a
`custom` event grouped by its promoted `name` column (the `props`/payload blob is
not a queryable column, so grouping is by name). Like funnels, the collector only
computes the aggregation — it authors nothing.

Per variant the endpoint returns:

| Column                | Meaning                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `variant`             | the custom-event `name` (the variant identifier)                                                                                                                                                       |
| `views`               | total matching events                                                                                                                                                                                  |
| `sessions`            | distinct sessions that viewed it                                                                                                                                                                       |
| `conversions`         | distinct sessions that fired the success event at/after first viewing it (0 without one)                                                                                                               |
| `avg_dwell_ms`        | mean dwell from each view to the next boundary — a later _different_ variant view **or** (when configured) a conversion; views with no later boundary are excluded, so `0` means "no measurable dwell" |
| `started_sessions`    | sessions whose first variant in `testVariants` was this one, without those that converted before it; `null` for a row that isn't tested                                                                |
| `started_conversions` | how many of those converted                                                                                                                                                                            |
| `rest_sessions`       | the same for sessions whose first variant in `testVariants` was another one                                                                                                                            |
| `rest_conversions`    | how many of those converted                                                                                                                                                                            |
| `p`                   | two-sided p-value for "sessions that start with this variant convert like the rest", or `null` (see below)                                                                                             |
| `ci95`                | 95% interval of `started_conversions / started_sessions` minus `rest_conversions / rest_sessions`, as `[lo, hi]` in proportions; `[null, null]` whenever `p` is `null`                                 |

Two optional single-predicate params reuse the funnel-step shape (`type` /`name` /
`mesh` equality), and a third names the variants to test:

- **`variant`** — selects which events count as variant views. Default
  `{ "type": "custom" }` (every custom event, grouped by name).
- **`conversion`** — the "success" event for the conversion rate. Omit it and
  `conversions` is `0` for every row (views-only).
- **`testVariants`** — a JSON array with the names of 2 to 50 different variants to
  test against each other. Without it, `p`, `ci95` and the four counts are `null`. A
  list the test can't use is a `400`: one name, a name twice, no `conversion`, or a
  name whose events the `conversion` matches too. So is `format=summary`, and `compare`
  on the query endpoint, because both leave the test out: use `table` or `full`, and
  send one query per range. A long list can exceed what a URL may hold; send that one
  to `POST /api/v1/query` instead.

**Conversion rate** is derived client-side by `CollectorApi.variantLeaderboard` as
`conversions / sessions` (ordered and session-based: the success event must occur at
or after the session first saw the variant). Rows are ranked by `views` (then variant
name); `limit` defaults to 50.

```bash
CONV='{"type":"custom","name":"add_to_cart"}'
curl -H "x-api-key: $KEY" \
  --get "https://collect.example.com/api/v1/variant-leaderboard" \
  --data-urlencode "conversion=$CONV" --data-urlencode "scene=shop" \
  --data-urlencode 'testVariants=["red","blue"]'
# → [{ "variant": "red", "views": 128, "sessions": 96, "conversions": 41, "avg_dwell_ms": 5200,
#      "started_sessions": 70, "started_conversions": 34, "rest_sessions": 62, "rest_conversions": 17,
#      "p": 0.012742, "ci95": [0.045252, 0.360731] }, …]
```

**Does starting on a variant make a difference?** Name the variants to compare in
`testVariants`, together with a `conversion`. `p` and `ci95` then test sessions that
**start** with a variant against **the rest**: the sessions that start with another
named one. In the response above, 34 of the 70 sessions
that started with `red` converted, and 17 of the 62 others: sessions that start on
`red` convert between 5 and 36 percentage points better. Read `ci95` before `p`:
an interval that contains 0 means the data doesn't separate the variant from the
others.

- **Report a variant when it's shown**, to everyone who sees it, and name only such events. If a
  variant is reported only on purchase, the test finds a winner that isn't there, and nothing in the
  data reveals it.
- **The start, not every view.** Each session counts for the first _named_ variant it saw. Other events
  play no part. `conversions / sessions` is about everyone who viewed the variant, so the two can
  differ, even in direction. Comparing viewers with non-viewers would mislead: whoever buys early
  never sees the other variants, which makes each of those look worse than it is.
- **Not a verdict on the variant itself.** When visitors move through variants in a set order, a carousel
  for instance, the test can credit one variant for the variant that follows it. For a verdict on the
  variant itself, keep each session on one variant.
- **Randomise the starting variant.** If every session starts on the same default, every `p` is `null`:
  such data can't say which variant is better to start on. Without a random start, a small `p` is no
  proof of a cause either. People who arrive on one variant, through an ad for instance, may differ
  from the others.
- **Who is left out.** Sessions that converted before their first named variant are on neither side, and
  neither are sessions that saw two named variants first in the same millisecond. A conversion in the
  same millisecond as the variant counts as after it. The test only sees what you ask for: a `since`
  in the middle of a session, or a `scene` or `cameraMode` filter, can hide an earlier conversion or
  an earlier variant.
- **The rest, not a rival.** Two variants that both beat the rest aren't shown to differ from each
  other. The rest includes named variants whose row `variant.name` or `limit` leaves out. With two
  names, it is the sessions that started with the other one.
- **When `p` and `ci95` are `null`.** The variant isn't named, one side is empty, or there is too little
  data (an expected count below 5). A `null` means "can't tell", never "no difference". For a variant
  that isn't named, the four counts are `null` too. A name that never occurs has no row, so check
  the spelling.
- **Every row is its own test.** Where the starting variant makes no difference, about 5% of the tested
  rows still show `p` < 0.05. That is one in twenty variants. Decide which variants to compare
  before you look at the result.

The test is a pooled two-proportion z with a Newcombe interval, the same pair
`insight_significance` uses for a rate.

From the client:

```ts
const rows = await api.variantLeaderboard(
  { conversion: { type: "custom", name: "add_to_cart" } },
  { scene: "shop" },
);
// rows[0] → { variant, views, sessions, conversions, avgDwellMs, conversionRate }
```

The client doesn't take `testVariants` yet. Call the endpoint, the `query` endpoint or the
`variant_leaderboard` agent tool for the test.

The dashboard's **Variant → conversion leaderboard** panel loads the ranked variants
with no success event selected, then lets the viewer pick one from an in-panel
dropdown (its options are the discovered variant names) to reveal per-variant
conversion rates — no authoring surface, no schema change.

---

## 5. Extending the dashboard (custom panels)

The dashboard is assembled from **panels** — each built-in panel (pointer heatmap,
top meshes, the 3D view-direction dome, …) is a plain `PanelDefinition` object from
[`@uptimizr/react`](../oss/packages/react/README.md), and you register your own the
same way (ADR 0036).

A panel declares what data it needs and how to render its body; the dashboard host
supplies the chrome, the grid slot, the query client, the active filters, and the
live layer through a single `PanelContext`. The contract is powerful enough to
express every built-in panel — a list, a 2D canvas heatmap, or a client-only
Babylon 3D scene.

```ts
import { definePanel } from "@uptimizr/react";

export const myPanel = definePanel<MyData>({
  id: "my-panel",
  title: "My panel",
  subtitle: "What it shows", // string, or (ctx) => string
  span: 1, // 1 = half width, 2 = full width
  surfaces: ["overview", "session"], // default ["overview"]
  clientOnly: false, // true to skip SSR (canvas / Babylon)
  enabled: (ctx) => ctx.capabilities.hasFirstPerson, // optional gate
  load: (ctx) => ctx.api.topMeshes({ ...ctx.params, limit: 25 }, { signal: ctx.signal }),
  render: ({ data, ctx }) => <MyView rows={data} ctx={ctx} />,
});
```

`load(ctx)` runs when the panel is about to scroll into view for the first time, and again whenever the filters, surface, or
inspected session change. The host tracks `loading` / `error` and aborts `ctx.signal` when a load is
superseded; pass the signal to every read so the request is cancelled too. A panel that is off
screen or collapsed doesn't load; it catches up when it is visible again. Omit
`load` for panels that self-fetch inside `render`. `render` returns the panel **body
only** — the host wraps it in the card and grid cell.

The `PanelContext` carries everything a panel needs: `api` (a shared `CollectorApi`),
`baseUrl` / `apiKey`, the resolved `params`, raw `filters`, `surface` / `sessionId` (plus the
optional `session` metadata of the inspected session — its recorded scene and camera type — so a
panel such as the walked path can gate on how the session was captured), range-derived
`capabilities`, host `actions` (`selectSession`, `setTimeRange`, `setFilters`, and the optional
`clearTimeRange` that undoes a brush), the realtime `live` layer (`presence`, `enabled`, `status`,
`sceneId`, `subscribe(handler)`), and the resolved per-panel `settings` (see below). A definition
may also set `collapsible` / `defaultCollapsed` for the host chrome.

**Portable panels consume the data seam, not the transport.** All data must flow through
`ctx.api` / `ctx.live` so a host that backs `ctx.api` (e.g. a hosted product that reads
through its own cookie-authed API and leaves `baseUrl` / `apiKey` empty) can reuse every
built-in panel unchanged. `baseUrl` / `apiKey` are a raw escape hatch for bespoke embeds
only — the OSS catalog never reads them (a static test enforces this). Beyond the query
methods, `CollectorApi` exposes two seams for session replay:

- `sessionEvents(sessionId)` → the session's ordered raw events (the replay backfill; hits
  `GET /api/v1/sessions/:id/events`).
- `liveSession(sessionId, handler, options?)` → a subscription-style per-session live tail
  mirroring `ctx.live.subscribe`; returns an unsubscribe function. Each `CollectorApi`
  implementation owns its own connection details (auth, `withCredentials`), so a host tails
  however its transport works.
  - `options.onReset` fires before each (re)connection. The connection then starts with the
    session's recent events, so clear what you collected. If those leave a gap after what this client
    last delivered or returned from `sessionEvents()`, it starts with the whole session instead. No
    event comes twice within a connection.
  - `options.onState` reports `{ status, gated, count }`. `gated` means the collector refused the tail
    with a `403`, the only answer that isn't retried. `status` returns to `idle` when the session has
    ended.

A `CollectorApi` shares a GET that is already in flight: panels that ask for the same URL on
the same refresh get one request, each with its own copy of the result. It also keeps each
scene's representation (`sceneRepresentation`, the 3D backdrop) for 60 s, and a missing one
for 30 s, because every 3D panel asks for every scene's on each refresh. Build one client per
connection and share it, as the provider does, so panels share these too.

Every read method takes `{ signal }` as its last argument, after the query params:
`api.sessions(params, { signal })`, `api.sessionMeta(id, { signal })`. When the signal aborts, the
call rejects at once and the HTTP request is cancelled, unless another caller is still waiting for
the same one.

### Per-panel settings & visibility (ADR 0039)

A panel can declare typed `settings` that a viewer tunes at runtime from the panel's
"⚙" menu — a clamped `number` (slider), a `boolean` (toggle), or a `select` (enum):

```ts
export const floorPlanPanel = definePanel({
  id: "floor-plan",
  title: "Floor-plan heatmap",
  settings: {
    cellSize: { type: "number", label: "Cell size", default: 1, min: 0.25, max: 5, step: 0.25, unit: "m" },
  },
  // ctx.settings.cellSize is typed `number`, defaulted + clamped by the host.
  load: (ctx) => ctx.api.cameraPositionHeatmap({ ...ctx.params, cellSize: ctx.settings.cellSize }),
  render: ({ data, ctx }) => <FloorPlanView bins={data} cellSize={ctx.settings.cellSize} />,
});
```

The host resolves `ctx.settings` (declared defaults overlaid with the viewer's saved overrides,
clamped/validated) and re-runs `load()` whenever a value changes. Every panel also gets a hide
("×") action and is restorable from a "Hidden panels" bar. Both visibility and settings persist
per surface in `localStorage` by default; embeds can plug in their own `PanelStateStore`.

Under live traffic, the visible panels with a `load()` auto-refetch on the **overview** surface as
events arrive, at most every 5 seconds. In the **session** drill-down of a session that is still live,
the visible panels refetch when new events for that session arrive, at most every 5 seconds. A panel
that needs each event as it happens subscribes via `ctx.live.subscribe(...)` and, in a session, reacts
to events where `event.sessionId === ctx.sessionId`.

Panels are registered at **build time** by appending to the `builtinPanels` array in
the dashboard's `src/panels/registry.tsx`; the `PanelHost` filters by surface and each
panel's `enabled` gate and renders the bodies into the grid — no manual placement in
`page.tsx`. Every analytics panel the dashboard shows is a catalog entry; the page itself
mounts only the shell (connection form, filters, scene selector, session inspector, and the
bespoke Session Replay / Live Presence positions).

The portable `ossPanelCatalog` includes the two live surfaces (ADR 0049):
`livePresencePanel` (overview "Live now" roster + event feed) and `sessionReplayPanel`
(the session-surface birdview replay, Babylon-backed and exported directly as
`SessionReplayView` from `@uptimizr/react/panels-3d`). A host that renders a catalog
panel's view itself can pass the dashboard `PanelHost`'s `exclude` prop to suppress the host-driven
copy. The per-session live-follow hook `useLiveSession` (with `LiveStatus` /
`LiveSessionState`) is exported from `@uptimizr/react` for panels that drive their own tail.

### Loading panels at runtime (ADR 0041)

The dashboard can also discover and load panels from a **remote manifest at runtime**, so a
self-hoster adds a panel without rebuilding. It uses the same `PanelDefinition` contract — a panel
module you can `import()` in the browser. Runtime loading is **off by default**; enable it with a
build-time env var:

```bash
# One manifest, or a comma-separated list.
NEXT_PUBLIC_PANELS_MANIFEST_URL="https://panels.example.com/uptimizr.panels.json"
# Optional comma-separated allowlist of module origins.
NEXT_PUBLIC_PANELS_ALLOWED_ORIGINS="https://panels.example.com"
```

A manifest lists panel modules and the contract major each targets
(`PANEL_CONTRACT_VERSION` from `@uptimizr/react`):

```json
{
  "version": 1,
  "panels": [
    {
      "id": "co2-budget",
      "url": "https://panels.example.com/co2-budget.js",
      "contract": 1,
      "export": "default"
    }
  ]
}
```

Remote panels execute **with the dashboard's full privileges** (no iframe/worker sandbox — that
would break the rich `PanelContext`), so only point the manifest at sources you trust; the origin
allowlist is a guardrail, not a sandbox. Loading is resilient: an unreachable/invalid manifest, an
incompatible `contract`, a blocked origin, a failed import, or a throwing `render` is isolated per
panel and surfaced in a "panels failed to load" banner without breaking the grid. See the
[Custom dashboard panels guide](https://www.uptimizr.com/docs/guides/custom-panels/) for a full
walkthrough.
