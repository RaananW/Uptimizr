# Session replay improvement plan

- **Status:** Agreed 2026-12-06, in progress. Steps 1 to 3 are done
- **Scope:** `@uptimizr/replay`, new `@uptimizr/overlay`, `@uptimizr/heatmap`, `@uptimizr/react`,
  `@uptimizr/sdk-core`, collector-server, docs
- **Decision record:** [ADR 0058](../adr/0058-in-scene-live-replay.md)

## 1. Problem

In-scene replay is harder to adopt than it should be. The core (`ReplayPlayer` + `{ reset, apply }`
drivers) is sound; the gaps are around it:

1. **Live follow is dashboard-only.** An implementer who wants to follow a live session in their own
   scene must mint a token, open the SSE tail, dedupe the connect-time backfill, reconnect, handle the
   `403` gate and call `driver.apply` by hand. The only implementation is in `@uptimizr/react`.
2. **Everything visual is bring-your-own.** Cursor, click flash, mesh highlight and timeline are
   positional callbacks. The playground's own DOM cursor in `examples/playground/src/shell.ts` shows
   what every implementer rebuilds.
3. **No playback controls.** `ReplayPlayer` is a headless clock.
4. **Replay fights the host app.** Camera inputs stay attached, and nothing stops the connector from
   recording the replayed camera. The playground replays while its client is live.
5. **The quick path is Babylon-only.** `replayInScene` diagnoses problems well but exists only in the
   global build. npm users get `Error("replay fetch failed: 403")`.
6. **Every example ships a `query:raw` key to the browser.** There is no backend-token pattern.

## 2. Target developer experience

```ts
import { replaySession } from "@uptimizr/replay/three"; // or /babylon

const replay = await replaySession({
  scene,
  camera,
  renderer,
  controls, // detached while replaying, restored on dispose()
  client, // the app's own SDK client, paused while replaying
  source: { endpoint, sessionId, getToken: () => myBackend.replayToken(sessionId) },
  live: "auto", // follow the session if it is live right now
  overlay: { cursor: true, clicks: true, heat: true }, // 2D layer over the canvas
});

replay.pause();
replay.seek(4_000);
replay.goLive();
replay.dispose();
```

Optionally, `<uptimizr-replay-controls>` bound to `replay` gives play/pause, speed, a scrubber with
event marks and a **● LIVE** button.

## 3. Contracts

ADR 0058 explains the choices. The types below were checked against the current packages. Each
lands with the stream that implements it: nothing that throws "not implemented" is ever exported,
because any release of the package would publish it.

Everything is additive: minor version bumps, no breaking changes.

### Player (R1)

```ts
export type ReplayMode = "review" | "follow";

export interface ReplayEventMap {
  progress: (elapsedMs: number, durationMs: number) => void;
  complete: () => void;
  mode: (mode: ReplayMode) => void;
  append: (events: readonly AnyEvent[]) => void; // only the events that were new
}

/** Extends ReplayHandle, which stays as it is, so existing implementers still compile. */
export interface ReplayController extends ReplayHandle {
  readonly elapsedMs: number;
  readonly mode: ReplayMode;
  readonly speed: number;
  readonly canFollow: boolean; // the session can still grow
  setSpeed(speed: number): void; // review mode; follow always runs at 1
  append(events: readonly AnyEvent[]): void;
  goLive(): void;
  end(): void; // the session is over although no session_end arrived
  on<K extends keyof ReplayEventMap>(type: K, cb: ReplayEventMap[K]): () => void;
}

// Added to ReplayOptions
live?: boolean; // the session can still grow; start in follow mode
liveDelayMs?: number; // how far follow mode plays behind the newest event. Default 6000
```

Rules the tests must pin down:

- **Follow:** the playhead starts at `durationMs - liveDelayMs` and advances with the wall clock. It
  waits at `durationMs`, and jumps to `durationMs - liveDelayMs` when it falls more than twice the
  delay behind (after a quiet spell, for example).
