# Architecture Decision Records (ADRs)

Short, immutable records of significant decisions. Each ADR captures the context, the decision,
and its consequences. When a decision changes, add a new ADR that supersedes the old one rather
than editing history.

| #                                                                  | Title                                                                             | Status     |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------- |
| [0001](./0001-stack.md)                                            | Tech stack & monorepo tooling                                                     | Accepted   |
| [0002](./0002-database.md)                                         | Database: ClickHouse + Postgres                                                   | Accepted   |
| [0003](./0003-privacy-model.md)                                    | Cookieless, GDPR-first privacy model                                              | Accepted   |
| [0004](./0004-monorepo-separation.md)                              | Self-contained OSS monorepo                                                       | Accepted   |
| [0005](./0005-backend-framework.md)                                | Backend framework: Fastify (Hono for edge later)                                  | Accepted   |
| [0006](./0006-session-replay.md)                                   | Session replay on the user's own infrastructure                                   | Accepted   |
| [0007](./0007-migrations.md)                                       | Hand-written SQL migrations (no ORM/framework)                                    | Accepted   |
| [0010](./0010-spatial-3d-heatmaps.md)                              | Spatial (3D) heatmaps: scene dimension + camera pose                              | Proposed   |
| [0011](./0011-input-source-agnostic-events.md)                     | Input-source-agnostic interaction events (XR-ready)                               | Proposed   |
| [0012](./0012-sampling-and-fidelity.md)                            | Sampling, fidelity, and cost controls                                             | Proposed   |
| [0013](./0013-error-capture-privacy.md)                            | Opt-in runtime error capture and its privacy stance                               | Proposed   |
| [0014](./0014-scene-registry.md)                                   | Scene registry and the scene-proxy wire format                                    | Accepted   |
| [0015](./0015-replay-ndjson-streaming.md)                          | NDJSON streaming for the session-replay event stream                              | Accepted   |
| [0016](./0016-work-tracking.md)                                    | Work tracking — GitHub Issues vs. Markdown docs                                   | Accepted   |
| [0017](./0017-consumer-facing-agents.md)                           | Consumer-facing agent strategy (packaged knowledge + MCP)                         | Accepted   |
| [0018](./0018-coordinate-frame-and-connector-provenance.md)        | Canonical world coordinate frame + connector provenance                           | Accepted   |
| [0019](./0019-simplified-single-store-backend.md)                  | Simplified single-store backend (DuckDB) for self-hosting                         | Superseded |
| [0020](./0020-open-core-storage-boundary.md)                       | Single-store OSS backend (DuckDB) + optional ClickHouse+PG scale tier             | Accepted   |
| [0021](./0021-graphics-backend-and-engine-diagnostics.md)          | Graphics backend metadata + opt-in engine diagnostics                             | Accepted   |
| [0023](./0023-input-action-and-keyboard-gamepad.md)                | Input-action events and the keyboard/gamepad input layer                          | Accepted   |
| [0024](./0024-babylon-lite-connector.md)                           | Babylon Lite (WebGPU) connector + replay/heatmap drivers                          | Accepted   |
| [0025](./0025-camera-gesture-navigation-intent.md)                 | Typed camera-gesture events (navigation vs. selection intent)                     | Accepted   |
| [0026](./0026-camera-mode-aware-analytics.md)                      | Camera-mode-aware analytics (viewer vs. first-person scenes)                      | Accepted   |
| [0027](./0027-scene-actor-transform-capture.md)                    | Scene-actor transform capture for replay (moving objects)                         | Accepted   |
| [0028](./0028-performance-analytics-and-percentile-aggregation.md) | Performance analytics — per-session percentiles + device-aware FPS                | Accepted   |
| [0029](./0029-distribution-and-self-host-dx.md)                    | Dashboard distribution + self-host developer experience (CLI)                     | Accepted   |
| [0030](./0030-world-space-gaze-heatmap.md)                         | World-space gaze heatmap (camera-pose surface hits)                               | Accepted   |
| [0031](./0031-optional-worker-offload.md)                          | Optional Web Worker offload of client-side processing                             | Accepted   |
| [0032](./0032-live-sessions-and-realtime-presence.md)              | Live sessions and real-time presence (active-now + live follow)                   | Accepted   |
| [0033](./0033-actor-subtree-and-proxy-reconstruction.md)           | Actor subtree capture + proxy-driven replay reconstruction                        | Accepted   |
| [0034](./0034-pointer-lock-aware-capture.md)                       | Pointer-lock-aware pointer capture (crosshair = viewport centre)                  | Accepted   |
| [0035](./0035-unified-live-follow-replay-window.md)                | Unified live-follow replay window (single birdview, internal playhead)            | Accepted   |
| [0036](./0036-extensible-dashboard-panels.md)                      | Extensible dashboard panel contract (build-time registry)                         | Accepted   |
| [0037](./0037-aggregate-desire-line-paths.md)                      | Aggregate desire-line paths (binned per-session crowd routes)                     | Accepted   |
| [0038](./0038-funnel-step-configuration.md)                        | Configured/authored analytics are hosted-only; OSS computes funnels from steps    | Accepted   |
| [0039](./0039-viewer-configurable-panels.md)                       | Viewer-configurable panels — visibility + per-panel settings (extends 0036)       | Accepted   |
| [0040](./0040-large-scene-spatial-resolution.md)                   | Large-scene spatial resolution (bounds-driven binning + region drill-down)        | Proposed   |
| [0041](./0041-runtime-remote-dashboard-panels.md)                  | Runtime / remote dashboard panel loading (manifest, extends 0036)                 | Accepted   |
| [0042](./0042-browser-os-performance-segment.md)                   | Browser/OS performance segment derived from the User-Agent at ingestion           | Accepted   |
| [0043](./0043-near-plane-origin-for-flat-pointer-click-rays.md)    | Near-plane origin reconstruction for flat-pointer click rays                      | Accepted   |
| [0044](./0044-connector-aggregation-offload.md)                    | Connector-side aggregation offload via one engine-agnostic Aggregator             | Accepted   |
| [0045](./0045-web-export-engine-connectors.md)                     | Web-export engine connectors (Unity, Godot, Unreal)                               | Proposed   |
| [0046](./0046-rendering-technology-breakdown.md)                   | Rendering-technology breakdown from session_start.graphics                        | Accepted   |
| [0047](./0047-react-owns-oss-panel-catalog.md)                     | `@uptimizr/react` owns the portable OSS panel catalog                             | Accepted   |
| [0048](./0048-ar-vr-spatial-analytics.md)                          | AR/VR spatial analytics — placement, boundary proximity, tracking quality         | Accepted   |
| [0049](./0049-session-replay-live-presence-portable-panels.md)     | Session Replay and Live Presence are portable catalog panels                      | Accepted   |
| [0050](./0050-in-browser-analytics-assistant.md)                   | In-browser, user-controlled analytics assistant (client-side agent); extends 0017 | Proposed   |
| [0051](./0051-ai-first-analytics-layer.md)                         | AI-first analytics layer (semantic registry, insight primitives, agent autonomy)  | Accepted   |
| [0052](./0052-bounded-event-retention.md)                          | Bounded event retention; partly supersedes 0003 and 0013                          | Accepted   |
| [0053](./0053-assistant-api-key-providers-only.md)                 | The assistant connects a provider by API key only; partly supersedes 0050         | Accepted   |
| [0054](./0054-sdk-delivery-under-load.md)                          | SDK delivery under load: paced flushes, samples dropped first                     | Accepted   |
| [0055](./0055-marketing-site-links-cloud-waitlist.md)              | The marketing site links to the Uptimizr Cloud waitlist                           | Accepted   |
| [0056](./0056-babylon-lite-panel-renderer.md)                      | Babylon Lite renders the 3D panels, with a lazy Babylon core fallback             | Accepted   |
| [0057](./0057-shared-lite-engine-and-windows-webgpu-e2e.md)        | One shared Babylon Lite engine per page, and WebGPU E2E on Windows                | Accepted   |
| [0058](./0058-in-scene-live-replay.md)                             | In-scene live replay: one player, live source, tokens; partly supersedes 0035     | Accepted   |
| [0059](./0059-blog-and-blog-notes.md)                              | A blog on the marketing site, fed by a note in each pull request                  | Accepted   |
| [0060](./0060-wheel-camera-gesture-bracket.md)                     | Mouse-wheel bursts as camera-gesture brackets                                     | Accepted   |
| [0061](./0061-duckdb-index-rebuild-at-boot.md)                     | DuckDB metadata indexes are rebuilt at every boot                                 | Accepted   |
| [0062](./0062-duckdb-read-connection.md)                           | DuckDB queries run on their own connection; key lookups are cached                | Accepted   |
| [0063](./0063-paged-session-reads.md)                              | A session is read for replay in pages, on every store                             | Accepted   |
| [0064](./0064-fetch-while-the-page-is-open.md)                     | Batches are sent with `fetch` while the page is open; amends 0031, 0032 and 0054  | Accepted   |
| [0065](./0065-event-order-within-a-millisecond.md)                 | Events of the same millisecond keep the order they were sent in; amends 0063      | Accepted   |

## Template

Use [`template.md`](./template.md) for new records.
