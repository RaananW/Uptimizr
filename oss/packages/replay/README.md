# @uptimizr/replay

> Uptimizr: analytics for 3D scenes on the web, like web analytics but for 3D applications.
>
> [Live demo](https://demo.uptimizr.com) · [Docs](https://www.uptimizr.com/docs/guides/replay/) · [GitHub](https://github.com/RaananW/Uptimizr)

Play a visitor's session in your **own** 3D scene, after the visit or while it is live. Replay moves your
camera as the visitor moved theirs, can draw their pointer, clicks and heat over the scene, and passes every
recorded event to your code. It never records analytics itself.

| You want to                                | Use                                                           |
| ------------------------------------------ | ------------------------------------------------------------- |
| Replay in an engine listed below           | [`replaySession`](#one-call-replaysession)                    |
| Give your user a timeline and buttons      | [`<uptimizr-replay-controls>`](#playback-controls)            |
| Replay without a bundler, in Babylon.js    | [the script-tag build](#without-a-bundler)                    |
| Replay in another engine                   | [`createReplaySession`](#your-own-engine-createreplaysession) |
| Read a session's events, for anything else | [`createCollectorSource`](#follow-a-live-session)             |

## Install

```bash
npm install @uptimizr/replay
# Plus the engine you replay into (optional peer deps), e.g. Babylon:
npm install @babylonjs/core
```

The engine packages (`@babylonjs/core`, `@babylonjs/lite`, `three`, `playcanvas`)
are **optional peer dependencies**: you need only the one you replay in.

Reading a session needs `ENABLE_RAW_SESSION_RETENTION=true` on the collector and an API key holding
`query:raw`. That key reads every session, so in a page that others can open, use
[a token for one session](https://www.uptimizr.com/docs/guides/replay/security/) instead.

## Usage

### One call: `replaySession`

For Babylon.js, Babylon Lite, three.js and PlayCanvas. It loads a session, plays it in your scene, follows it
while it is live and draws the visitor's pointer over it.

```ts
import { replaySession } from "@uptimizr/replay/three";

const replay = await replaySession({
  scene,
  camera,
  renderer,
  controls, // your OrbitControls or similar, off until dispose()
  source: { endpoint, sessionId, getToken }, // getToken asks your backend for a session token
  live: "auto", // follow the session if it is live right now
  client, // your app's own Uptimizr client, paused until dispose()
  overlay: { cursor: true, clicks: true, meshLabel: true, heat: true },
  onEvent: (event) => {}, // every event as it plays
});

replay.pause(); // the controls of ReplayPlayer
replay.goLive();
replay.dispose(); // leaves the page as it was
```

With Babylon.js, import it from `@uptimizr/replay/babylon` and pass `scene`, and a `camera` if it isn't the one
the scene renders with. The camera's own controls are detached until `dispose()`.

With Babylon Lite, import it from `@uptimizr/replay/babylon-lite` and pass `scene`, and a `camera` if it isn't
`scene.camera`. An `ArcRotateCamera` or a `FreeCamera` ignores its controls and your own code until `dispose()`.
Other cameras can't be moved, and `onWarning` says so.

With PlayCanvas, import it from `@uptimizr/replay/playcanvas` and pass `app`, the `camera` entity, and as
`controls` the script or scripts that move it, e.g. `cameraEntity.script.get("cameraControls")`.

With React Three Fiber, use `@uptimizr/replay/three`. The guide has
[a component](https://www.uptimizr.com/docs/guides/replay/#react-three-fiber).

- Playback starts by itself. Call `pause()` right after the `await` to start paused.
- `dispose()` also restores the view your user had. If loading fails, all of that has happened before the
  promise rejects.
- `signal` (an `AbortSignal`) ends the replay at any time, also while it loads.
- `onError` is called when following failed for good, `onStatus` when the live connection changes, and
  `onWarning` when nothing will move: no events, none from the camera, no camera, or one that can't be moved.

The [replay guide](https://www.uptimizr.com/docs/guides/replay/#load-play-and-follow-in-one-call) lists
every option.

### Playback controls

`<uptimizr-replay-controls>` is a control bar for a session or a `ReplayPlayer`: play and pause, speed, a
timeline with event marks, **LIVE**, and a close button that disposes the session.

```ts
import { createReplayControls } from "@uptimizr/replay/controls";

const bar = createReplayControls(replay);
document.body.append(bar);
replay.on("dispose", () => bar.remove());
```

To use the tag in your markup, call `defineReplayControls()` and set the element's `session` property. The
[controls guide](https://www.uptimizr.com/docs/guides/replay/controls/) has the keys, the events and the
custom properties for its look.

### Your own engine: `createReplaySession`

The same, with a driver in place of `scene` and `camera`:

```ts
import { createReplaySession } from "@uptimizr/replay";

const replay = await createReplaySession({
  driver: { apply: (event) => {}, reset: () => {}, dispose: () => {} }, // moves your camera, for example
  source: { endpoint, sessionId, getToken },
  live: "auto",
  client,
});
```

The session disposes the driver. It doesn't turn off your camera controls. `overlay` needs a `projector`: implement
the `SceneProjector` of [`@uptimizr/overlay`](https://www.npmjs.com/package/@uptimizr/overlay). The parts below also work
without a session.

### Driver and player

```ts
import { ReplayPlayer, fetchSessionEvents } from "@uptimizr/replay";
import { createBabylonReplayDriver } from "@uptimizr/replay/babylon";

const events = await fetchSessionEvents({
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sessionId: "…",
});

const driver = createBabylonReplayDriver({
  scene,
  onEvent: (event) => {
    /* draw a cursor, highlight a mesh, … */
  },
});

const player = new ReplayPlayer(events, driver, { speed: 1, onComplete: () => {} });
player.play(); // play / pause / seek(ms) / stop / setSpeed(n)
```

The other engines have `createBabylonLiteReplayDriver({ camera })`, `createThreeReplayDriver({ scene, camera })` and
`createPlayCanvasReplayDriver({ camera })` at their subpaths. Drivers convert the recorded left-handed positions for
a right-handed engine.

### Follow a live session

`createCollectorSource` loads a session and then delivers new events while it is live. With
`live: true` the player plays them as they arrive:

```ts
import { createCollectorSource, ReplayPlayer } from "@uptimizr/replay";

const source = createCollectorSource({ endpoint, sessionId, getToken });

const recorded = [];
for await (const event of source.backfill()) recorded.push(event);

const live = await source.isLive();
const player = new ReplayPlayer(recorded, driver, { live });
player.play();

if (live) {
  const stop = source.follow((events) => player.append(events), {
    onStatus: (status) => status === "ended" && player.end(),
    onError: (error) => console.error(error.reason, error.hint),
  });
}
```

The source reconnects by itself and loads the session again when events could have been missed.
`append()` drops the repeats. `getToken` fetches a token for this one session from your own backend.
`apiKey` works too, but only for development: a `query:raw` key in a page opens every session of the
project. The [live session guide](https://www.uptimizr.com/docs/guides/replay/live/) has the details.

The player stays `liveDelayMs` (default 6000) behind the newest event, so the camera moves smoothly
between the SDK's 5-second batches. `pause()`, `seek()` and `stop()` switch to `"review"` mode, and
`goLive()` returns to the live edge.

### Errors

Reading a session throws a `ReplayAccessError` when the collector refuses or can't be reached.
`error.reason` is one of `retention_off`, `missing_capability`, `unauthorized`, `token_expired`,
`token_scope` and `network`, and `error.hint` says how to fix it.

### Scene backdrop (load a `.glb` to re-drive over)

Replay normally re-drives into your **existing** scene. When you only have the
captured stream and no scene to host it (e.g. a hosted drag-and-drop viewer),
load an arbitrary asset as a **backdrop** first, then replay over it. The Babylon
helper accepts a URL **or** a dropped `File`:

```ts
import { loadSceneBackdrop } from "@uptimizr/replay/babylon";

// from a URL…
const backdrop = await loadSceneBackdrop(scene, "https://example.com/room.glb");
// …or from a dropped File:
// const backdrop = await loadSceneBackdrop(scene, file);

console.log(`${backdrop.meshes.length} meshes added`);

// later — swap one model for another:
backdrop.dispose();
```

`loadSceneBackdrop(scene, source, options?)` returns a handle
(`{ rootNodes, meshes, container, dispose() }`). Its `dispose()` removes
everything it added and releases the GPU resources, so the hosted slice can
replace one dropped model with the next. The default loader lazily imports
Babylon's `LoadAssetContainerAsync`, so the lean replay path never pulls it in
unless a backdrop is actually requested; pass `options.load` to supply your own
loader, or `options.pluginExtension` to force a parser. For glTF/GLB assets,
register the loader in the host app (for example `import "@babylonjs/loaders/glTF";`).
Loaded actor/subtree nodes re-drive exactly like any other scene node
(`node_transform`, ADR 0033).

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

### Without a bundler

`dist/uptimizr-replay.global.js` exposes `window.UptimizrReplay` for Babylon.js pages. `replayInScene` takes the
options of `replaySession`, with those of `source` next to them, and returns the same controls:

```js
const replay = await UptimizrReplay.replayInScene({
  scene, // of the page's own Babylon.js
  endpoint: "https://collect.example.com",
  sessionId: "…",
  getToken, // or apiKey, on your own machine
  live: "auto",
  overlay: { cursor: true, clicks: true },
  backdropUrl: "https://example.com/room.glb", // optional: a model to load first
});
document.body.append(UptimizrReplay.createReplayControls(replay)); // optional: playback controls
```

- The user can move the camera whenever nothing plays, also if you never call `dispose()`.
- `onError` is called for recorded errors. If following fails, `onStatus` gets `"idle"` and the console the
  reason.
- `backdropUrl` uses the page's own Babylon loader, so the bundle has no second one. `dispose()` removes the
  model.

The [replay guide](https://www.uptimizr.com/docs/guides/replay/#option-b--script-tag) has the rest.

## Design

- `ReplayPlayer` is driven by a pure `update(elapsedMs)`; `play()` just ticks it
  from an animation loop. Seeking backward resets the driver and replays from the
  start, so playback is deterministic.
- `ReplayPlayer` implements `ReplayController`, which extends the smaller `ReplayHandle` with speed,
  listeners and live follow.
- The player's controls can be used in any callback. `pause()` stops the playback at the event that called
  it, but doesn't cut a seek short.
- `onEvent` receives the recorded event, with positions in the canonical frame (left-handed, y-up). The
  positional callbacks (`onPointer`, `onCustom`, …) still work but are deprecated.
- `ReplayDriver` is the engine extension point: implement `{ reset, apply }` for
  another engine and pass it to `ReplayPlayer` or `createReplaySession`. An optional `dispose()`
  gives back what the driver took from the host; only `createReplaySession` calls it.

## Develop

```bash
pnpm --filter @uptimizr/replay build
pnpm --filter @uptimizr/replay typecheck
pnpm --filter @uptimizr/replay test
```

## License

[Apache-2.0](./LICENSE) © Uptimizr.