- **`liveDelayMs: 0`** is the dashboard's setting. The playhead runs with the wall clock and
  `durationMs` grows with it between batches, as the dashboard does today.
- **Leaving follow:** `pause()` and `seek()` switch to review. `goLive()` switches back. Review of a
  session that can still grow waits at the end instead of completing.
- **The end:** once a `session_end` has played, `canFollow` turns false, the mode becomes `review` and
  `complete` fires once. `end()` does the same after the newest event, for a session that crashed
  without a `session_end`.
- **Repeats:** `append()` drops an event already held, using the dashboard's `liveEventKey`, extended
  with `action`, `code`, `button`, `pressed`, `kind`, `handedness` and `sourceId`, so two keys or two
  hands in one millisecond both survive.
- **Late events:** one that belongs behind the playhead is stored in order and not applied. A seek
  back past it applies it. Time zero is fixed by the first loaded event and never moves.
- **Empty start:** a live session may start with no events. Playback begins with the first `append()`.

### Source and errors (R2)

```ts
export type LiveStatus = "idle" | "connecting" | "open" | "reconnecting" | "ended";

export type ReplayAccessReason =
  | "retention_off"
  | "missing_capability"
  | "unauthorized"
  | "token_expired"
  | "token_scope"
  | "network";

export class ReplayAccessError extends Error {
  readonly reason: ReplayAccessReason;
  readonly status?: number;
  readonly hint: string; // the human fix, e.g. "copy the key from the same project"
}

export interface LiveHooks {
  onStatus?(status: LiveStatus): void;
  onError?(error: ReplayAccessError): void; // final: the source has stopped retrying
}

export interface LiveFollowOptions extends LiveHooks {
  loadedUntil?: number; // newest `ts` held, if not from backfill(); Infinity starts at the live tail
}

/** Replaces the built-in SSE connection (cookies, a proxy, a different protocol). */
export interface LiveTransport {
  subscribe(sessionId: string, onEvent: (event: AnyEvent) => void, hooks?: LiveHooks): () => void;
}

export type CollectorAuth =
  | { getToken: () => Promise<string> } // session-scoped, minted by your backend
  | { getHeaders: () => Promise<Record<string, string>> } // proxy or cookie setups
  | { apiKey: string }; // development only

export type CollectorSourceOptions = CollectorAuth & {
  endpoint: string;
  sessionId: string;
  transport?: LiveTransport;
  fetchImpl?: typeof fetch;
};

export interface ReplaySource {
  backfill(): AsyncIterable<AnyEvent>;
  isLive(): Promise<boolean>;
  follow(onEvents: (events: readonly AnyEvent[]) => void, options?: LiveFollowOptions): () => void;
}

export function createCollectorSource(options: CollectorSourceOptions): ReplaySource;
```

- **Gaps:** the collector replays at most the last 200 events of a session on connect. If the first
  event after a connection is newer than the newest one held, the source reloads the session and
  hands it to `onEvents`; `append()` drops the repeats.
- **`ended`** follows `session_end`. Without one, the source reports it only after 30 minutes of
  connected time with no event, if the session isn't live. Not being live proves little: a background tab
  sends nothing, a collector restart clears presence, and connections end whenever a token expires.
- **`isLive()`** opens presence, reads one snapshot and closes it.
- **Tokens** are fetched per connection, so an expired one is replaced on reconnect. A refusal other
  than `token_expired` stops the retries. A `503` (connection limit) is retried.
- **`apiKey`** keeps working against older collectors: the key in `x-api-key` for events, and a
  project-wide live token in `?token=` for the tail, as `CollectorApi` does today.
- **Error text:** the source reads `code`, and falls back to the current `error` strings without it.

### Session (R6)

