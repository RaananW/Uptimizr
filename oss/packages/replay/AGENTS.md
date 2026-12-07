# AGENTS.md — @uptimizr/replay

> Packaged agent guide. For the human reference see [README.md](./README.md); for design
> rationale see the project ADRs at https://github.com/RaananW/Uptimizr/tree/main/docs/adr.

## What this package is

Plays a visitor's session in the framework user's **own** 3D scene, after the visit or while it is live
(ADR 0006, ADR 0058). Because the event schema is replay-complete, the same ordered stream that powers
analytics reconstructs the session: camera pose, pointer travel, and picks. The core is framework-agnostic; engine drivers
live behind subpaths. A replay driver only reads/writes the scene — it **never emits analytics**.

## Install

```bash
pnpm add @uptimizr/replay
# The engines are optional peer dependencies. You need only the one you replay in.
```

## Canonical usage

`replaySession` loads, plays, follows and draws (ADR 0058). Every engine we have a driver for has one. Prefer it over
wiring a source, a driver and a player by hand.

```ts
import { replaySession } from "@uptimizr/replay/babylon"; // or /babylon-lite
// three.js: /three, plus camera, renderer, controls
// React Three Fiber: /three, with scene, camera, gl (as renderer) and controls from useThree()
// PlayCanvas: /playcanvas, with app in place of scene, plus camera (the entity), controls

const replay = await replaySession({
  scene,
  source: { endpoint, sessionId, getToken },
  live: "auto",
  client, // the app's own UptimizrClient, so the replay isn't recorded
  overlay: { cursor: true, clicks: true, meshLabel: true, heat: true },
  onEvent: (event) => {},
});
replay.dispose();
```

- It starts playing by itself and returns a `ReplaySession`: the `ReplayController` controls plus `status`
  and `dispose()`. `source` takes the options of `createCollectorSource` or any `ReplaySource`.
- It holds the camera and its controls from the call until `dispose()`, then restores them and the view.
  In three.js and PlayCanvas that needs the host's `controls`. In Babylon Lite the camera must be an
  `ArcRotateCamera` or a `FreeCamera`; any other stays still, with a warning.
- `onError` means that following failed. A recorded `runtime_error` arrives in `onEvent`.
- Dispose a session before starting another in the same scene.
- Pass `signal` when the host can go away during the load, e.g. from a React effect.

An engine of your own uses `createReplaySession({ driver, projector?, … })` from the root entry, which `replaySession`
wraps. It disposes the driver and the projector, so create both for this one session.

The replay endpoint requires `ENABLE_RAW_SESSION_RETENTION` on the collector and an API key
holding `query:raw`.

## Playback controls

```ts
import { createReplayControls } from "@uptimizr/replay/controls";

const bar = createReplayControls(replay); // a ReplaySession or a ReplayPlayer
document.body.append(bar);
replay.on("dispose", () => bar.remove());
```

- Importing registers nothing. `createReplayControls()` and `defineReplayControls()` do; both can be repeated.
- The close button dispatches a cancelable `close` event, then disposes the session.
- Prefer it over hand-written buttons. If you need your own, use `events`, `startTs` and the `playing`,
  `progress`, `mode` and `append` events.

## Script tag

`src/global.ts` builds `dist/uptimizr-replay.global.js` (`window.UptimizrReplay`), for Babylon.js pages without
a bundler. `replayInScene(options)` runs `replaySession` with the `source` options at the top level, plus
`onProgress`, `onComplete`, `debug` and `backdropUrl`. Two things differ from `replaySession`:

- The host can move the camera whenever nothing plays (paused, stopped, completed), because older callers never
  call `dispose()`. `dispose()` still restores the view, and removes the overlay and the backdrop.
- `onError` gets recorded `runtime_error`s. A failure to follow is `onStatus("idle")` plus `console.error`.

