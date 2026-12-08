---
title: "Session replay: how it was, and how it is now"
description: "Uptimizr replays a visitor's session inside your own 3D scene, without video. What made that hard to use, what one call now does for you, and what comes next."
date: 2026-12-07
updated: 2026-12-08
tags: [replay, release]
image: ./cover.png
imageAlt: "A session replayed from above: a blue dot and cone show where the visitor stands and looks, and an orange line runs to the pedestal they clicked"
discussion: https://github.com/RaananW/Uptimizr/discussions/480
---

Uptimizr can show you what a visitor did in your 3D scene by doing it again, in the scene itself. That
worked before, but using it in your own app took more code than it should. With today's release it's one
call in Babylon.js and three.js, and it can follow a visitor who is in your scene right now.

I believe session replay is Uptimizr's most important feature, and it bothered me that it wasn't easy to
use. That's why I've been reworking it.

## Replay without video

Most session replay tools rebuild a web page from recorded markup. A 3D scene isn't in the markup, so
those tools either show an empty canvas or capture it as images, a few frames per second.

Uptimizr records no pixels. The SDK sends small, timestamped events: where the camera was, what the
pointer hit, which object was clicked, plus any custom events you add. Replay feeds those events back
into a scene. The camera moves the way the visitor moved it, and your code hears about every click
again.

Because it's your real scene, you can pause at any moment and let your own code react. The trade-off is
that the scene still has to match: if you moved the sofa since Tuesday, Tuesday's click lands where the
sofa used to be. The guide to [session replay for WebGL](/docs/learn/webgl-session-replay/) compares both
approaches.

The dashboard has a replay view built in, with no code to write. It draws the scene from above, and if
the visitor is still there, it follows them live:

![The dashboard's session replay panel: the scene from above, a timeline of clicks, camera moves and other events, and buttons to play, resume live, or follow the visitor's camera](./dashboard-replay.png)

## How it was

To replay a session in your own scene, you fetched its events, created a driver for your engine, and
handed both to a player. In three.js:

```ts
import { fetchSessionEvents, ReplayPlayer } from "@uptimizr/replay";
import { createThreeReplayDriver } from "@uptimizr/replay/three";

const events = await fetchSessionEvents({ endpoint, apiKey, sessionId });
const driver = createThreeReplayDriver({
  scene,
  camera,
  onPointer: (screen, hitPoint, hitMesh, type) => {
    /* draw a cursor or flash the mesh */
  },
});

const player = new ReplayPlayer(events, driver, { speed: 1 });
player.play();
```

The snippet is short because it left a lot to you:

- **Live follow stopped at the dashboard.** The player needed the whole session up front, so it couldn't
  follow one that was still growing.
- **You drew everything except the camera and moving objects.** That comment in `onPointer` is where
  your work started: the cursor, the click marks and the highlights. Our own playground had to build its
  own cursor too.
- **Replay competed with your app.** Your camera controls stayed attached, so they could fight the replay
  for the camera. If the Uptimizr SDK was running on the same page, it could record the replayed camera
  as a new visit.
- **The one-call version was for Babylon.js only,** and only in the script-tag build. With the npm
  package you wired the parts together, and a missing permission showed up as
  `replay fetch failed: 403`, without the reason.
- **The browser needed a powerful key.** An API key that can read one session can read every session in
  the project. That's fine on your own machine, but not in a page other people open.

Two things bothered me most. The first is that the easy way was tied to one engine. The second is how
much work it took to get replay running correctly. You already have the scene, and Uptimizr has the
data, so replaying a session should be as simple as possible. Instead it was cumbersome, and you had to
prepare a lot before you saw anything.

## How it is now

This is the whole thing in three.js. In Babylon.js, import from `@uptimizr/replay/babylon` and leave out
`camera`, `renderer` and `controls`:

```ts
import { replaySession } from "@uptimizr/replay/three";

const replay = await replaySession({
  scene,
  camera,
  renderer,
  controls, // your OrbitControls, if you have any
  client, // your app's own Uptimizr client, if it has one
  source: { endpoint, sessionId, getToken }, // getToken asks your server for a token
  live: "auto", // follow the session if it is live right now
  overlay: { cursor: true, clicks: true, meshLabel: true, heat: true },
});

replay.pause();
replay.seek(4_000);
replay.goLive();
replay.dispose(); // gives your camera back
```