```ts
export interface ReplaySessionOptions {
  driver: ReplayDriver; // gains an optional dispose()
  source: ReplaySource | CollectorSourceOptions;
  live?: boolean | "auto"; // default false
  liveDelayMs?: number;
  speed?: number;
  client?: { pause(): void; resume(): void; readonly isPaused?: boolean }; // paused until dispose()
  projector?: SceneProjector; // disposed by the session
  overlay?: ReplayOverlayOptions; // needs a projector
  signal?: AbortSignal; // ends the replay, also while it loads
  onStatus?: (status: LiveStatus) => void;
  onError?: (error: ReplayAccessError) => void; // following failed for good. Default console.error
  onWarning?: (message: string) => void; // default console.warn
}

/** Each layer is off by default, and takes `true` or the options of its overlay layer. */
export interface ReplayOverlayOptions {
  cursor?: boolean | DotLayerOptions;
  clicks?: boolean | RippleLayerOptions;
  meshLabel?: boolean | LabelLayerOptions;
  heat?: boolean | HeatLayerOptions;
}

export interface ReplaySession extends ReplayController {
  readonly status: LiveStatus;
  dispose(): void;
}

export function createReplaySession(options: ReplaySessionOptions): Promise<ReplaySession>;
```

- **Playback starts by itself.** `pause()` right after the `await` starts paused at time zero.
- **`"auto"`** asks whether the session is live while it loads, not afterwards, so a session that ends in
  between is still followed to its end. If it can't find out, it warns and plays the recording.
- **Ownership:** the session disposes the driver and the projector, also when loading fails. A client that
  was already paused is left alone.
- **A final refusal while following** calls `onError` and then behaves like the end of the session:
  nothing more will arrive, so the player finishes what it has and `canFollow` turns false.
- **Which position a mark uses:** clicks, the label and heat belong to the scene and use `hitPoint`. The
  cursor belongs to the canvas and uses `screen`, scaled by the visitor's aspect ratio. Without
  `camera_sample.aspect` it uses `hitPoint` too.
- **After a seek** only the clicks that normal playback would still be showing ripple.

### Session in a scene (R7)

```ts
// @uptimizr/replay/babylon
export interface BabylonReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<BabylonReplayDriverOptions, "onError"> {} // scene, camera?, nodes?, onEvent?, …

// @uptimizr/replay/three
export interface ThreeReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<ThreeReplayDriverOptions, "onError"> {
  // scene, camera, nodes?, onEvent?, …
  renderer: ThreeProjectorRenderer;
  controls?: ThreeReplayControls; // { enabled: boolean; update?(): unknown }
}

// @uptimizr/replay/babylon-lite (R10)
export interface BabylonLiteReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<BabylonLiteReplayDriverOptions, "onError" | "camera"> {
  // nodes?, onEvent?, …
  scene: SceneContext;
  camera?: Camera; // default: scene.camera
}

// @uptimizr/replay/playcanvas (R11)
export interface PlayCanvasReplaySessionOptions
  extends
    Omit<ReplaySessionOptions, "driver" | "projector">,
    Omit<PlayCanvasReplayDriverOptions, "onError"> {
  // nodes?, onEvent?, …
  app: AppBase;
  camera: Entity;
  controls?: PlayCanvasReplayControls | readonly PlayCanvasReplayControls[]; // { enabled: boolean }
}

// All
export function replaySession(options): Promise<ReplaySession>;

// Root entry. onEvent(event) and the deprecated positional callbacks
export interface ReplayCallbackOptions {}
```

- **`onError` is the session's:** following failed for good. The driver callback of that name, for a recorded
  `runtime_error`, is left out; such an event arrives in `onEvent`.
- **`onEvent`** receives every replayed event in the canonical frame. `notifyHost(options, event, handedness)`
  calls it and the deprecated callbacks, with the arguments they always got.
- **The camera is taken by `replaySession`, not by the driver,** so a driver used with a bare `ReplayPlayer`
  never touches the host's controls. It is taken at the call, as the client is paused, and given back on
  `dispose()`, on abort and when loading fails.
