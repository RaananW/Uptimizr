---
title: "Can a native game use Uptimizr? Yes, if you write the client"
description: "Our connectors are for the web, but the collector only takes JSON over HTTP. We sent it a native Godot game to see what works, what doesn't, and what bites."
date: 2026-12-28
tags: [engineering, native, godot]
image: ./cover.png
imageAlt: "A native Godot session replayed from above: the player's view cone, and a ray to the orb they clicked"
draft: true
---

Uptimizr is analytics for 3D on the web. Our site says so, and so do our connectors: Babylon.js,
three.js, PlayCanvas, and the web builds of Unity and Godot. But the part that receives the data is a
server that takes JSON over HTTP. So if all we do is receive events over an API, what stops a native
game from using it?

Nothing does. There's no browser check, and the project id is the only thing a client needs to know.
What's missing is the client itself. Our SDK is JavaScript, so a native game has to bring its own.

I didn't want to say that without trying it. So there is now a
[native Godot 4 game](https://github.com/RaananW/Uptimizr/tree/main/examples/godot-native-client) in the
repository that sends its own events, and a guide to
[writing your own client](/docs/connectors/write-your-own-client/) for any engine.

## What it took

One GDScript file of about 250 lines. It starts a session, samples the camera five times a second and
the frame rate every two seconds, and sends a batch every five seconds. The game itself adds three
things: start, stop, and one call per click.

![The dashboard replaying a native Godot session from above. A blue cone shows where the player looked, and an orange ray goes from the camera to the orb they clicked.](./native-session-replay.png)

That is Godot running natively on Windows, replayed in the same dashboard as any web scene. Heatmaps, top
objects, performance and custom events filled in too, because the dashboard only ever sees events. It
doesn't know what sent them.

## What bites

Sending JSON is the easy part. These are the parts to watch:

- **A mirrored position is accepted without a word.** Godot is right-handed and our wire format is
  left-handed, so Z has to change sign. Forget it, and you get a heatmap that looks fine and is wrong.
  [The last post](/blog/mirrored-and-nothing-looked-wrong/) was about exactly this, so the sample's test
  puts its objects off every axis and compares the stored positions with the scene file.
- **`localhost` didn't work.** Godot looked it up as an IPv6 address, and the collector listens on IPv4
  by default. The requests timed out, the game quit normally, and nothing said why. Use `127.0.0.1`, and
  have your client log a warning when it can't deliver.
- **One bad event rejects its whole batch.** The error names the event and the field, so read it during
  development instead of only checking for a `200`.
- **Privacy moves to you.** Our SDK keeps the session id in memory and sends nothing that identifies a
  person. In your own client, that's your code's job.

## What you don't get

- **Replay inside your own game.** Replay in the dashboard works, over boxes for your objects or a `.glb`
  of the level. Re-driving a session in your own scene is JavaScript only.
- **Exact visitor counts.** We count visitors by a daily hash of the IP address and the user agent. Every
  copy of a game sends the same user agent, so two players behind one address count as one. Sessions are
  counted correctly.
- **An SDK we support.** The Godot sample is there to read and adapt. Our CI runs it on every pull
  request, so it keeps working, but it isn't a package.

## Which engine would you use?

We [decided against native SDKs](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0045-web-export-engine-connectors.md)
in June, because each engine would need its own copy of the session, batching and delivery code. As of
December 2026 that still stands, and it's the kind of decision that real demand can change.

So if you would use Uptimizr in a native game, tell us which engine, in
[GitHub Discussions](https://github.com/RaananW/Uptimizr/discussions/categories/ideas). And if you write
a client yourself, show it to us there.

New posts are in the [RSS feed](/blog/rss.xml).
