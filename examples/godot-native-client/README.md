# Native client sample (`examples/godot-native-client`)

A native Godot 4 game that sends its own events to an Uptimizr collector. There is no browser, no
JavaScript and no `@uptimizr/*` package: `uptimizr_client.gd` posts JSON to `/api/v1/collect`.

It is the working example behind
[Write your own client](https://www.uptimizr.com/docs/connectors/write-your-own-client/). Read it and
adapt it. It is **not a supported SDK**, and native SDKs stay out of scope
([ADR 0045](../../docs/adr/0045-web-export-engine-connectors.md)). For a Godot **web** build, use
[`@uptimizr/godot`](../../oss/packages/godot/README.md) instead.

| File                 | Purpose                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `uptimizr_client.gd` | The client: session, camera and FPS samples, batches, retries, coordinate conversion.         |
| `main.gd`            | What a game adds: start, stop, and one call per click.                                        |
| `main.tscn`          | A camera, a `Crate` and an `Orb`. Both sit off every axis, so a mirrored position is visible. |
| `scene-proxy.json`   | The objects' boxes, for the dashboard's 3D panels.                                            |

## Run it

With a [collector running](https://www.uptimizr.com/docs/deploy/collector/) and its project id:

```bash
godot --path examples/godot-native-client -- --endpoint=http://127.0.0.1:4318 --project=<project-id>
```

Click the objects, then close the window. Add `--demo` for a scripted 8-second session that quits by
itself, and `--headless` before `--path` to run that without a window.

Use `127.0.0.1` rather than `localhost`: Godot resolves `localhost` to IPv6 first, and the collector
listens on IPv4 by default.

## See it in the dashboard

The 3D panels and the session replay show the objects as labelled boxes once the scene has a backdrop.
`scene-proxy.json` describes this one, already in the wire frame. Register it once, with a key that has
`annotate` (the one `uptimizr init` prints does):

```bash
curl -X PUT http://127.0.0.1:4318/api/v1/scenes/native-room/representation \
  -H "x-api-key: <api-key>" -H "Content-Type: application/json" \
  -d @examples/godot-native-client/scene-proxy.json
```

The session replay also needs `ENABLE_RAW_SESSION_RETENTION` on the collector and a key with `query:raw`.

## How it is tested

`examples/playground/e2e/godot-native.spec.ts` runs the demo headless against the test collector and
compares the stored positions with `main.tscn`. It needs the Godot editor and skips without it:

```bash
pnpm godot:fetch      # once
pnpm test:e2e:godot   # also runs the web-export spec, which skips without `pnpm godot:export`
```