- **What is restored:** position, orientation, field of view, orbit target, controls, and in Babylon.js also
  behaviors and the locked target.
- **The Babylon.js camera is looked up once:** `camera`, else `activeCameras[0]`, else `activeCamera`. The
  same one is moved, followed by the overlay and given back.
- **Old right-handed sessions:** `createFrameReader()` converts a `babylon` session with right-handed
  `coordinateSystem` and no `worldFrame: "canonical"`, event by event. The driver, the overlay and `onEvent`
  then see canonical data only.
- **Callbacks may use the player's controls.** A callback that moves the playhead replaces the running step.
  `pause()` stops normal playback at that event, and a seek still reaches its target.
- **Babylon Lite locks the camera instead of detaching its controls (R10).** Only the host has the function that
  detaches them, and they couldn't be attached again. So the camera's view properties ignore every write that
  doesn't come from the replay, including those of the host's own loop. The camera also leaves its parent
  until it is given back.
- **Babylon Lite cameras:** `ArcRotateCamera` and `FreeCamera`. Others, such as `GeospatialCamera`, have no
  position that could be set. They stay still, with one warning, and everything else plays.

### Playback controls (R12)

```ts
// @uptimizr/replay/controls
export function defineReplayControls(): void; // registers <uptimizr-replay-controls>
export function createReplayControls(session?: ReplayController): ReplayControlsElement;

// The element
session: ReplayController | null; // null: hidden
// event "close", cancelable: then the session is disposed (a bare player is stopped)

// Added for it. ReplayPlayer and ReplaySession implement ReplayTimeline
export interface ReplayTimeline {
  readonly events: readonly AnyEvent[]; // grows with append()
  readonly startTs: number; // time zero
}
// ReplayEventMap
playing: (isPlaying: boolean) => void;
// ReplaySession
readonly isDisposed: boolean;
on("dispose", () => void): () => void; // the last callback
```

- **Registration is a function call.** With `sideEffects: false` a bundler drops an import that only registers.
- **`ReplayTimeline` is its own interface,** so code that implements `ReplayController` still compiles.
- **The slider under the timeline keeps its value during playback while it has the keyboard focus,** because
  screen readers speak every change.
- **The global build** exports both functions.

### Script tag (R8)

```ts
// window.UptimizrReplay
type ReplayInSceneOptions = CollectorSourceOptions & // endpoint, sessionId, apiKey | getToken | getHeaders, …
  Omit<BabylonReplaySessionOptions, "source" | "onError"> & {
    onError?; // a recorded runtime_error, as before
    onProgress?;
    onComplete?;
    debug?;
    backdropUrl?;
    backdropPluginExtension?;
    loadBackdrop?;
  };
export function replayInScene(options: ReplayInSceneOptions): Promise<ReplaySession>;

// Added to CollectorSourceOptions, for the warning about skipped events
onMalformedLine?: (count: number) => void;
```

- **The host moves the camera whenever nothing plays:** paused, stopped and completed. Existing callers never
  call `dispose()`, and their page must stay usable. The view stays where playback left it, as before. `play()`
  and `goLive()` take the camera again, and `dispose()` restores the view from before the replay.
- **A failure to follow** is `onStatus("idle")` and `console.error`, because `onError` was taken.
- **The backdrop loads at the end of the backfill,** so after the session and before playback. `dispose()`, an
  abort and a failed load remove it.
- **Following starts one task after the session is returned,** so that `onComplete` isn't missed and can use the
  session, also when the session is already over.
- **Bundle size:** 549 KB before (118 KB gzipped), 231 KB after (68 KB), with the playback controls. All of Zod's translations were in it,
  because esbuild can't shake `import { z }`. The connector bundles had the same problem and shrank from about
  500 KB to 150 KB. An ESLint rule keeps it that way.

### Overlay (R5)

