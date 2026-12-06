# @uptimizr/replay

Re-drive a captured session in the framework user's **own** 3D scene.
The event schema is replay-complete, so the same ordered stream that powers
analytics also reconstructs the session: camera pose, pointer travel, and picks.

The core is **framework-agnostic**; engine drivers live behind subpaths. A replay
driver only reads/writes the scene — it **never emits analytics events**.

## Install

```bash
npm install @uptimizr/replay
# Plus the engine you replay into (optional peer deps), e.g. Babylon:
npm install @babylonjs/core
```

The engine packages (`@babylonjs/core`, `@babylonjs/lite`, `three`, `playcanvas`)
are **optional peer dependencies** — install only the driver(s) you use. Replay is
a developer/debug tool and never emits analytics.

## Usage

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
  onPointer: (screen, hitPoint, hitMesh, type) => {
    /* render a pointer marker */
  },
});

const player = new ReplayPlayer(events, driver, { speed: 1, onComplete: () => {} });
player.play(); // play / pause / seek(ms) / stop
```

### Follow a live session

`createCollectorSource` loads a session and then delivers new events while it is live. It
reconnects by itself and loads the session again when events could have been missed, so the
callback must accept events it already has.

```ts
import { createCollectorSource } from "@uptimizr/replay";

const source = createCollectorSource({ endpoint, sessionId, apiKey });

for await (const event of source.backfill()) {
  /* what is stored so far */
}
if (await source.isLive()) {
  const stop = source.follow((events) => {
    /* new events */
  });
}
```

`apiKey` is for development only: a `query:raw` key in a page opens every session of the
project. Use `getHeaders` with a proxy on your own backend elsewhere. The
[live session guide](https://www.uptimizr.com/docs/guides/replay/live/) covers both.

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

With the **global** one-call entry point, pass `backdropUrl` (it reuses the host
page's Babylon loader so the IIFE never bundles a second `SceneLoader`):

```js
await window.UptimizrReplay.replayInScene({
  scene,
  endpoint: "https://collect.example.com",
  apiKey: "utk_…",
  sessionId: "…",
  backdropUrl: "https://example.com/room.glb",
});
```

### three.js

The three driver lives at `@uptimizr/replay/three`. three has no
`scene.activeCamera`, so the `camera` is an explicit option:

```ts
import { ReplayPlayer, fetchSessionEvents } from "@uptimizr/replay";
import { createThreeReplayDriver } from "@uptimizr/replay/three";

const events = await fetchSessionEvents({ endpoint, apiKey, sessionId });

const driver = createThreeReplayDriver({
  scene,
  camera, // required — three has no scene.activeCamera
  onPointer: (screen, hitPoint, hitMesh, type) => {
    /* render a pointer marker */
  },
});

new ReplayPlayer(events, driver, { speed: 1 }).play();
```

Canonical (left-handed) world data is converted back to three's right-handed
frame, and camera orientation is applied via `camera.lookAt(target)` so three
resolves its −Z-forward convention internally. `three` is an **optional peer
dependency** — only needed if you use the three driver.

The replay endpoint requires `ENABLE_RAW_SESSION_RETENTION` on the collector and an API key
holding `query:raw`.

## Design

- `ReplayPlayer` is driven by a pure `update(elapsedMs)`; `play()` just ticks it
  from an animation loop. Seeking backward resets the driver and replays from the
  start, so playback is deterministic.
- `ReplayDriver` is the engine extension point: implement `{ reset, apply }` for
  another engine and pass it to `ReplayPlayer`. Babylon
  (`@uptimizr/replay/babylon`), Babylon Lite (`@uptimizr/replay/babylon-lite`),
  three.js (`@uptimizr/replay/three`), and PlayCanvas
  (`@uptimizr/replay/playcanvas`) drivers ship in the box.

`@babylonjs/core`, `@babylonjs/lite`, `three`, and `playcanvas` are **optional
peer dependencies** — you only need the one whose driver you import.

## Develop

```bash
pnpm --filter @uptimizr/replay build
pnpm --filter @uptimizr/replay typecheck
pnpm --filter @uptimizr/replay test
```

## License

[Apache-2.0](./LICENSE) © Uptimizr.
