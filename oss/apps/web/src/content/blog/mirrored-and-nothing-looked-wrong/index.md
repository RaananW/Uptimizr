---
title: "Mirrored, and nothing looked wrong: coordinate systems in 3D analytics"
description: "A heatmap mirrored front to back still looks like a heatmap. Four coordinate bugs we fixed in December, why none looked wrong, and how we test for them now."
date: 2026-12-21
tags: [engineering, babylon, heatmaps, release]
---

Most analytics bugs show up as missing data, or as a page that breaks. The bugs in this post showed up
as data. A heatmap that is mirrored front to back still looks like a heatmap: the heat still gathers
around objects, and the camera paths are still smooth curves. Nothing crashes, and nothing tells you
the visitor clicked the other side of the room.

The oldest of these was there from the first version of Uptimizr. It was confusing, because Uptimizr
supports engines with different coordinate systems (Babylon.js is left-handed, three.js is right-handed),
so mirrored data always looked plausible. Only when I went deep into the positions behind some results
did I find the bug.

In December we fixed four bugs like it. Three are about which way the Z axis points, and one is about what a
pixel is. If you write code that moves positions between engines, or between the browser and a server,
you may have one of these too.

## Two kinds of 3D

A 3D engine has to decide which way Z points when X points right and Y points up. Babylon.js picks
"into the screen" by default, which makes it **left-handed**. three.js, PlayCanvas, glTF and WebXR pick
"out of the screen", which makes them **right-handed**. The same scene in the two systems is a mirror
image along Z.

Uptimizr has connectors for both kinds, and one dashboard that draws data from all of them. So all
world-space data on the wire uses one frame: left-handed, y-up, one unit per unit.
[ADR 0018](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0018-coordinate-frame-and-connector-provenance.md)
made that call, and every connector converts at the moment it sends:

- A position or a direction negates Z.
- A rotation quaternion `(x, y, z, w)` becomes `(-x, -y, z, w)`.
- A box `[minX, minY, minZ, maxX, maxY, maxZ]` becomes `[minX, minY, -maxZ, maxX, maxY, -minZ]`. Its
  Z bounds swap places, or the box turns inside out.
- Screen positions and UVs don't change. They were never in the engine's frame.

Each session also records the engine's own frame in `connector.coordinateSystem`, so it's clear later
what was converted.

That's the plan. Each bug below is a place where the plan didn't reach.

## Why a mirror passes for real data

A crash points at the line that failed. A mirror points nowhere, for three reasons:

- **Scenes are roughly symmetric.** A room, a product on a turntable, a level with a corridor down the
  middle: flip it along Z and the heat still lands on something plausible.
- **Round trips hide it.** If the code that records and the code that replays share the same wrong
  assumption, the replay looks perfect. Two mirrors make a correct image. The bug only shows when one
  side is right and the other isn't.
- **Points on an axis don't move.** A test that clicks the centre of the screen, or puts an object at
  `(0, 0, 5)` and looks at it straight on, gets the same answer mirrored or not.

## The engine that didn't need converting

The three.js and PlayCanvas connectors converted from the first day, because everyone knew those
engines were right-handed. Babylon.js was the one that broke, because its default already matched the
wire frame, so its connector sent coordinates as they were.

But Babylon.js has a switch: `scene.useRightHandedSystem = true`. Some apps turn it on, often
to match glTF content, and in those apps every position, hit point and bounding box was sent mirrored along Z.
Heatmaps, scene backdrops and replays in the dashboard showed it all flipped front to back.