```ts
export interface ScreenPoint {
  x: number; // CSS px
  y: number;
  depth: number;
}

export interface SceneProjector {
  readonly canvas: HTMLCanvasElement;
  /** Canonical (left-handed) world point → canvas CSS px; null behind the camera or off-frustum. */
  project(point: readonly [number, number, number]): ScreenPoint | null;
  onFrame(cb: () => void): () => void; // after each render
  viewVersion(): number; // changes when the camera or viewport changes (redraw gate)
  dispose(): void;
}

export interface OverlayLayer {
  draw(ctx: CanvasRenderingContext2D, projector: SceneProjector, nowMs: number): void;
  isDirty?(nowMs: number): boolean; // animating layers return true
}

export interface ScreenOverlay {
  addLayer(layer: OverlayLayer, zIndex?: number): () => void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

export function createScreenOverlay(projector: SceneProjector): ScreenOverlay;
// Engine projectors at subpaths: @uptimizr/overlay/{babylon,three,babylon-lite,playcanvas}
```

- **Babylon Lite has only `onBeforeRender` (R10),** which runs before the camera controls and can't be removed.
  A scene gets one callback for good, shared by all projectors. It calls them from a microtask, which runs when
  the frame has been submitted. `runFrameInterpolation` can be removed, but needs Lite 1.9, and the peer range
  starts at 1.0.1.

### Screen heatmap (R13)

```ts
// @uptimizr/heatmap/screen
export interface FetchScreenHeatmapOptions {
  endpoint: string;
  apiKey: string;
  kind?: "clicks" | "pointer"; // default "clicks"
  sceneId?: string; // and sessionId, source, since, until
  cellSize?: number; // clicks, default 0.5
  bins?: number; // pointer, default 100
  fetchImpl?: typeof fetch;
}
export interface ShowScreenHeatmapOptions extends FetchScreenHeatmapOptions {
  projector: SceneProjector; // disposed by the heatmap
  style?: ScreenHeatmapStyle; // radius, opacity, max, colorRamp
  onWarning?: (message: string) => void; // default console.warn
}

export function fetchScreenHeatmap(options): Promise<ScreenHeatmapData>; // { points, truncated? }
export function showScreenHeatmap(options): Promise<ScreenHeatmapHandle>; // render, clear, setVisible, dispose
```

- **Ownership:** as in `createReplaySession`, the projector is disposed with the heatmap and when loading fails.
- **No merging:** the click-rays endpoint returns at most 1,000 rows, about 1 ms per frame, so `heatPoints`
  stays in replay. Heat made only of canvas positions isn't rebuilt when the camera moves.
- **The 1,000 rows are per viewpoint and clicked spot,** so a busy scene with a free camera exceeds them soon.
  The heatmap asks for the maximum and warns when it gets that many. Grouping by clicked spot alone
  would need a new query in the collector.
- **Aspect ratio:** pointer bins carry none, so they are stretched over the canvas, and the docs say so.

### Capture pause (R4)

```ts
// UptimizrClient in @uptimizr/sdk-core
pause(): void; // stop emitting; send what is queued
resume(): void;
readonly isPaused: boolean;
```

- Nothing captured while paused is sent later. Open measurements (a hover, an aggregation window) are
  dropped at `pause()`; worker results captured before it are kept.
- A `setScene()` while paused takes effect, and its `scene_change` is emitted on `resume()`.
- `stop()` while paused still sends `session_end`.

### Session-scoped tokens and error codes (R3)

```
POST /api/v1/live/token              x-api-key: <query:raw key>
{ "sessionId": "…" }              →  { "token": "…", "expiresAt": 1765000000000, "sessionId": "…" }
```