- **Recorded or live, it's the same call.** If the visitor is still there, replay follows them. You can
  pause, scrub back and return to live.
- **Live follow is smooth, a few seconds behind.** The SDK sends events in batches, every 5 seconds by
  default. Played the moment they arrive, they would make the camera stand still and then jump. So replay
  stays about 6 seconds behind the newest event.
- **The cursor, clicks, object names and heat are drawn for you,** on a transparent canvas over yours.
  Nothing is added to your scene. One limit: marks are always on top, even when a wall is in front of
  them.
- **Replay stays out of your app's way.** It turns your camera controls off and pauses your Uptimizr
  client. `dispose()` restores both, along with the view your user had.
- **No API key in the page.** Your server asks the collector for a token that reads one session and
  expires after 15 minutes.
- **Errors say what to fix,** such as a setting that's off or a key without the right permission.

Some setup is left. The collector has to allow reading single sessions
(`ENABLE_RAW_SESSION_RETENTION=true`), and for a page other people open, your server needs a small route
that hands out the token. The [replay guide](/docs/guides/replay/) has the full example, and
[replay in a browser, safely](/docs/guides/replay/security/) has the server code.

I want people to use replay to improve their users' experience, in simple steps they can reproduce. I
want better games, and the best UX we can offer in 3D scenes. I think this tool can help with that.

## What comes next

As of 7 December 2026, these parts are planned:

- **Babylon Lite and PlayCanvas.** Both can already
  [load, play and follow a session](/docs/guides/replay/#other-engines) with `createReplaySession`, but you
  turn off the camera controls yourself, and there is no overlay yet.
- **The script-tag build,** which still has only the older Babylon.js call.
- **Playback controls** you can drop in. For now you connect your own buttons to `pause()`, `seek()` and
  `goLive()`.
- **A 2D heatmap** over your scene, on the same transparent canvas.

**Update, 8 December 2026:** all four are on npm.

- [`replaySession`](/docs/guides/replay/#load-play-and-follow-in-one-call) works in Babylon Lite and
  PlayCanvas, with the overlay. (`@uptimizr/replay` 1.3.0, `@uptimizr/overlay` 0.2.0,
  `@uptimizr/babylon-lite` 1.1.0, `@uptimizr/playcanvas` 1.1.0)
- The [script-tag build](/docs/guides/replay/#option-b--script-tag) for Babylon.js follows live sessions and
  draws the overlay too. (`@uptimizr/replay` 1.3.0)
- [`<uptimizr-replay-controls>`](/docs/guides/replay/controls/) adds play, speed, a timeline and a LIVE
  button. (`@uptimizr/replay` 1.3.0)
- [`showScreenHeatmap`](/docs/guides/overlays/#heatmap-over-the-scene) draws a click heatmap over your
  running scene. (`@uptimizr/heatmap` 1.1.0)

The reasoning, including the options we turned down, is in
[ADR 0058](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0058-in-scene-live-replay.md), and
[issue #464](https://github.com/RaananW/Uptimizr/issues/464) tracked the work. If you tried replay before
and gave up, tell us what got in the way. New posts are in the [RSS feed](/blog/rss.xml).

## Shipped recently

This is the first post, so here are the highlights since the start of December. All of it is on npm.

### New

- **Replay and live follow in one call,** as described above. To build your own player or support another
  engine, use the parts on their own: [`createReplaySession`](/docs/guides/replay/#other-engines),
  [`createCollectorSource`](/docs/guides/replay/live/) and a `ReplayPlayer` that can follow a
  [session that is still growing](/docs/guides/replay/#following-a-session-that-is-still-growing).
  (`@uptimizr/replay` 1.2.0)
- **Tokens that read one session.** See [replay in a browser, safely](/docs/guides/replay/security/).
  (`@uptimizr/collector-server` 2.5.0)
- **Marks over your scene.** The new `@uptimizr/overlay` package draws dots, click ripples, labels and
  heat over a Babylon.js or three.js scene, with or without replay. See
  [draw marks over a scene](/docs/guides/screen-overlay/). (`@uptimizr/overlay` 0.1.0)
- **Pause capture.** `client.pause()` and `client.resume()` hold capture without ending the session, for
  example during a cutscene. See [pause and resume](/docs/guides/sessions/#pause-and-resume).
  (`@uptimizr/sdk-core` 1.3.0, and the connectors released with it)
- **Dashboard 3D panels on WebGPU.** Every 3D panel now renders on Babylon Lite over WebGPU, and falls
  back to Babylon.js and WebGL in browsers without it. The rendering code for the world heatmaps is about
  13 times smaller than before. See
  [which engine draws a 3D panel](/docs/guides/custom-panels/#which-engine-draws-a-3d-panel).
  (`@uptimizr/dashboard` 1.4.0, `@uptimizr/react` 1.6.0)
- **Models behind a Babylon Lite replay.** You can now
  [load a `.glb` as a backdrop](/docs/guides/replay/#loading-a-scene-backdrop) there too.
  (`@uptimizr/replay` 1.1.0)
- **Camera shape in three.js.** The [three.js connector](/docs/connectors/three/) records the camera's
  aspect ratio, so a replay puts the visitor's cursor in the right place even if your window has a
  different shape. (`@uptimizr/three` 1.1.0)

### Check these when you upgrade

- **Right-handed Babylon.js scenes** (`useRightHandedSystem = true`) no longer appear mirrored in
  heatmaps, scene backdrops and replays. Sessions recorded before the update stay mirrored in the
  dashboard, and a few things need to be redone:
  [the steps are in the docs](/docs/connectors/babylon/#right-handed-data-from-before-120). Update both
  packages together. (`@uptimizr/babylon` 1.2.0, `@uptimizr/heatmap` 1.0.4)
- **The live project stream respects your privacy setting.** It used to send full events, including page
  URLs and visitor hashes, to any key with the `query` capability, even with
  `ENABLE_RAW_SESSION_RETENTION` off. Upgrade if you rely on that setting. Custom panels that read more
  than the event type, session, time and scene from [this stream](/docs/api/query/) now need a
  `query:raw` key with the setting on. See [privacy](/docs/deploy/privacy/).
  (`@uptimizr/collector-server` 2.5.0)
- **3D panels from `@uptimizr/react` in your own app** have a new optional peer dependency. Install all
  three, so every browser can render them:
  `npm install @babylonjs/lite @babylonjs/core @babylonjs/loaders`. (`@uptimizr/react` 1.6.0)

### Deprecated

In the Babylon.js and three.js replay drivers, `onPointer`, `onMeshInteraction`, `onCustom` and the other
separate callbacks still work, but are deprecated. Use
[`onEvent`](/docs/guides/replay/#reacting-to-events), which receives each event as it was recorded.
(`@uptimizr/replay` 1.2.0)

### Fixed

- **Live follow in the dashboard** no longer loses clicks and camera moves when the connection drops or a
  busy session sends a lot at once, and "Resume live" takes you to what the visitor is doing now. See
  [the replay guide](/docs/guides/replay/#in-the-dashboard-replay--live-follow).
  (`@uptimizr/dashboard` 1.4.1, `@uptimizr/react` 1.6.1)
- **In-scene heatmaps in Babylon.js** no longer disappear when the world origin leaves the view, and the
  gaze skydome shows its heat colors instead of plain white. See
  [in-scene heatmap overlays](/docs/guides/overlays/). (`@uptimizr/heatmap` 1.0.4)
- **Pointer positions on high-DPI screens.** With `adaptToDeviceRatio` on a 2× display, the
  [Babylon.js connector](/docs/connectors/babylon/#pointer-coordinates) squeezed the pointer heatmap into
  the top-left quarter, and crosshair clicks in first-person scenes were picked from the wrong spot.
  Events already collected keep their old positions. (`@uptimizr/babylon` 1.1.5)
- **Missed hovers in Babylon Lite.** A pointer that came to rest on an object could go unnoticed by
  [`hover_dwell`](/docs/guides/mesh-tracking/#hover-hesitation-hover_dwell--opt-in).
  (`@uptimizr/babylon-lite` 1.0.12)
- **Security update for the collector.** A dependency refresh clears a critical advisory in `cross-spawn`
  (GHSA-ghv9-86vm-4v8m). If you [host a collector](/docs/deploy/collector/), upgrade.
  (`@uptimizr/collector-server` 2.4.2)