## Driver and player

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
player.play(); // play / pause / seek(ms) / stop / setSpeed(n) / on(type, cb)
```

To follow a session that is still being recorded, pass `{ live: true }` and hand new events to
`player.append(events)`. The playhead stays `liveDelayMs` (default 6000) behind the newest event;
`pause()` and `seek()` switch to review, `goLive()` switches back. If the session is over but no
`session_end` arrived, call `player.end()`; otherwise the player keeps waiting.

## Live source

`createCollectorSource({ endpoint, sessionId, ...auth })` returns a `ReplaySource`: `backfill()`
yields the stored events, `isLive()` reads one presence snapshot, and
`follow(onEvents, { onStatus, onError })` delivers new events and returns a stop function. It
needs no engine and no player (ADR 0058). `auth` is one of:

- `apiKey`: development only. It exposes a `query:raw` key, which opens every session of the project.
- `getHeaders`: the headers for a proxy on the host's backend, sent unchanged on every request.
- `getToken`: a token for this one session, sent as `Authorization: Bearer`. The host's backend mints it
  with `POST /api/v1/live/token` and `{ "sessionId": "…" }`. Prefer this in a browser.

`follow()` delivers the whole session again whenever a connection could have skipped events, so
`onEvents` must accept repeats; `player.append()` does. Call `player.end()` on status `ended`. Access failures are `ReplayAccessError`s with a `reason` and a
`hint`; `onError` is called only when the source has stopped retrying.

## Scene backdrop

`loadSceneBackdrop(scene, source, options?)` from `@uptimizr/replay/babylon` loads an arbitrary
asset (URL or dropped `File`, e.g. a `.glb`) into the scene as a backdrop, then the normal replay
path re-drives the session over it. It returns `{ rootNodes, meshes, container, dispose() }`;
`dispose()` removes everything it added so a hosted viewer can swap one dropped model for the next.
The default loader **lazily** imports Babylon's glTF `SceneLoader`, keeping the lean replay path
free of it. The global `replayInScene({ backdropUrl })` reuses the host page's Babylon loader
(`window.BABYLON.LoadAssetContainerAsync` or an explicit `loadBackdrop`), so the IIFE build never
bundles a second `SceneLoader`; it warns and replays without a backdrop when no loader is found.

`loadSceneBackdrop(scene, source, options?)` from `@uptimizr/replay/babylon-lite` is the Babylon Lite
counterpart: same handle, `container` is Lite's `AssetContainer`, and the default loader lazily
imports Lite's `loadGltf`. It adds only the asset's nodes, never the file's camera, clear color or
animations, so a backdrop can't take over the host's view.

## Rules for agents

- Replay is **read-only** on the data side: a driver must never emit analytics events (ADR 0006).
- The backdrop loader only **adds scene geometry**; it must not touch the event stream.
- Keep the glTF `SceneLoader` out of the lean/global paths: the npm default loader imports it
  dynamically, and the global path resolves the host's loader instead of bundling one.
- `ReplayPlayer` is driven by a pure `update(elapsedMs)`; seeking backward resets the driver and
  replays from the start, so playback stays deterministic — preserve this contract.
- `append()` runs every few seconds on sessions of 100k+ events: never sort or key the whole history
  there. It must not apply an event that belongs before one already applied, and never moves time zero
  (ADR 0058 §3).
- A callback may use the player's controls: after each `apply()`, a step checks whether it has been replaced.
- Plain drivers must not touch the host's camera controls. Only `replaySession` takes them
  (`src/drivers/*Camera.ts`), and everything it takes it gives back.
- Babylon Lite controls can't be detached from outside, so `babylonLiteCamera.ts` makes the camera ignore
  writes instead. Write to a taken camera only inside `move()`.
- Drivers and the session read events through `createFrameReader()`, which converts the sessions that old
  `@uptimizr/babylon` versions recorded in right-handed coordinates. Reading twice converts once.
- Overlay layers (`src/overlay`) only remember events in `apply()` and do their work in `draw()`: a seek
  applies the whole session again in one go. They must forget everything in `reset()`.
- Marks that belong to the scene use `hitPoint`; the cursor uses `screen`, mapped to the viewer's aspect
  ratio (`src/overlay/visitorView.ts`). Never draw a raw `screen` position if the aspect ratio may differ
  and a hit point exists.
- The root entry imports `@uptimizr/overlay`, so keep module side effects out: importing only
  `ReplayPlayer` must not pull it into a bundle.
- Keep `ReplayHandle` and `ReplayController` as they are, because others implement them. `ReplayTimeline` has
  the events, and what only a session can do goes on `ReplaySession`.
- The controls (`src/controls`) render once per animation frame and never read layout there. They build their DOM
  without `innerHTML` or `style` attributes, which a strict CSP or Trusted Types block, and must stay
  importable on a server.
- The global build runs on the page's own Babylon.js and bundles a second copy of its vectors. Never use
  `instanceof` on a host object or read state from a bundled Babylon module. Import Zod as
  `import * as z from "zod"`: `{ z }` adds 350 KB to the bundle.
- To support another engine, implement the `ReplayDriver` `{ reset, apply, dispose? }` interface and pass it
  to `createReplaySession`.
- Never put a key or token in an error message, or a session-scoped token in a URL.
- Treat every engine as an optional peer dependency.

## More

- Package reference: [README.md](./README.md)
- Integration guide: https://github.com/RaananW/Uptimizr/blob/main/docs/integration.md