| Route                              | Project-wide live token | Session-scoped token               |
| ---------------------------------- | ----------------------- | ---------------------------------- |
| `GET /api/v1/sessions/:id/events`  | Refused, as today       | Its own session, `Bearer` only     |
| `GET /api/v1/live/sessions/:id`    | As today                | Its own session                    |
| `GET /api/v1/live/presence`        | As today                | Only its own session in the roster |
| `GET /api/v1/live/stream`          | As today                | Refused (`token_scope`)            |
| `GET /api/v1/subscriptions/stream` | As today                | Refused (`token_scope`)            |

A token request without a body keeps returning today's project-wide token. A body must name a session,
so an undefined `sessionId` is a 400. Streams opened with a session token end when it expires, and one
session can have 20 of them open. Together they can use three quarters of `LIVE_MAX_CONNECTIONS`. 401 and 403 bodies on
these routes gain `code`: `unauthorized`, `missing_capability`, `retention_off`, `token_invalid`,
`token_expired` or `token_scope`.

## 4. Work breakdown

Each stream is one worktree and one PR. Streams in a step own different files, so they can merge in
any order. Every PR carries its own tests, docs and changeset.

### Step 1: decisions (this PR)

ADR 0058 and this plan. No code.

### Step 2: foundations (five parallel PRs)

| ID     | Stream                       | Owns                                                                                                                                                                                               | Done when                                                                                                                                                                                                                                                                                                                                                                 |
| ------ | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R1** | Growable player              | `replay/src/{player,types}.ts`, its tests                                                                                                                                                          | `ReplayController` with every rule in §3. Existing player tests unchanged and green. The PR reports how long a backward seek takes on a long session, since it re-applies from event 0. If that is too slow, propose camera keyframes as later work.                                                                                                                      |
| **R2** | Live source and typed errors | `replay/src/source/*`, `replay/src/errors.ts`, `replay/src/fetchSession.ts`, new docs page `guides/replay/live.mdx`                                                                                | `createCollectorSource` as in §3. `fetchSessionEvents` throws `ReplayAccessError`. `pumpSseBody` is copied from `@uptimizr/react`; R9 deletes the original.                                                                                                                                                                                                               |
| **R3** | Collector tokens and codes   | `collector-server/src/{liveToken,auth}.ts`, the live, session-events and subscription-stream routes, OpenAPI, the API section of `docs/integration.md`, new docs page `guides/replay/security.mdx` | The table in §3, with a test for every cell. Session-scoped tokens use their own signing domain. A token for one session can't read another. The mint is audited with its session id. Security review before merge. No store changes.                                                                                                                                     |
| **R4** | Capture pause                | `sdk-core/src/client.ts`, its tests, the SDK section of `docs/integration.md`, `guides/configuration.md`                                                                                           | First a failing test that shows a replayed camera being recorded, then `pause()` / `resume()` / `isPaused`.                                                                                                                                                                                                                                                               |
| **R5** | Overlay core, two projectors | new `oss/packages/overlay` (`private: true`), root `AGENTS.md` repo map                                                                                                                            | Canvas over the scene canvas (resize, DPR, `pointer-events: none`), layer stack, redraw only when needed. Primitives: dot, ripple, label, splat heat. Babylon projector on `onAfterRenderObservable`, tested on `NullEngine`. three.js projector on `scene.onAfterRender`, which both its WebGL and WebGPU renderers call; it keeps and restores the host's own callback. |

`guides/replay.mdx` stays where it is. Starlight serves `guides/replay/live.mdx` next to it, so no
page moves and no URL or anchor changes. Each stream adds its page's sidebar entry.

### Publish `@uptimizr/overlay` (project owner)

npm's trusted publishing can't create a package, and one that is missing aborts the whole release.
Before R6 merges: publish the first version by hand from the branch that removes `private`, add its trusted
publisher as `CONTRIBUTING.md` describes, and only then merge that branch.

### Step 3: Babylon.js and three.js end to end

