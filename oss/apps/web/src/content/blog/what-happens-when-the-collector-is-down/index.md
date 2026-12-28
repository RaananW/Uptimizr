---
title: "What happens to your events when the collector is down for 30 seconds"
description: "sendBeacon says a batch was queued, not that it arrived. We stopped a collector for half a minute, counted what was lost, and changed how the SDK delivers events."
date: 2027-01-04
tags: [engineering, sdk, release]
---

Every collector is down now and then. You restart it for an upgrade, its database takes a moment to come
back, or a proxy in front of it reloads. Half a minute later everything works again, and the dashboard
shows a small dip that looks like a quiet moment.

It wasn't a quiet moment. The events of that half minute were gone, and our SDK had counted them as
delivered. `@uptimizr/sdk-core` 1.5.0 fixes that. This post is about why it happened, what we measured, and
what the fix costs, because it isn't free. If you run a collector, also read
[what to check when you upgrade](#check-these-when-you-upgrade): one of the changes can stop it from starting.

## A beacon is not a receipt

`navigator.sendBeacon` exists for the moment a page closes. You hand the browser some data, and the
browser sends it even if the page is gone by then. It returns `true` or `false`, and that is easy to
misread. `true` means the browser has queued the data. It doesn't mean that anyone received it.

You can try it on a page served from `localhost`, with a port where nothing is listening:

```js
navigator.sendBeacon("http://localhost:45398/collect", "hello"); // true
await fetch("http://localhost:45398/collect", { method: "POST", body: "hello" });
// TypeError: Failed to fetch (Chromium's wording)
```

Our SDK used beacons all the time, not only when the page closed. It has had a retry with backoff
[since version 1.1.4](https://github.com/RaananW/Uptimizr/blob/main/oss/packages/sdk-core/CHANGELOG.md),
but a retry needs a failure to react to, and a beacon almost never reports one. So during an outage, the
retry didn't run.

## Counting what gets lost

We wanted a number, so we ran the published packages side by side. Four browser tabs used `sdk-core`
1.4.1 and four used 1.5.0, all with default settings and all sending to the same collector. Each tab sent
a numbered click and a numbered custom event twice a second, plus five camera samples a second.

Then we killed the collector's process, started it again on the same database about 30 seconds later, and
counted the numbered clicks and custom events in the database. We did that twice. With the restart, the
collector was away for 32 seconds each time.

| SDK   | Events sent | Lost  | Stored twice |
| ----- | ----------- | ----- | ------------ |
| 1.4.1 | 1,494       | 1,020 | 0            |
| 1.5.0 | 1,462       | 0     | 0            |

![Events per second in the second run, before, during and after an outage of 32 seconds. With sdk-core 1.4.1, 510 of 740 events are lost: nearly everything from the outage, and some from the two seconds before it. With 1.5.0, none of 726 are lost.](./outage.png)

The chart shows the second run, from 5 seconds before the outage to 4 seconds after it. Its totals are for the
whole run, which was a few seconds longer. Over both runs, the old version sent 154 beacons while nothing was
listening, and all 154 returned `true`. It also lost some events from the two seconds before the outage,
because they were still waiting for the next batch.

With 1.5.0, the events arrive late instead of never. The first batch came in 9 to 26 seconds after the
collector was back, depending on how long each tab was still waiting before its next attempt.

This was Chromium 161, `@uptimizr/collector-server` 2.6.0 on its default DuckDB store, and everything on
one machine. The ratio depends on how long you watch before and after the outage. What matters is
that nearly everything from the outage was lost.

## What it does now

While the page is open, a batch goes out with `fetch`, and the SDK waits for the answer. A network error, a
`5xx`, `408` or `429` means the batch goes back to the front of the queue and is sent again. When the page
is closed or hidden, what is still queued goes out with a beacon, as before, because that is what beacons are
good at.

These were the hard parts:

- **Pages close in the middle of a request.** A normal `fetch` dies with its page. One with `keepalive`
  is finished by the browser, and we checked that in Chromium, Firefox and WebKit, both for leaving a page
  and for closing the tab. But Chromium tells the closing page that the request failed, and then delivers
  it. If the SDK believed that, it would send the batch a second time on many page exits.
- **`keepalive` has a quota.** In Chromium, all such requests and beacons of a page share 64 KiB. A request
  over the quota fails with the same error as a collector that is down. So when a `keepalive` request fails,
  the SDK tries once more without it, right away.
- **Some requests never end.** Batches go out one at a time, so a request that hangs holds up all the
  others. The SDK gives up after 45 seconds. That is long on purpose, because the collector may have
  stored a batch we give up on. After that, it stops asking for `keepalive` until an answer comes:
  Chromium keeps the connection of such a request open even after it is aborted, and over HTTP/1.1 it has
  only six per host.
- **Everyone comes back at once.** The wait between attempts doubles from 1 second up to 60. If all your
  visitors failed together, they would also retry together, just when the collector is starting. Now each
  wait is shortened by a random part of up to half.
- **Workers have no beacon.** With [`offload: "worker"`](/docs/connectors/sdk-core/#worker-offload-opt-in), an
  option that moves the SDK's processing and sending off the main thread, the SDK already used `fetch`, so it did
  retry. Both ways now share the code for one attempt, with the same time limit.

The queue is limited to 1,000 events by default. If an outage fills it, the oldest camera and performance
samples are dropped first, and clicks and custom events only when no samples are left. The reasoning is in
[ADR 0064](https://github.com/RaananW/Uptimizr/blob/main/docs/adr/0064-fetch-while-the-page-is-open.md),
and [delivery in the SDK docs](/docs/connectors/sdk-core/#delivery) has the short version.

## What it costs

**A batch can now arrive twice.** If the collector stores a batch and its answer gets lost, the SDK can't
know, so it sends the batch again. It can also happen when a tab closes while a batch is being sent. We saw
no repeats in the runs above, but
[our browser test](https://github.com/RaananW/Uptimizr/blob/main/examples/playground/e2e/delivery-retry.spec.ts)
forces one: the collector dies after storing a batch and before answering, and exactly that batch is stored
twice.

As of January 2027, the collector doesn't filter repeats. Each request carries a random `meta.batchId` that
stays the same when a batch is sent again, so repeats can be recognised, but nothing uses it so far. Around an
outage, counts can now be slightly too high. Before, they were too low, and nothing told you by how much.

**Some events can still be lost:**

- If visitors close the page or switch to another tab during the outage, the queued events go out by beacon,
  once, to a collector that isn't there. On a phone, a hidden page may never come back, so the SDK can't wait.
- If a worker is sending a batch when the page closes, Chromium drops that request. Other browsers drop it
  only when it is too large for `keepalive`. This was so before, and it only applies with
  `offload: "worker"`.
- If an outage is long enough to fill the queue with clicks and custom events, the oldest are dropped.

## Check these when you upgrade

- **A proxy in front of your collector** needs a look before you update the SDK. The collector itself already
  does the right thing. (`@uptimizr/sdk-core` 1.5.0 and the connectors released with it)
  - **CORS headers on every answer, errors included.** The browser hides an answer without them, so it looks
    like an outage. The SDK then sends the same batch again and again, it may be stored each time, and later
    events wait behind it.
  - **No cookie check on `/api/v1/collect`.** A beacon sends the cookies the browser allows. The SDK's
    cross-origin `fetch` sends none, so a proxy that asks for one now refuses the batches.

  With `debug: true`, the SDK logs a hint after three attempts in a row without a readable answer. See
  [behind a proxy](/docs/api/ingestion/#behind-a-proxy).

- **`AUDIT_RETENTION_DAYS` stops the collector if it isn't a number of 0 or more.** A typo such as `30d` used
  to keep the audit log forever without telling you. If you used `-1` or a word to keep it forever, set `0`.
  If you change `30d` to `30`, rows older than 30 days are deleted. See
  [configuration](/docs/deploy/collector/#configuration). (`@uptimizr/collector-server` 2.6.0)
- **The first start on Postgres and SQL Server builds an index** if you [track
  nodes](/docs/guides/mesh-tracking/#scene-actors-node_transform--opt-in). The collector accepts no requests
  until it is done: about 8 seconds for 4.6 million samples on Postgres in our test. Raise the startup limit
  of whatever supervises the process, because an interrupted build starts from the beginning. Pick a quiet
  period, or choose the moment yourself by running `uptimizr migrate` with the new version first: other
  running collectors can't store node samples during the build, and the clicks and custom events in the same
  batch wait with them. (`@uptimizr/collector-server` 2.6.0)
  - **On SQL Server,** the collector gives up on a batch after 15 seconds. `sdk-core` 1.5.0 sends it again; with
    earlier versions it is lost, unless you use `offload: "worker"`.
  - **On Postgres,** batches wait until the build is done, unless your database limits how long a statement may
    run; then it's as on SQL Server. If the build takes more than 45 seconds, `sdk-core` 1.5.0 sends them again,
    and they can be stored more than once.

  See [upgrades that build an index](/docs/deploy/collector/#upgrades-that-build-an-index).

- **Upgrade the collector before `@uptimizr/mcp` or `@uptimizr/agent-core`.** The `mesh_trend` tool now offers
  up to 2,000 rows, and collectors up to 2.5.3 refuse more than 1,000. See the
  [MCP server](/docs/guides/mcp/). (`@uptimizr/mcp` 1.3.0, `@uptimizr/agent-core` 1.4.0)

## Shipped since last time

Since the [last round-up](/blog/mirrored-and-nothing-looked-wrong/) on 21 December. All of it was released on
28 December and is on npm. The changes are grouped by what you use.

### Sending events

All of these are in `@uptimizr/sdk-core` 1.5.0. You get it with the current version of your connector. See
[sdk-core](/docs/connectors/sdk-core/).

- **Batches survive a short outage,** as described above.
- **Stop and start.** A client that is stopped and started again right away, as when a component remounts, now
  records the new run too.
- **With `offload: "worker"`:**
  - A worker file that can't load, because of a wrong URL or a strict content security policy, no longer stops
    delivery without an error. The SDK moves the work to the main thread and keeps the queued events.
  - A backlog of large events, such as errors with long stack traces, goes out in several requests. Before, it
    could be one request that the collector refused for its size, and the events were lost.
  - Stopping no longer cuts off a batch that is being sent, and the last events of a run keep their scene when
    you restart in another one.

### Hovers and clicks

See [object interactions](/docs/guides/mesh-tracking/#hover-hesitation-hover_dwell--opt-in).

- **Cheaper hover capture on three.js and PlayCanvas.** It casts at most one ray every 100 ms while the pointer
  moves, instead of one per move, and still catches a pointer that comes to rest. Tune it with
  `hoverDwell.pickIntervalMs`. (`@uptimizr/three` 1.3.0, `@uptimizr/playcanvas` 1.3.0)
- **More accurate hover hesitation on Babylon.js.** Time in another tab no longer counts, and an object that is
  clicked right after the pointer reaches it is no longer reported as hesitation. The second part is fixed on
  Babylon Lite too. (`@uptimizr/babylon` 1.3.2, `@uptimizr/babylon-lite` 1.2.2)
- **No lost clicks on Babylon Lite** when the GPU can't tell what was under the pointer. The click or move is
  recorded without an object, and the failure no longer shows up as an error in your page. See
  [Babylon Lite](/docs/connectors/babylon-lite/). (`@uptimizr/babylon-lite` 1.2.2)

### The dashboard

All of these are in `@uptimizr/dashboard` 1.5.0 and `@uptimizr/react` 1.7.0. See
[serve the dashboard](/docs/deploy/dashboard/).

- **Panels load when you scroll to them,** and live updates refresh only the panels on screen. Opening the
  overview takes 12 to 17 requests instead of about 70. The Load button no longer ignores a click during a
  background refresh. See [when panels load](/docs/deploy/dashboard/#when-panels-load).
- **Two people can watch live sessions from the same network** without running into the collector's default rate
  limit.
- **The part-popularity leaderboard loads again.** It asked for more rows than the collector allows, so it
  failed for every project. In scenes with hundreds of meshes, the trend now covers the whole time range, and
  the arrow for rising or falling interest also appears for ranges of one to three weeks. Update the dashboard
  to get this: updating only the collector makes the old panel load, but it can show a wrong trend there. A
  single open session no longer shows an arrow, because it had nothing to compare.
- **The variant leaderboard keeps the success event you picked** while live data comes in.

### Running a collector

All of these are in `@uptimizr/collector-server` 2.6.0, with the store packages at 2.3.0. See
[run the collector](/docs/deploy/collector/).

- **List and revoke API keys** with `uptimizr list-keys` and `uptimizr revoke-key <keyId>`, on every store.
  Neither ever prints a key. A revoked key stops working within 5 seconds; on DuckDB, stop the collector to
  run the command. Live access that the key already opened can last longer, and
  [the docs](/docs/deploy/collector/#api-keys-and-capabilities) say how to close it.
- **Busy dashboards no longer slow down ingestion on DuckDB,** because queries and ingestion now run side by
  side.
- **Long sessions start replaying almost at once.** The collector reads them in pages on every store, so it needs
  far less memory and keeps answering other requests. See [session replay](/docs/guides/replay/).
- **DuckDB files that were opened in another tool after a crash** no longer break the collector. Before,
  cleaning up the audit log or deleting an annotation, a saved analysis, a panel or a subscription could make
  it refuse every API key and fail ingestion. The collector now repairs such files.
- **Creation dates on DuckDB** are right when the host isn't in UTC. Dates stored before the upgrade stay off by the
  host's offset, because the file doesn't say which time zone they were written in.
- **Passwords stay out of error messages** after common mistakes in a Postgres, SQL Server or ClickHouse address,
  such as an unescaped `/`. This can't catch every mistake, so still treat those logs as sensitive.

### Agents and the assistant

- **Paths through one part of a scene.** `GET /api/v1/paths` and the `aggregate_paths` tool accept `region`, as a
  box or as the id of a region you registered. See [query endpoints](/docs/api/query/).
  (`@uptimizr/collector-server` 2.6.0, `@uptimizr/mcp` 1.3.0)
- **Answers say when they are cut short.** If a metric's own default row limit cut the result, `truncated` now says
  so. Before, an agent could be told that the busiest 25 meshes were all of them.
  (`@uptimizr/collector-server` 2.6.0, `@uptimizr/mcp` 1.3.0)
- **Tools state the real row limit of each endpoint,** so agents no longer have a request refused for asking for too
  much. See the [MCP server](/docs/guides/mcp/). (`@uptimizr/mcp` 1.3.0, `@uptimizr/agent-core` 1.4.0)
- **The dashboard assistant checks what your project contains before every answer,** so it knows scenes, meshes and
  events recorded while you chat. In the [live demo](https://demo.uptimizr.com), it now starts out knowing what you
  touched. See [the assistant](/docs/guides/assistant/). (`@uptimizr/dashboard` 1.5.0, `@uptimizr/react` 1.7.0)

If a restart of your collector ever cost you data, or the new delivery behaves oddly behind your proxy, tell us in
[GitHub Discussions](https://github.com/RaananW/Uptimizr/discussions). New posts are in the
[RSS feed](/blog/rss.xml).
