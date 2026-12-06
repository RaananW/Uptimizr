# ADR 0058: In-scene live replay: one player, a portable live source, session-scoped tokens

- **Status:** Proposed. Accepted once Babylon.js and three.js both run on these contracts (plan step 3).
- **Date:** 2026-12-06
- **Deciders:** Project owner, engineering
- **Relates to:** [ADR 0003](./0003-privacy-model.md) (raw-retention gate),
  [ADR 0006](./0006-session-replay.md) (replay), [ADR 0015](./0015-replay-ndjson-streaming.md)
  (streaming), [ADR 0032](./0032-live-sessions-and-realtime-presence.md) (live layer, tokens),
  [ADR 0051](./0051-ai-first-analytics-layer.md) §7 (`query:raw`)
- **Will partly supersede, when accepted:** [ADR 0035](./0035-unified-live-follow-replay-window.md)
  §1–2 (the dashboard's internal live playhead)
- **Plan:** [Session replay improvement plan](../phases/session-replay-improvement-plan.md)

## Context

`@uptimizr/replay` re-drives a recorded session in the developer's own scene. Its core, a
`ReplayPlayer` feeding a `{ reset, apply }` driver, is sound. What surrounds it is not:

- **Live follow exists only in the dashboard.** `ReplayPlayer.durationMs` is fixed at construction,
  so ADR 0035 ran a separate playhead inside the dashboard view and deferred a tail mode.
- **Every implementer rebuilds the same visuals.** Drivers move the camera and actors; cursor, click
  marks, labels and playback controls are left to callbacks.
- **Replay competes with the host app.** Camera controls stay attached, and a live SDK client can
  record the replayed camera as a new visit.
- **There is no safe way to replay in a browser.** The events endpoint needs a `query:raw` API key.
  A live token (ADR 0032 §7) covers the whole project: it also opens the project stream, the
  presence roster and the subscription stream, so it can't be handed to a page that should see one
  session.

Two facts shape the live design. SDK batches leave every 5 seconds by default, so live events arrive
in bursts. And events carry no sequence number, only `ts`.

## Decision

1. **One player for recorded and live sessions.** `ReplayPlayer` gains `append()`, a growing
   `durationMs`, `setSpeed()` and two modes, `review` and `follow`. These sit on a new
   `ReplayController` interface that extends `ReplayHandle`, so code that implements `ReplayHandle`
   still compiles. The dashboard moves onto the same player.

2. **Follow mode plays behind the live edge.** The playhead runs `liveDelayMs` (default 6000, just
   over the default flush interval) behind the newest event, at normal speed, so a camera moves
   smoothly between batches. It waits when it reaches the newest event, and jumps forward when it
   falls more than twice the delay behind. `complete` fires only once a `session_end` has played.
   The dashboard passes `liveDelayMs: 0` and keeps its arrival-time click pulses above the player.

3. **Late and repeated events have one rule.** `append()` drops an event already held, comparing type,
   `ts` and the fields that tell same-millisecond events apart. An event that belongs behind the
   playhead is stored in order, so later seeks include it, but is not applied out of order.

4. **The live connection moves into `@uptimizr/replay`,** without React or an engine. A
   `ReplaySource` loads the session, follows it and reports access problems as a typed
   `ReplayAccessError`. The collector keeps only the last 200 events of a session for a new
   connection, so the source reloads the session whenever a connection could have left a gap. A
   `LiveTransport` seam lets a host supply its own connection.

5. **Session-scoped tokens make replay safe in a browser.** A backend holding a `query:raw` key calls
   `POST /api/v1/live/token` with `{ "sessionId": "…" }` and passes the result to the page.
   - Minting requires raw retention and `query:raw`, as reading does.
   - The token reads that session's events (`GET /api/v1/sessions/:id/events`) and live tail, and
     presence reduced to that session. Every other route refuses it, including the project stream
     and the subscription stream.
   - Our client sends it as `Authorization: Bearer`, which keeps it out of URLs and access logs.
     `?token=` stays on the live tail for `EventSource`, and is not added to the events endpoint.
   - Project-wide live tokens are unchanged, and the events endpoint does not accept them.
   - It is signed differently from a project-wide token, so an older collector that shares the secret
     rejects it instead of reading it as project-wide.
   - The response repeats `sessionId`. An older collector ignores the request body and returns a
     project-wide token without it, so a backend must check the field before passing the token on.

6. **Refusals carry a machine-readable `code`.** The replay and live routes add `code` to their
   existing 401 and 403 bodies: `unauthorized`, `missing_capability`, `retention_off`,
   `token_invalid`, `token_expired` or `token_scope`. The `error` text is unchanged.

7. **Replay visuals are a 2D layer over the canvas,** in a new package, `@uptimizr/overlay`. One small
   `SceneProjector` per engine maps world points to the canvas; cursor, click ripples, labels and
   heat draw through it once for all engines. `@uptimizr/heatmap` uses the same layer. Volumetric
   heat, the gaze dome and WebXR stay in-scene.

8. **Replay isolates itself from the host.** Drivers may detach camera controls and restore them on
   `dispose()`. The SDK client gains `pause()` and `resume()`. While paused it emits nothing, and
   open measurements such as a hover are dropped rather than sent half-finished.

9. **Driver callbacks receive the schema event.** The positional signatures keep working, marked
   deprecated, until the next major version.

10. **Babylon.js and three.js come first.** They differ in handedness, camera ownership and controls,
    so together they test the contracts. Babylon Lite and PlayCanvas follow once both work.

## Consequences

### Positive

- Following a live session in one's own scene becomes a single call.
- A browser can replay one session without holding an API key or seeing any other session.
- The dashboard and the SDK share one playhead and one live connection, so fixes reach both.
- New engines need a driver and a projector, not their own cursor, clicks and heat.

### Negative / trade-offs

- In-scene live follow runs about 6 seconds behind by default. A host that lowers the SDK's flush
  interval can lower `liveDelayMs` with it.
- A session-scoped token stays valid until it expires (15 minutes by default), even if the key that
  minted it is revoked. Project-wide live tokens already behave this way.
- Reads made with a token have no API key, so the audit log records the mint, with its session id,
  and not each read.
- `@uptimizr/overlay` is another package to publish. Its first version must be published by hand
  before `@uptimizr/replay` may depend on it.
- A 2D layer can't hide marks behind geometry.

## Alternatives considered

- **Pin the playhead to the live edge.** It is what the dashboard does, and works for a schematic
  view. In the visitor's own scene the camera would stand still and then jump with each batch.
- **Only offer `getToken` and `getHeaders` hooks.** The only token a backend could mint today covers
  the whole project, so the hook would look safe without being safe.
- **Proxy every read through the host's backend.** Still possible with `getHeaders`, but it makes each
  implementer carry a long-lived stream through their own server.
- **Add a sequence number to every event.** It would make deduplication exact, but changes the event
  envelope, all four stores and every connector to solve a same-millisecond edge case.
- **Draw cursors and clicks in each engine's scene.** Four implementations of the same marks, which
  also change the host's scene graph.
- **Prove one engine first.** Cheaper, but a contract shaped by one engine is what the second breaks.