| ID     | Stream                   | Depends on                 | Owns                                                                                                                                              | Done when                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R6** | Session API and layers   | R1, R2, R5, overlay on npm | `replay/src/session.ts`, `replay/src/overlay/*`, `replay/src/drivers/callbacks.ts`                                                                | `createReplaySession` loads, plays and follows, and calls the player's `end()` when the source reports `ended`. Warnings for an empty session and no `camera_sample`, as `replayInScene` gives. Cursor, click ripples, mesh label and "heat so far" layers, reset on a backward seek. A seek re-applies every earlier event, so layers record state in the callbacks and draw once per frame. The shared event-object callback helper.  |
| **R7** | `replaySession` for both | R4, R6                     | `replay/src/drivers/{babylon,three}*.ts`, the playground shell and its Babylon and three.js engines, new E2E spec, `guides/replay.mdx`            | Event-object callbacks, controls detached and restored, client paused. The "no camera" warning, which needs the scene. The playground uses `replaySession` instead of its own cursor for these engines. The E2E has one browser capture and another follow it live in its own scene, for both engines, checking that the camera moves and the overlay draws (counts in `data-*` attributes, as in the dashboard). ADR 0058 is accepted. |
| **R8** | Global build             | R7                         | `replay/src/global.ts`                                                                                                                            | `replayInScene` runs on `replaySession` with its options unchanged, plus `live` and `overlay`.                                                                                                                                                                                                                                                                                                                                          |
| **R9** | Dashboard migration      | R1, R2                     | `react/src/api.ts` (`liveSession`), `react/src/catalog/lib/{liveIngest,liveEventKey}.ts`, `react/src/catalog/views3d/sessionReplay/controller.ts` | `liveSession` keeps its signature and delegates to the replay source. The controller uses `ReplayPlayer` with `liveDelayMs: 0`; the click scheduler stays in the dashboard. The player's `append` also reports late events, so the tracks need ordered inserts, and the last clicks must still pulse when `session_end` arrives with them. Duplicated code deleted. `live.spec.ts` and `live-replay-rays.spec.ts` green and unchanged.  |

Fix any contract that fails for one of the two engines here, before step 4 copies it.

Found while building the overlay (R5) and the session (R6):

- **Heat on long sessions (R6).** A rebuild costs about 5 ms for 5,000 points and 18 ms for 20,000, so
  "heat so far" caps or merges its points.
- **Right-handed Babylon scenes.** With `useRightHandedSystem`, `@uptimizr/babylon` recorded coordinates
  without the conversion ADR 0018 asks for. The connector now converts and marks its sessions, the driver
  converts back, and replay recognizes older sessions (§3).
- **No aspect ratio from three.js.** `@uptimizr/three` didn't record `camera_sample.aspect`, so the replayed
  cursor stuck to the scene instead of the screen. Fixed in the connector.

Found while building `replaySession` (R7), for the streams after it:

- **R8:** `replayInScene` has a positional `onError` for recorded errors. Serve it from `onEvent`, because
  `replaySession`'s `onError` means something else. Running on `replaySession` also brings the live source, the
  overlay and Zod's event schemas into the global bundle.
- **R10, R11:** their drivers define their own callbacks and read events as they come. Move them to
  `notifyHost` and `createFrameReader`, and take the camera as `babylonCamera.ts` and `threeCamera.ts` do.
  Turning off input is not enough: damping, auto-rotation and an `update()` in the host's loop move the
  camera too.
- **R12:** the controls can be used from any callback. A session that reaches its end keeps the camera until
  `dispose()`, so the element needs a way to close the replay.
- **Cameras with a moving parent.** The drivers write the recorded world position to the camera's local
  `position`, so a camera parented to a vehicle, for example, is replayed in the wrong place. Solved on
  Babylon Lite (R10) and PlayCanvas (R11).

### Step 4: the rest (four parallel PRs)

