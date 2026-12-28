---
title: Ingestion
description: The collector's batched event ingestion endpoint.
lastUpdated: 2026-12-28
---

The SDK delivers events to a single ingestion endpoint. You normally never call this directly — a
connector's `trackScene` (via `@uptimizr/sdk-core`) batches events and sends them for you — but the
contract is documented here for custom transports and self-hosting. To send events from a native game or
another engine, start with [Write your own client](/docs/connectors/write-your-own-client/).

## `POST /api/v1/collect`

Batched events. The SDK uses `fetch` while the page is open and `navigator.sendBeacon` (credentialed)
when it closes. Ingestion is keyless: a browser beacon cannot carry a secret header, so the public
`projectId` in each event's envelope is the credential.

| Property     | Value                                                                  |
| ------------ | ---------------------------------------------------------------------- |
| Method       | `POST`                                                                 |
| Path         | `/api/v1/collect`                                                      |
| Auth         | None. The envelope's public `projectId` must name an existing project. |
| Content-Type | `application/json`                                                     |
| Body         | `{ schemaVersion?, events, meta? }`, with 1–1000 events                |
| Response     | `200 { accepted, rejected }`                                           |

`meta` is optional and is not stored. The SDK sends a batch ID in it, `meta.batchId`, which is the same
each time it sends the same batch. The collector doesn't use it yet, so a batch that is sent twice is
stored twice.

Events are validated against the Zod schemas in `@uptimizr/schema` at the edge; invalid batches are
rejected. Every event carries the shared envelope (ordered, timestamped, keyed by `sessionId`).

| Status | When                                                                     |
| ------ | ------------------------------------------------------------------------ |
| `400`  | The batch failed validation, or its events do not share one `projectId`. |
| `401`  | `unknown project`: the `projectId` does not exist.                       |
| `413`  | The body is over `COLLECTOR_BODY_LIMIT` (default `1048576` bytes).       |
| `429`  | The client is over the ingest budget.                                    |

The ingest budget is per client, separate from the read budget:
`COLLECTOR_INGEST_RATE_LIMIT_MAX` requests (default `300`) per
`COLLECTOR_INGEST_RATE_LIMIT_WINDOW_MS` (default `60000`).

## Behind a proxy

While the page is open, the SDK waits for the answer to each batch, so whatever stands in front of the
collector has to answer the browser properly:

- **Every answer to the `POST` needs the CORS headers, errors included**, not only the answer to the
  `OPTIONS` preflight. The collector sends them itself. A proxy that strips them, or answers with an error page
  of its own, must add `Access-Control-Allow-Origin`. The browser hides an answer without it from the page, so it
  looks like a network error: the SDK sends the same batch again and again, it can be stored each time,
  and later events wait behind it.
- **Don't ask for a cookie.** A cross-origin `fetch` sends none, unlike `sendBeacon`, so a proxy that checks one
  refuses every batch sent while the page is open.

With `debug: true`, the SDK logs a hint after three attempts in a row without a readable answer.

## Delivery behavior

- **Batching.** `@uptimizr/sdk-core` flushes when the batch reaches `batchSize` (default `20`) or
  after `flushIntervalMs` (default `5000`). The batch-size trigger starts at most one flush a
  second, so a busy scene sends about one request per 60 KB of data and stays under the ingest
  budget.
- **Settled by the answer.** While the page is open, a batch goes out with `fetch`. A network error, a
  `5xx`, `408` or `429`, or no answer within 45 seconds means it is sent again, so a short outage loses
  nothing that fits in the queue while the page stays open.
- **Beacon on page exit.** When the page is hidden or closed, what is queued goes out with
  `navigator.sendBeacon`, once. The browser finishes a `fetch` that is in flight, because it is sent
  with `keepalive`.
- **Bounded batches.** A flush is split into batches of at most 1,000 events and about 60 KB of
  JSON, sent one at a time and in order, so each one fits under the browser's quota for beacons and
  `keepalive` requests (64 KiB in Chromium) and the collector's batch limit. With
  `offload: "worker"` the worker sends up to about 900 KB per request, under the
  collector's default 1 MiB body limit. If you lower `COLLECTOR_BODY_LIMIT` below that, a large
  worker batch is answered `413` and dropped.
- **Retries back off.** A failed batch stays queued in order and is retried after 1 s, doubling up
  to 60 s, not on every new event. Each wait is shortened by a random part of up to half, so that
  browsers that failed together don't all come back together. The page-exit flush ignores the backoff.
- **Repeats are possible.** If a batch was stored but its answer was lost or came too late, the SDK
  sends it again with the same `meta.batchId`.
- **Samples are dropped first.** If the queue passes `maxQueueSize` (default `1000`) during an
  outage, the oldest samples (`camera_sample`, `pointer_move`, `frame_perf`, `node_transform`,
  `resource_sample`) are dropped first, and other events only once no sample is left.
- **Privacy.** No cookies and no persistent client id; the `sessionId` is in-memory only.

## Scene registry (write)

A scene can register a **proxy** of its geometry (per-mesh bounding boxes) so the dashboard's 3D
heatmaps draw against a recognizable backdrop. Unlike ingestion, uploading one needs a project API
key holding `annotate`, so run it from a trusted context rather than a public bundle. Reading a
proxy back needs `query`.

| Method | Path                                     | Purpose                                                              | Body                |
| ------ | ---------------------------------------- | -------------------------------------------------------------------- | ------------------- |
| `PUT`  | `/api/v1/scenes/:sceneId/representation` | Register/replace a scene proxy. `proxy.sceneId` must match the path. | `{ proxy, label? }` |
| `GET`  | `/api/v1/scenes/:sceneId/representation` | Fetch a scene's stored representation. `404` if never registered.    | —                   |
| `GET`  | `/api/v1/scene-representations`          | List registered scenes, without the proxy.                           | —                   |

Each list row is `{ sceneId, label, kind, bounds, contentHash, capturedAt, updatedAt }`.

```bash
curl -X PUT -H "x-api-key: $KEY" -H "content-type: application/json" \
  -d '{"proxy": <SceneProxy>, "label": "Main Lobby"}' \
  "https://collect.example.com/api/v1/scenes/lobby/representation"
```

The proxy is produced client-side by `scanSceneProxy(scene, { sceneId })` in `@uptimizr/babylon`,
`@uptimizr/three` and `@uptimizr/babylon-lite` (`scanSceneProxy(app, { sceneId })` in
`@uptimizr/playcanvas`). On a web export, the engine pushes it over the
[bridge](/docs/connectors/web-export/#options).