The fix ([#478](https://github.com/RaananW/Uptimizr/pull/478)) reads the switch for every sample, so it
doesn't matter whether you set it before or after `trackScene`. It also marks converted sessions with
`connector.worldFrame: "canonical"`.

While we were there, we found the same bug the other way around. WebXR poses are right-handed whatever
the scene is, so the headset position of a
[guardian boundary](/docs/guides/events/#guardian--boundary-touch-heatmap-room-scale-vr-comfort) contact
was mirrored in ordinary, left-handed scenes.

See [right-handed scenes](/docs/connectors/babylon/#right-handed-scenes) in the Babylon.js connector docs.

## The setting you can't read

Babylon Lite can also be right-handed: bundle your app with the `babylon-lite-rh`
[condition](https://doc.babylonjs.com/lite/07-right-handed-system) and it is. This time there is no
property to read. The choice is made when the app is bundled, and Lite doesn't export it.

What Lite does have is cameras. A Lite camera looks down the +Z axis of its world matrix, or down −Z in
a right-handed build. So the connector makes a throwaway camera that looks along world +Z and checks one
number:

```ts
import { createFreeCamera } from "@babylonjs/lite";

// Simplified from @uptimizr/babylon-lite
export function liteHandedness(): "left" | "right" {
  const { worldMatrix } = createFreeCamera({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  return worldMatrix[10] < 0 ? "right" : "left";
}
```

It needs no scene and no GPU, so it runs before anything is recorded.

The harder part was the release. Four packages assumed a left-handed Lite: the connector that records,
and replay, the overlay and the heatmap, which put the data back into your scene. Fixing only the
recording would have broken the replay, because replay was undoing a mirror that was no longer there.
So all four changed in one pull request ([#494](https://github.com/RaananW/Uptimizr/pull/494)), and you
need to update them together.

See [right-handed builds](/docs/connectors/babylon-lite/#right-handed-builds) in the Babylon Lite docs.

## The texture that ran backwards

The dashboard's view-direction dome shows where visitors looked, as markers on a sphere or as heat on
a skydome. The markers were right, and the skydome heat was mirrored along X.

This one wasn't handedness. The sphere that both Babylon.js and Babylon Lite build has a texture
coordinate `u` that runs against the azimuth and starts half a turn away. The heat texture assumed the
opposite. The markers didn't use the texture, so they were fine
([#481](https://github.com/RaananW/Uptimizr/pull/481)).

The new test is what changed our habits. It puts one bin of heat off every axis, so a mirrored or
turned texture misses it. Then it builds the real sphere with each engine's own builder and checks that
the hottest pixel is on the side the marker is on. It doesn't check our math against our own math.

## The pixel that was two pixels

On a 2× display, one CSS pixel is two device pixels. Browsers report pointer positions in CSS pixels.
Engines render in device pixels, or in CSS pixels, depending on their settings.

- In **Babylon.js** with `adaptToDeviceRatio`, the connector divided the pointer position by the render
  size, which is in device pixels. The pointer never got past halfway, so the whole pointer heatmap was
  squeezed into the top-left quarter. In first-person scenes, the crosshair pick landed in a corner
  ([#458](https://github.com/RaananW/Uptimizr/pull/458)).
- In **Babylon Lite**, our own docs told you to pass `pickPixelRatio: window.devicePixelRatio`. But
  Lite's picker already takes CSS pixels, so the option doubled the position, and clicks were recorded
  on whatever was further down and to the right
  ([#488](https://github.com/RaananW/Uptimizr/pull/488)). The option now only applies to a picker of
  your own, so apps that followed the docs record the right object without any change.

The playground now runs a Babylon.js scene at `deviceScaleFactor: 2` in an end-to-end test, so this
can't come back unseen.

## What we took from it

- **Test off every axis.** Put test points and objects where a flip in X, Y or Z moves them, in scenes
  that aren't symmetric.
- **Compare with something you didn't write.** The engine's own geometry or a known screen position,
  not the inverse of your own conversion.
- **Test both halves on their own.** Check recording against the wire frame, and replay against the
  scene's frame, so two matching mistakes can't cancel out.
- **Test pointers on a 2× screen,** not only on a 1× one.
- **Write down the frame.** Data that says which frame it is in can be fixed later. Data that doesn't
  can't.

That last one is the painful part. Sessions recorded in a right-handed Babylon Lite build before the
fix say `"left"`, like correct ones, so nothing can tell them apart. They stay mirrored in the
dashboard. The Babylon.js fix added `worldFrame` for exactly this reason.

Analytics data has to be right, and you have to check that it is, for the person looking at it and,
these days, for the agent processing it too. Both need the same view of the data to reach the right
conclusion.

## Check these when you upgrade

- **Right-handed Babylon Lite builds:** update `@uptimizr/babylon-lite`, `@uptimizr/replay`,
  `@uptimizr/overlay` and `@uptimizr/heatmap` together. Older versions of the last three show the new data
  mirrored in your scene. Sessions recorded before the update stay mirrored; the
  [steps after updating](/docs/connectors/babylon-lite/#right-handed-builds) cover the time range, scene
  proxy and regions. (`@uptimizr/babylon-lite` 1.1.1, `@uptimizr/replay` 1.3.1, `@uptimizr/overlay` 0.2.1,
  `@uptimizr/heatmap` 1.1.1)
- **Babylon Lite apps that pass `pickPixelRatio`** need no change. You can remove the option unless you
  pass your own `picker`. See the [connector options](/docs/connectors/babylon-lite/).
  (`@uptimizr/babylon-lite` 1.1.0)
- **The dome's skydome** is fixed for sessions recorded earlier too, so its heat may move when you
  update the dashboard. See [serve the dashboard](/docs/deploy/dashboard/). (`@uptimizr/dashboard`
  1.4.2, `@uptimizr/react` 1.6.2)

## Shipped since last time

Since [the last post](/blog/session-replay-how-it-was-and-is-now/) on 7 December. All of it is on npm.

### New

- **Replay in one call in Babylon Lite and PlayCanvas.** `replaySession` replays a visitor's session in
  your own scene, follows it while it is live, draws the visitor's cursor, clicks and heat on top, and
  gives your camera back afterwards. See [session replay](/docs/guides/replay/) and
  [draw marks over a scene](/docs/guides/screen-overlay/). (`@uptimizr/replay` 1.3.0,
  `@uptimizr/overlay` 0.2.0, `@uptimizr/babylon-lite` 1.1.0, `@uptimizr/playcanvas` 1.1.0)
- **Playback controls you don't have to build.** `<uptimizr-replay-controls>` puts play, speed, a
  timeline that marks clicks, custom events and errors, and a **LIVE** button over your scene, in any
  framework or none. See [playback controls](/docs/guides/replay/controls/). (`@uptimizr/replay` 1.3.0)
- **Live replay without a build step.** The script-tag build of replay follows a live session and draws
  the visitor's pointer and clicks over your Babylon.js scene. See
  [session replay](/docs/guides/replay/#option-b--script-tag). (`@uptimizr/replay` 1.3.0)
- **A click heatmap over your running scene.** `showScreenHeatmap` draws it over the canvas, in
  Babylon.js and three.js, and it stays on the objects while you move the camera. See
  [heatmap over the scene](/docs/guides/overlays/#heatmap-over-the-scene). (`@uptimizr/heatmap` 1.1.0)

### Improved

- **Script-tag bundles less than half their old size,** so adding Uptimizr with a script tag costs your
  visitors less. Your code stays the same. See [install via CDN](/docs/connectors/cdn/).
  (`@uptimizr/babylon` 1.2.1, `@uptimizr/babylon-lite` 1.1.0, `@uptimizr/three` 1.1.1,
  `@uptimizr/playcanvas` 1.1.0, `@uptimizr/aframe` 1.0.14, `@uptimizr/unity`, `@uptimizr/godot` and
  `@uptimizr/unreal` 0.3.7, `@uptimizr/replay` 1.3.0)
- **Mouse-wheel zoom counts as a camera gesture** on Babylon.js, Babylon Lite, three.js, PlayCanvas,
  react-three-fiber and A-Frame, so the navigation mix includes the most common way people zoom on a
  desktop. Before, only drags and pinches were recorded. See
  [camera gestures](/docs/guides/events/#camera-gestures-camera_gesture). (`@uptimizr/sdk-core` 1.4.0,
  `@uptimizr/babylon` 1.3.0, `@uptimizr/babylon-lite` 1.2.0, `@uptimizr/three` 1.2.0,
  `@uptimizr/playcanvas` 1.2.0, `@uptimizr/r3f` 1.0.15, `@uptimizr/aframe` 1.0.15)

### Fixed

- **Right-handed Babylon Lite builds, `pickPixelRatio` on high-DPI screens, and the mirrored skydome,**
  as described above.
- **Dolly gestures on Babylon.js and Babylon Lite.** Moving an arc-rotate camera closer to its target or
  further away, for example with a pinch, is now recorded as a `dolly`. Before, these gestures were
  dropped, so the navigation mix never showed any. See
  [camera gestures](/docs/guides/events/#camera-gestures-camera_gesture). (`@uptimizr/sdk-core` 1.4.0,
  `@uptimizr/babylon` 1.3.0, `@uptimizr/babylon-lite` 1.2.0)
- **A full beacon quota no longer holds up your data.** When the browser refuses a beacon, the SDK sends
  the batch with a regular request instead of retrying later. A backlog after an outage drains in
  milliseconds rather than seconds, and one very large event no longer holds up everything after it. See
  [ingestion](/docs/api/ingestion/) and [sdk-core](/docs/connectors/sdk-core/). (`@uptimizr/sdk-core`
  1.4.0)

New posts are in the [RSS feed](/blog/rss.xml).