| ID      | Stream            | Depends on | Done when                                                                                                                                                                                                                                                                    |
| ------- | ----------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R10** | Babylon Lite      | R7         | Projector, driver, `replaySession` and playground engine. Lite's `onBeforeRender` can't be unsubscribed, so `dispose()` must make the callback inert.                                                                                                                        |
| **R11** | PlayCanvas        | R7         | Projector (`camera.worldToScreen`, `frameend`), driver, `replaySession` and playground engine.                                                                                                                                                                               |
| **R12** | Playback controls | R1, R7     | Framework-free `<uptimizr-replay-controls>` at `@uptimizr/replay/controls`: play/pause, speed, scrubber, event marks by type, **● LIVE** while `canFollow`. Light and dark through CSS custom properties. Docs page `guides/replay/controls.mdx`.                            |
| **R13** | Screen heatmap    | R7         | `showScreenHeatmap` at `@uptimizr/heatmap/screen`: click hit points from `/api/v1/heatmaps/click-rays`, projected each frame, and `/api/v1/heatmaps/pointer` bins, documented as fixed-camera only. The color ramp moves to overlay and heatmap re-exports it. Own E2E spec. |

Found while building Babylon Lite (R10):

- **No aspect ratio from Babylon Lite.** As with three.js, the connector didn't record `camera_sample.aspect`.
  Fixed there.
- **Right-handed builds of Babylon Lite** (bundler condition `babylon-lite-rh`) aren't supported by the
  connector, which always reports and reads a left-handed scene.

Decided while building PlayCanvas (R11):

- **The projector** follows `postrender`, because `frameend` also comes when nothing was rendered. It builds its
  own view matrix: `camera.worldToScreen` applies the scale of the camera's parents, which the renderer ignores.
- **`controls`** are passed by the host, as in three.js. PlayCanvas cameras are moved by scripts, and turning off
  all scripts of the camera entity would also turn off its post effects.
- **Their numbers and vectors are restored too.** The input listeners of `orbit-camera.js` move its target while
  the script is off, so the view would jump after the replay.
- **The recorded view is applied again before each render,** so a camera with a moving parent is right.
- **`@uptimizr/playcanvas` didn't record `camera_sample.aspect` either.** Fixed in the connector.

### Step 5: wrap-up

**R14:** a docs pass over the replay and overlay guides, cross-links, and the README and `llms.txt` of
replay, overlay and heatmap.

## 5. Dependency graph

```
R1 ─┬────────── R9
R2 ─┤
    ├─ R6 ─ R7 ─┬─ R8
R5 ─┘      │    ├─ R10, R11, R12, R13 ─ R14
R4 ────────┘
R3 (R2 falls back without it; R7's token path needs it)
```

The critical path is **R1/R2/R5 → R6 → R7 → step 4**.

## 6. Working rules

- Branch each stream from an up-to-date `main`, and rebase before opening the PR.
- Touch only the files your stream owns. A contract change gets its own small PR that updates §3, so
  other streams rebase onto it instead of diverging.
- Run unit tests in parallel freely. **Run Playwright in one worktree at a time**: worktrees collide on
  its fixed ports.
- Each PR passes the full `create-pr` gate, fills the PR template and has a changeset (`minor` for new
  APIs, `patch` otherwise).
- Docs land with the feature, with `lastUpdated` bumped.
- Once the blog-note format is on `main`, each user-visible stream adds a note in `.blog-notes/` that
  links its docs page.

## 7. Risks

- **Session-scoped tokens (R3) widen what a token can read.** The route table is tested cell by cell
  and the PR gets a security review.
- **The dashboard could regress when it changes players (R9).** Its arrival-time click pulses stay
  above the player, and its two live specs must pass unchanged.
- **Backward seek on long sessions** re-applies from the start. R1 measures it.
- **A 2D overlay can't hide marks behind geometry.** Acceptable for clicks on visible surfaces. World
  voxels stay in-scene.

## 8. Out of scope

Depth-based overlay occlusion, camera keyframes for fast seek (unless R1's measurement calls for
them), A-Frame, r3f and web-export replay drivers, the session inspector move (ADR 0049 deferral),
WebXR overlay.
