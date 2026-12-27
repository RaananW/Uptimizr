---
title: Write your own client
description: Send events to Uptimizr from a native game or any engine without a connector. The minimum events, session rules, coordinates, privacy and what won't work.
lastUpdated: 2026-12-27
---

The collector takes JSON over HTTP, so anything that can send a POST request can use it: a native
desktop, mobile or console game, an in-house engine, or a language we have no package for. There is no
native SDK, so you write the client: the part that reads your engine, builds events and delivers them.

:::note[Check the connectors first]
If your scene runs in a browser, use a [connector](/docs/connectors/overview/). Web builds of Unity,
Godot and other WebAssembly engines use the [web-export packages](/docs/connectors/web-export/).
:::

A working example is
[`examples/godot-native-client`](https://github.com/RaananW/Uptimizr/tree/main/examples/godot-native-client),
a native Godot 4 project with a client in one GDScript file. Our CI runs it against a real collector and
checks the positions it sends. It's a sample to read and adapt, not a supported SDK.

## Send your first event

You need a [running collector](/docs/deploy/collector/) and a project id. The project id is public, so it
can ship inside your game. Never ship an API key: those read data.

```bash
curl -X POST http://127.0.0.1:4318/api/v1/collect \
  -H "Content-Type: application/json" \
  -d '{
    "schemaVersion": "1.0",
    "events": [{
      "type": "session_start",
      "projectId": "<project-id>",
      "sessionId": "test-1",
      "ts": 1798401500723,
      "sdkVersion": "my-game/1.0.0"
    }]
  }'
```

The answer is `{"accepted":1,"rejected":0}`. The dashboard shows the last hour by default, so set `ts` to
the current time to find the session there.

:::caution[Use 127.0.0.1, not localhost]
Some engines, Godot among them, connect to `localhost` over IPv6 first. The collector listens on IPv4
by default, so those requests time out.
:::

## The envelope

Every event carries these fields, next to the ones for its type:

| Field        | Value                                                               |
| ------------ | ------------------------------------------------------------------- |
| `type`       | The event type                                                      |
| `projectId`  | Your project id. All events in one request must have the same one   |
| `sessionId`  | A random id, new for every run of the game, up to 128 characters    |
| `ts`         | When it happened, in milliseconds since 1970, as a whole number     |
| `sdkVersion` | Your client's name and version, up to 64 characters                 |
| `sceneId`    | Optional. The level or area: up to 64 letters, digits and `. _ : -` |

Leave out `visitorId`, because the collector sets it. `url` and `pageMeta` describe a web page, so leave
those out too.

## The events to start with

These seven fill most of the dashboard:

| Event              | Send                                                                  | Fills                                          |
| ------------------ | --------------------------------------------------------------------- | ---------------------------------------------- |
| `session_start`    | Once, first. `connector` and `graphics` are optional                  | Sessions, rendering technology                 |
| `camera_sample`    | `position` and `direction`, about 5 times a second. `fov` is optional | View direction, floor plan, replay camera path |
| `pointer_click`    | `screen`; add `hitPoint` and `hitMesh` if it hit something            | Pointer heatmap, world heatmap                 |
| `mesh_interaction` | `mesh`, `kind` (such as `"pick"`) and `point`                         | Top meshes, interaction kinds, reachability    |
| `frame_perf`       | `fps`, every few seconds. Add `position` to see where it's slow       | Performance panels                             |
| `custom`           | `name` and optional `props`: level complete, item bought              | Variant leaderboard                            |
| `session_end`      | `durationMs` and `reason`, when the game quits                        | Perf-driven churn                              |

- `screen` is `[x, y]` from 0 to 1, with the origin at the top left.
- `kind` is one of `hover`, `pick`, `click`, `drag`, `select`, `squeeze`, `grab`, `release` or `teleport`.
- `reason` is one of `unload`, `hidden`, `manual` or `timeout`. Send `manual` when the player quits.
- `props` is flat: up to 64 entries, each a string of up to 1,024 characters, a number, a boolean or
  `null`. For a position, send three numbers instead of an array.
- `direction` has length 1. `fov` is the vertical angle in radians.
- Send names a developer chose, such as `Crate`, not generated ones such as `StaticBody3D@42`.

All event types and their fields are Zod schemas in
[`@uptimizr/schema`](https://github.com/RaananW/Uptimizr/tree/main/oss/packages/schema/src/events). The
collector refuses an unknown `type` or a wrong value. It accepts a field it doesn't know, so a misspelled
optional field gives no error.

## Convert coordinates

This is the step to get right. **The collector can't tell that a position is mirrored.** The heatmap
still looks like a heatmap, only in the wrong place.

All world-space values use one frame: left-handed, Y up. Convert before you send:

| Engine                             | Position `(x, y, z)` becomes | Direction `(x, y, z)` becomes |
| ---------------------------------- | ---------------------------- | ----------------------------- |
| Unity (left-handed, Y up)          | `[x, y, z]`                  | `[x, y, z]`                   |
| Godot, OpenGL style (right-handed) | `[x, y, -z]`                 | `[x, y, -z]`                  |
| Unreal (left-handed, Z up, cm)     | `[x/100, z/100, -y/100]`     | `[x, z, -y]`                  |

Take the camera's direction as a vector in world space, then convert that. Converting a rotation is
harder, because engines disagree on which way a camera looks: along −Z in Godot, along +Z in Unity.

Describe your engine's own frame in `session_start`, so the data can still be understood later:

```json
"connector": {
  "name": "my-engine",
  "coordinateSystem": { "handedness": "right", "upAxis": "y", "unitScale": 1 },
  "worldFrame": "canonical"
}
```

Then test it. Put an object off every axis, for example at `(1.5, 0.5, -3)`, click it, and compare the
stored `hitPoint` with what you expect. An object on an axis gives the same answer mirrored or not.

## Deliver batches

- **Batch.** Send every 5 seconds or so, with up to 1,000 events and 1 MiB per request. The default
  limit is 300 requests a minute for each IP address, so players behind one address share it.
- **Validate as you build.** One bad event rejects the whole batch with a `400`. The message names the
  event and the field.
- **One request at a time.** It keeps the events in order.
- **Retry the right failures.** Try again after a network error, a `408`, a `429` or a `5xx`, waiting
  longer each time. Drop the batch on any other `4xx`, because the answer won't change.
- **Expect rare duplicates.** The collector doesn't recognise a batch it has already stored. If the
  answer gets lost and you send it again, those events count twice.
- **Limit the queue.** During an outage, drop the oldest camera and performance samples first, and keep
  clicks and custom events.
- **Send the rest on exit.** Hold the quit for a moment while the last batch goes out. On mobile, send
  when the app goes to the background, because it may never come back.
- **Use HTTPS** for anything that leaves your own machine.

[Ingestion](/docs/api/ingestion/) has the limits, the status codes and what our own SDK does.

## Sessions and time

A session is one run of the game. Start it when the player starts playing, not at the splash screen, and
end it when they quit.

The collector stores `ts` as you send it and doesn't correct it. Read the system clock once, at the
start, and add elapsed time from a monotonic timer, so a clock change in the middle of a game can't
reorder the session. On a phone, that timer can stop while the device sleeps, so read the clock again when
the app resumes, and only ever move forward. A player whose clock is a year off shows up a year off.

Measure frame times in real time as well. Many engines scale or cap the time they pass to your update
function, so slow motion or a freeze would give a wrong `fps`.

## Privacy is your job here

Our SDKs follow the [privacy model](/docs/deploy/privacy/) for you. A client of your own has to do it
itself:

- Keep the session id in memory. Don't save it, and don't reuse it in the next run.
- Don't send device ids, advertising ids, account names, email addresses, chat or typed text.
- If you ask players for consent, send nothing until they agree.

## What works differently

- **Replay.** The dashboard replays a native session: the camera path, the clicks, and boxes for your
  objects if you [register a scene proxy](/docs/api/ingestion/#scene-registry-write). You can also
  [load a `.glb` of the level](/docs/guides/replay/#load-your-model-into-the-birdview). Session replay needs
  `ENABLE_RAW_SESSION_RETENTION` on the collector and a key with `query:raw`. Replay _inside
  your own scene_ is JavaScript only, so it doesn't run in a native game.
- **Visitor counts.** Visitors are counted by a daily hash of the IP address and the `User-Agent` header.
  Every copy of your game sends the same header, so players who share an address count as one visitor.
  Session counts aren't affected.
- **Operating system.** The collector reads it from `User-Agent`. Send `my-game/1.0.0 (Windows)`, with
  `Windows`, `Macintosh`, `Linux`, `Android` or `iPhone` in the brackets. The browser is always "Other".
  Never put anything about the player or the device in this header.

## Want a native SDK?

Tell us which engine you would use it with, in
[GitHub Discussions](https://github.com/RaananW/Uptimizr/discussions/categories/ideas). There isn't one
today, and what people ask for decides whether there will be. If you've written a client yourself, show
it to us there.
