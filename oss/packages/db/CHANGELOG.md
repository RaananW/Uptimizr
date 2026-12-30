# @uptimizr/db

## 2.6.0

### Minor Changes

- d50b71a: Return the events of a session in the order the client sent them, also within a millisecond, on every store.

  On Postgres, SQL Server and ClickHouse, events with the same `ts` came back in any order. A replay could show a custom event before the click that triggered it, or start with something other than `session_start`. DuckDB already kept the order. The session trajectory and the aggregate paths now order such samples the same way.

  **Upgrading:** the first start adds the column `event_order` to `events` and `node_samples` on these three stores. It rewrites no rows, so it takes a moment on a table of any size. On Postgres and SQL Server it needs each table to itself for that moment: while a long query reads the table, or a `pg_dump` on Postgres, the collector says that it is waiting, tries again every few seconds, and stops with an error after two minutes. Collectors that are already running can store events in the meantime. The previous version keeps working on the upgraded database.

  **Starting a collector on Postgres** no longer stops the others. Every start used to lock `events` against writes for a moment, and during a `pg_dump` until the dump was done. Now a start skips the indexes, columns and views that exist, so an up-to-date collector starts at once, also while a dump or a long query is running. If an upgrade has to change a table that is in use, running collectors wait for a few seconds at most. If the table stays in use for two minutes, the start stops with an error. Before, it waited without a limit.

  **On SQL Server, replays are read more slowly:** about 6 ms more for each 1,000 events, because the store now sorts them.

  Events stored before the upgrade have a stable order now, with `session_start` first and `session_end` last in their millisecond and batches in order of arrival. The original order inside a batch was never recorded, so it can't be restored.

  New in `@uptimizr/db`: `reserveEventOrder` numbers the events of a batch, and `diffSessionOrder` checks the order on a store. `Dialect` has the new optional member `storedOrder`, and `sentOrder` makes the `ORDER BY` terms from it. A dialect without it orders by `ts` alone, as before. If you run the built-in Postgres, SQL Server or ClickHouse dialect on tables of your own, add the columns `inserted_at` and `event_order` to `events`, or leave `storedOrder` out of the dialect. `migratePostgres` takes `lockTimeoutMs`.

## 2.5.0

### Minor Changes

- 567cfde: Give every row of a summary a name of its own.

  With `format=summary`, 14 metrics called different rows the same, because the `label` had only one of the columns that tell them apart. `mesh_sources` listed `door` once for each input source, and every row of `insight_anomalies` was called after the metric. The names now have all of it, such as `door · mouse`, `lobby · arena` or `list_sessions · 2026-01-10T00:00:00.000Z · spike`.

  - Changed: `mesh_sources`, `mesh_interaction_kinds`, `mesh_reachability`, `rage_clicks`, `interaction_sources`, `top_input_actions`, `graphics_diagnostics`, `capability_changes`, `scene_retention` and `insight_anomalies`.
  - Changed only if rows would share a name: `perf_by_device`, `rendering_technology`, `aggregate_paths` and `session_trajectory`. Their names have only the parts that are needed, such as `Apple GPU · macOS`.

  If you read a mesh or source out of `label`, use `format=table` or `format=full`, which have each value in a column of its own. On a metric's own endpoint, `drill` has only what that endpoint can filter by: the source for `mesh_sources`, `interaction_sources` and `top_input_actions`, the session for `rage_clicks`, and nothing for the other ten. From the query endpoint, the `drillQuery` of those first three and of `mesh_interaction_kinds` holds the whole row.

  Values, shares and order haven't changed, apart from the order of rows that are tied and had the same name. Neither have `full`, `table` and the summaries of all other metrics.

  The `reading` of a comparison with `dimensions` now says what its rows are, as in "(grouped by device.os) … Biggest mover: group `macOS`" instead of "mesh `macOS`".

  New in `@uptimizr/metrics`: a `MetricDefinition` can declare `rowKey`, the columns a summary names its rows by. `@uptimizr/metrics/summary` exports `regroupedBy` and `titleOf`, which say what a query grouped by. The `label` of a ranked row has a description in the result schemas, so MCP clients see why it can be longer in one answer than in another.

  New in `@uptimizr/db`: `summarizeComparison` takes the `dimensions` of the query.

### Patch Changes

- a8880b3: A query for `custom_event_vocabulary` now returns the same rows as `GET /api/v1/vocabulary/custom-events`: one per event name, with `props`.

  This applies to `POST /api/v1/query`, `GET /api/v1/query?q=` and the MCP `query` tool, on every store. Before, a name could come back several times and without `props`, so the totals of a summary or a comparison were too high.

  In `@uptimizr/db`, `foldMetricRows` now also finishes the rows of this metric.

- Updated dependencies [567cfde]
  - @uptimizr/metrics@0.5.0

## 2.4.0

### Minor Changes

- 4ff24de: Summarise a metric's rows without `@uptimizr/db`.

  `@uptimizr/metrics/summary` is a new subpath with `summarizeRows`, `tableResult` and the other functions behind `format=table` and `format=summary`. They need no database driver and run in a browser. The code moved there from `@uptimizr/db` unchanged, so results are the same.

  **Deprecated:** the subpath `@uptimizr/db/summary`, which will go in the next major version. It keeps exporting the same functions until then. Import them from `@uptimizr/metrics/summary`.

  For the schemas, the simplest replacement is the root of `@uptimizr/db`, which keeps all of them. `@uptimizr/metrics` has all but `queryEnvelopeSchema`, with some differences: `tableResultSchema` is `tableEnvelopeSchema` there, `resultSummarySchema` is `summaryEnvelopeSchema`, and **`resultEnvelopeSchema` takes `(row, full)` instead of `(full, row)`**. If you change only the import path of that one, it still compiles and then rejects valid rows.

- cd7d961: `GET /api/v1/variant-leaderboard` (`variant_leaderboard`) can now tell whether starting on a variant makes a difference to conversion. Name the variants to compare in the new `testVariants` parameter, together with a `conversion`: a JSON array on the endpoint and the agent tool, `filters.testVariants` on the `query` endpoint. The rows of those variants then carry `p` and `ci95`, which test the sessions that start with the variant against the sessions that start with another named one, and the counts behind them: `started_sessions`, `started_conversions`, `rest_sessions` and `rest_conversions`. Without `testVariants` all six are `null`. `p` and `ci95` are also `null` when nothing can be told, for example when every session starts with the same variant.

  Name only events that are sent when a variant is shown. If one is sent only with a purchase, the test finds a winner that isn't there. `format=summary` and `compare` leave the test out, so a request that combines them with `testVariants` is refused. The result is about the start and is not a verdict on the variant itself: that needs sessions that stay on one variant.

  An older collector ignores `testVariants`. The agent tool then fails with a message that says so, instead of returning rows without a result. In `@uptimizr/db`, `buildVariantLeaderboard` returns the counts and the new `foldVariantLeaderboard` adds the two statistics. `@uptimizr/schema` exports `testVariantsSchema`, `@uptimizr/metrics` exports `testVariantsIssue`, and a `ReadTool` from `@uptimizr/agent-core` can carry a `checkAnswer` to call on the collector's response.

### Patch Changes

- ff6ee4e: Read answers whose numbers are strings.

  When a collector sent a number as a string, as a store without the collector's own conversion can, the MCP server's metric tools failed with `-32602 Output validation error`, and its `query` tool and the agent loop passed the string on to the model. All of them now parse it first: in `full`, `table` and `summary`, and for `query` in comparisons too. Only what the metric registry declares a number is parsed, so a mesh called `"42"` keeps its name. A value that is no number is treated as before.

  - `@uptimizr/db`: `coerceRows` also parses numbers inside an array or object column, and no longer takes `"0x10"`, `"0b11"` or `"0o7"` for a number.
  - `@uptimizr/metrics` exports `coerceRows` and `coerceAnswer` for this, and `comparisonResultSchema`, `moversSummarySchema` and `queryPlanSchema`, which moved there from `@uptimizr/db`. `@uptimizr/db` still exports all it did.
  - `@uptimizr/agent-core`: a `ReadTool` has `repairAnswer`. Call it before `checkAnswer` if you run the tools yourself.

- 052339e: Fixes for aggregations whose result depended on the store.

  - **ClickHouse users:** a `POST /api/v1/query` that groups by `cameraMode` or a `device.*` value now returns `null` for sessions that don't report it, as the other stores do. It was an empty string, so check code that compares with `""`.
  - On ClickHouse, an `ar_placement` that reports no `surface` was listed under an empty name instead of `unknown` (`/api/v1/ar/placement/surfaces`).
  - A `loadMs` or `timeToPlaceMs` with a fraction, as a client of your own may send, was dropped from `/api/v1/load-bounce` on Postgres and SQL Server, and counted as 0 ms in `/api/v1/ar/placement/time-to-place`. DuckDB rounded it, which could move it to the next band. All stores now use the value as sent. The connectors in this repository send whole milliseconds.
  - On Postgres, a single `loadMs` or `timeToPlaceMs` of 2^63 or more made these two endpoints fail for the whole project. It is now counted like any other long time.
  - On ClickHouse, an `ar_placement` whose payload the store can't parse, because it has an integer of 2^64 or more in it, no longer makes `/api/v1/ar/placement/surfaces` fail.

- 8f00082: Name the groups in the summary of a regrouped query.

  With `format=summary` and `dimensions` other than the metric's own, the `query` endpoint and agent tool returned rows with an empty `label`, and a `reading` that called every group "(unattributed)". If the metric's own dimension was one of two, the other one was left out, so that several rows had the same name.

  Each row is now named after the `dimensions` in the query, such as `macOS` or `door · macOS`. The `reading` says what the rows are grouped by, and calls them groups instead of, for example, meshes. The counts and shares were right before and haven't changed. Neither have `full`, `table`, comparisons, and summaries without `dimensions`.

- Updated dependencies [ff6ee4e]
- Updated dependencies [8f00082]
- Updated dependencies [4ff24de]
- Updated dependencies [cd7d961]
  - @uptimizr/metrics@0.4.0
  - @uptimizr/schema@1.4.0

## 2.3.0

### Minor Changes

- 3a608fc: Add `uptimizr list-keys [projectId]` and `uptimizr revoke-key <keyId>` on all four stores. `list-keys` prints each key's id, prefix, label, capabilities, rate limit and dates, never the key or its hash. `revoke-key` revokes a key by its id. The store packages export `listApiKeys` and `revokeApiKey` (`duckdbListApiKeys` and `duckdbRevokeApiKey` in `@uptimizr/db`). On DuckDB, a new key's creation time is now stored in UTC instead of the host's time zone.
- 8385e02: Ingest no longer waits behind dashboard queries on the DuckDB store. Analytics queries and session reads now run on a second connection to the same file, exposed as `DuckdbClient.read`. On every store, the collector also remembers a valid API key and project for 5 seconds instead of looking them up on every request, so a revoked key can keep working for up to 5 seconds. Unknown keys and projects are never remembered, and minting a live token always checks the key again.
- f2ac80d: Read a session for replay in pages instead of all at once, on every store. The first events of a long session arrive right away, the collector no longer holds the whole session in memory, and it keeps answering other requests while it reads. No query stays open while a slow client consumes the stream. `@uptimizr/db` exports the shared pager (`readSessionPages`) for store implementations.

  **Plan a pause on Postgres and SQL Server if you track nodes.** The first start after the upgrade builds a new index on `node_samples`, and the collector accepts no requests until that is done: about 8 seconds for 4.6 million samples on Postgres in our test, where the index took 159 MB of disk. Other running collectors can't store node samples in the meantime, and on SQL Server an event batch with node samples that waits longer than 15 seconds is lost, so upgrade in a quiet period. Raise your supervisor's startup limit, because an interrupted build starts again from the beginning. The collector prints a line before and after the build. See "Upgrades that build an index" in the collector docs.

  `migratePostgres` and `migrateMssql` take an `onProgress` callback for those lines, and say when they wait for another instance. SQL Server migrations no longer stop at the driver's 15-second limit; they fail if they wait more than two minutes for a table in use (`lockTimeoutMs`).

- 436e285: `GET /api/v1/paths` (`aggregate_paths`) accepts `region`, as a box or the id of a registered scene region, like the other spatial endpoints. It clips each path to the camera samples inside the box; a visitor who leaves and comes back keeps both visits, with a jump in `ts` between them. `buildAggregateTrajectories` and the store contract take `RegionOptions`, and the agent tool gains the same argument. The `region` text of every spatial tool now also says that it takes a region id, together with `scene`.
- 9ec075e: `truncated` is now `true` whenever a metric's own default `limit` cut the result. Most metrics return far fewer rows than `limits.maxRows` when a request names no `limit`, but the `table` and `summary` formats and the `query` endpoint compared with `maxRows`. `aggregate_paths` could return 20,000 of 60,000 points and say `truncated: false`. `compare` and the `order` caveat had the same mistake. The reverse is fixed too: a metric that always returns all its rows, such as `pointer_heatmap`, no longer says `truncated: true` when a small `limit` is sent, nor does one whose answer is a single row, such as `perf_summary`. And `insight_movers`, `insight_scene_health` and `session_narrative` say exactly whether they left something out. When rows may be missing, the `reading` sentence now says that its shares and totals are of the returned rows. No endpoint returns more or fewer rows than before.

  The registry now declares each default as `limits.defaultLimit`, and the aggregation builders read it from there. `@uptimizr/metrics` exports `defaultLimit(id)`, `rowCap(metric, { limit, tier })` and `GENERIC_DEFAULT_LIMIT`. The new field also appears in the `uptimizr://capabilities` resource and in `x-uptimizr-limits` in the OpenAPI document. Each generated agent tool states its default on `limit`, or that `limit` has no effect; `insight_movers` says that its `limit` counts per group.

### Patch Changes

- 2ff6f8b: Fix the DuckDB audit-log cleanup (`AUDIT_RETENTION_DAYS`), which could leave a collector refusing every API key and failing ingest after every restart, while `/health` still answered `ok`. After an unclean exit, opening the database file in another tool, such as the DuckDB CLI, could leave rows out of an index, and the cleanup's next delete then invalidated the whole database. The cleanup now drops and rebuilds the index around the delete, as the event cleanup already does, which also repairs an affected file.
- 5439322: Fix DuckDB deletes that could leave a collector refusing every API key and failing ingest. A restart helped only until the next such delete. After an unclean exit, opening the database file in another tool, such as the DuckDB CLI, could leave rows out of an index. Deleting an annotation, a saved analysis, a saved panel or a subscription, or recording a subscription firing, then invalidated the whole database. The collector now rebuilds those tables' indexes at every start, which also repairs an affected file.
- ed63468: Store creation and update dates in UTC on the DuckDB store. On a host in another time zone, the dates of projects, API keys, annotations, saved analyses, glossary terms, panels, scenes and subscriptions were off by the host's UTC offset, so a new annotation could be dated an hour in the future. Event times, retention, key revocation, the audit log and subscription firings were not affected. Dates that are already stored stay as they are, because the zone they were written in isn't recorded. On a host ahead of UTC, this shows for as long as the offset after the upgrade: items created shortly before it can sort as newer than new ones, a new item can be missing from a limited "newest first" list, and a panel's updated date can be earlier than its created date.
- 317a0b5: Keep passwords out of error messages after common mistakes in a store's address: an unescaped `/`, `?` or `#` in a ClickHouse password, a `,` or a space instead of `;` before `Password=` in a SQL Server connection string, or a Postgres address without `postgres://`. The collector and the `uptimizr` CLI now refuse such a setting with a message that doesn't repeat it. This can't cover every mistake, so still treat logs as sensitive if a store address was wrong.

  `list-keys` and `revoke-key` show the store's host, database and schema only when all of them are plain names. The CLI refuses an argument that contains an API key (`utk_…`), without repeating it. `list-keys` and `revoke-key` also run on Node 22.0 now.

  `createDuckdbClient` releases the database file when opening it fails halfway, so the same process can try again.

- Updated dependencies [178803c]
- Updated dependencies [436e285]
- Updated dependencies [9ec075e]
  - @uptimizr/metrics@0.3.0

## 2.2.4

### Patch Changes

- 0158e9a: README: add a short header with links to the live demo, the docs and the GitHub repository. No code changes.
- Updated dependencies [0158e9a]
  - @uptimizr/metrics@0.2.5
  - @uptimizr/schema@1.3.2

## 2.2.3

### Patch Changes

- Updated dependencies [a00f8ce]
  - @uptimizr/schema@1.3.1
  - @uptimizr/metrics@0.2.4

## 2.2.2

### Patch Changes

- Updated dependencies [1a3976f]
  - @uptimizr/schema@1.3.0
  - @uptimizr/metrics@0.2.3

## 2.2.1

### Patch Changes

- c51ab93: Session IDs on pages served over plain http now come from `crypto.getRandomValues` instead of `Math.random`, because `crypto.randomUUID` exists only in secure contexts. The audit log records a `__proto__` request parameter as an ordinary field, and health-score weight overrides and query segments no longer use request-supplied names as property keys.

## 2.2.0

### Minor Changes

- eb54cd6: Add `EVENT_RETENTION_DAYS`, an optional window after which the collector deletes stored events, including `node_transform` samples. It defaults to `0` (keep forever), so upgrading deletes nothing. Aggregates are computed from those rows at query time, so a purge also removes those days from every aggregate, permanently, and a DuckDB file does not shrink until it is compacted. Store contracts gain `pruneEvents(cutoffMs)`. The assistant's project context now says raw session access is off rather than that raw retention is off, and the `@uptimizr/mcp` description no longer claims the server is read-only for every key. See ADR 0052.

### Patch Changes

- 007cc82: Refresh runtime dependencies: Fastify 5.12.8, `@fastify/cors` 11.4.1, `@fastify/rate-limit` 11.2.2 and `@fastify/static` 10.1.10 (collector-server), Next.js 16.4.5 and Babylon.js 9.34.0 (dashboard), `@duckdb/node-api` 1.5.6-r.2 (db), `@clickhouse/client` 1.25.0 (db-clickhouse) and `mssql` 12.7.14 (db-mssql).
- ebc3fd6: Correct the packaged documentation against the code, including that `ENABLE_RAW_SESSION_RETENTION` gates access to raw per-session streams, not their storage.
- 02354c1: Rank `format=summary` by what the measure means: `insight_movers` and `insight_anomalies` by magnitude, so the biggest drops no longer sort below flat metrics, and `insight_scene_health` worst-first. Below-sample movers rank after every real one, and the `reading` sentence follows the order.
- a537ec4: Break `top_meshes` ties on the mesh name, so the leader and the row cap are a function of the data rather than of the engine's scan order.
- 7224c83: Type `TrajectoryPointRow.ts` and `AggregateTrajectoryPointRow.ts` as `number`: the queries have always returned epoch milliseconds, on every engine.
- 0a45b4c: Point package homepages and packaged docs at the canonical `www.uptimizr.com` host, so links no longer pass through a redirect. `@uptimizr/mcp` also gains the `mcpName` the official MCP Registry needs to verify the package.
- Updated dependencies [ebc3fd6]
- Updated dependencies [02354c1]
- Updated dependencies [7224c83]
- Updated dependencies [0a45b4c]
  - @uptimizr/schema@1.2.2
  - @uptimizr/metrics@0.2.2

## 2.1.1

### Patch Changes

- 1c645d6: Refresh runtime dependencies across the workspace: Zod 4.6.7 (every package that validates at a boundary), Fastify 5.12.7 with `@fastify/cors` 11.3.1, `@fastify/helmet` 13.2.0, `@fastify/rate-limit` 11.2.1 and `@fastify/static` 10.1.6 (collector-server), `@modelcontextprotocol/sdk` 1.32.1 (collector-server, mcp), `@duckdb/node-api` 1.5.6-r.1 (db), `pg` 8.23.1 (db-postgres), `mssql` 12.7.6 (db-mssql), `@clickhouse/client` 1.24.1 (db-clickhouse), and Next.js 16.4.0, React 19.3.0, Babylon.js 9.30.0 and WebLLM 0.2.86 (dashboard). No API or behaviour changes.
- Updated dependencies [1c645d6]
  - @uptimizr/schema@1.2.1
  - @uptimizr/metrics@0.2.1

## 2.1.0

### Minor Changes

- 395aa36: Insight primitives: `baseline` and `movers` (ADR 0051 §4)

  Two new registry metrics under `/api/v1/insights/` answer the questions that were
  previously re-derived from raw rows on every turn:

  - **`insight_baseline`** (`GET /api/v1/insights/baseline`) — what is normal for one
    metric in one scene. Buckets a comparable metric's headline column by day or hour
    over a trailing window (default 28 days) and reduces the series to its centre
    (`mean`, `median`), its ordinary spread (`mad`, `p10`, `p90`) and its drift
    (`slope`).
  - **`insight_movers`** (`GET /api/v1/insights/movers`) — what changed. Compares the
    current range with a reference range (the previous equal window by default) for
    every comparable metric in scope and ranks the differences by a robust z-score —
    the change divided by the median absolute deviation of the reference series — so a
    metric that always swings has to move much further than a steady one before it is
    called a mover. A delta below the metric's `minSample` is reported with
    `aboveMinSample: false` and sorted below every gated mover rather than dropped.

  Both are ordinary registry entries, so they arrive as the `insight_baseline` /
  `insight_movers` agent and MCP tools, in the generated OpenAPI document and in the
  capabilities resource automatically, and they accept `format=table | summary`.

  Statistics run in **pure TypeScript** over one portable, dialect-authored per-bucket
  query (`buildMetricBuckets`, parity-tested on DuckDB, ClickHouse, Postgres and SQL
  Server), so an insight cannot change when a self-hoster switches storage engine.
  Only `comparable` metrics with a faithful per-bucket form participate; one without
  returns `400` naming every id that does. A `movers` request scans at most 24 metrics.

  Also in `@uptimizr/metrics`: a registry entry may now be **derived** — computed in
  TypeScript over other metrics rather than by a `build*` aggregation — alongside the
  existing aggregation and resource kinds. Use the new `isAggregateMetric()` predicate
  where the question is "is this served over a querystring?"; `isResourceMetric()` and
  the new `isDerivedMetric()` distinguish the two builder-less kinds.

  The `weekly_scene_health` MCP prompt now leads with `insight_movers` and
  `insight_baseline` instead of surveying each metric by hand.

- f5fc7b6: Declarative panel specs and "Pin as panel" (ADR 0051 §7)

  An agent's answer used to disappear when the chat closed. A **panel spec** keeps
  it: a title, the query that produced it, how to draw the result, and the one-line
  reading that made it worth keeping. The dashboard loads a project's specs on
  mount and renders them alongside its built-in panels.

  **A panel is data, never code.** ADR 0041 can load a remote panel _module_ at
  runtime, and is explicit about the cost: such a module runs with the dashboard's
  full privileges, which is why it is off by default and guarded by an origin
  allowlist. A panel written by a language model would be exactly that. So a spec
  is a closed document — a metric id, a chart name, some column names — and
  `specPanel()` draws it with the panel components `@uptimizr/react` already
  ships. There is nothing to import and nothing to evaluate; ADR 0041's trust
  decision is not widened.

  - **`@uptimizr/schema`** — `panelSpecV1Schema` and friends. The spec's `query`
    is a `queryV1` document whose `range` may additionally be the literal
    `"inherit"`, meaning "whatever the dashboard's filter bar currently says". It
    is built by overriding one key of `queryV1Schema` rather than restating the
    grammar, so a filter added to the DSL reaches panel specs in the same commit.
  - **`@uptimizr/metrics`** — `validatePanelSpec()` answers the question that
    decides whether a panel will draw anything: does this chart suit the metric's
    grain, and do these encoding columns exist in its result. A `line` over a
    ranking is not a crash — it renders _something_, which somebody reads as a
    trend a week later — so it is refused at pin time with the validator's issue
    codes, naming the charts that would have worked. The compatibility table is
    `PANEL_CHART_RULES`, published in the docs and pinned by a test. Plus a pure
    `suggestChart()`, which never proposes a spec the collector would refuse.
  - **`@uptimizr/db`** and the three optional engines — a `panel_specs` table on
    all four stores. Listed **oldest first**, because these are positions in a
    grid rather than a feed, and a spec can be updated in place, keeping its id
    and its original authorship. Bounded at 50 per project: every spec is a query
    the dashboard runs on every load.
  - **`@uptimizr/collector-server`** — `GET`/`POST /api/v1/panels` and
    `PUT`/`DELETE /api/v1/panels/:id`. Writes need `annotate`, reads need `query`,
    every write is audited, and a rejected spec answers `400 { error, issues }` —
    the same body a rejected query gets. OpenAPI under a new `panels` tag.
  - **`@uptimizr/react`** — `specPanel(spec)` returns an ordinary ADR 0036
    `PanelDefinition` (id `spec:<id>`, the note as its subtitle) whose `load`
    resolves `"inherit"` from the host's active window on every render.
    `loadSpecPanels(api)` mirrors ADR 0041's loader: a spec that cannot be drawn
    is reported and skipped, so one bad row never empties a dashboard. The
    `CollectorApi` gains `query()`, `panels()`, `pinPanel()`, `updatePanel()` and
    `unpinPanel()`.
  - **The dashboard** marks each spec panel "Pinned by agents" and offers an unpin
    control to a key that holds `annotate`. ADR 0039's per-panel hide and settings
    work on a spec panel by id, unchanged.
  - **The assistant and MCP** — a "Pin as panel" action on any answer that came
    from a `query` tool call, and the `pin_panel`, `list_panels` and `unpin_panel`
    tools, gated on `annotate` like the rest of the metadata catalog.

  Migrations are forward-only and idempotent: DuckDB `0048`–`0049`, Postgres
  `0020`, SQL Server `0022`–`0023`, ClickHouse `0017`.

- 395aa36: Insight primitive: `anomalies` (ADR 0051 §4)

  A third registry metric under `/api/v1/insights/` — **`insight_anomalies`**
  (`GET /api/v1/insights/anomalies`) — answers the question `baseline` and `movers`
  cannot: _when_ did one metric go wrong, and what inside it accounts for that.

  It walks a comparable metric's day- or hour-bucketed series and returns only the
  buckets that do not belong in it:

  - **`spike` / `drop`** — one bucket more than `sensitivity` (default 3, range 1–10)
    standard deviations from a rolling median and MAD over the trailing window (14
    buckets at `day` grain, 168 at `hour`), with the bucket itself excluded so a large
    enough departure cannot hide inside its own expectation.
  - **`shift`** — the bucket at which the level moved and _stayed_ moved, from a
    two-sided CUSUM over the same series. This is the shape a release regression
    actually has — never more than a MAD or two off on any single day — and no
    per-bucket threshold can see it.
  - **`contributor`** — where the metric declares one dimension it can be split by
    (a mesh, a source, an input action, an event type, a scene), the anomalous window
    is re-read grouped by that column and the row names the value holding the largest
    `share` of the excess.

  Rows are `{ metric, scene, bucketStart, value, expected, z, kind, contributor,
sampleSize }`, oldest first. Like the other two primitives it is an ordinary
  registry entry, so it arrives as the `insight_anomalies` agent and MCP tool, as an
  OpenAPI operation, in the capabilities resource and with `format=table | summary`
  support automatically.

  Cost is bounded by construction: one grouped scan builds the series and attribution
  costs **at most three** more per request, however many buckets are anomalous —
  adjacent findings share a window and only the three most extreme are re-read.

  `z` is reported in standard deviations (the MAD rescaled by 1.4826) so that
  `sensitivity` is a calibrated dial; `insight_movers` continues to report the same
  ratio unscaled because it ranks rather than thresholds, and the two columns are
  documented as differing by that constant.

  In `@uptimizr/db`: `buildMetricBuckets` gains an optional `groupBy` that adds one
  promoted column — taken from the measure catalog's new `splitBy`, a compile-time
  union, never request input — to the grouped scan. New `metricBuckets:split*` parity
  cases cover that shape on DuckDB, ClickHouse, Postgres and SQL Server. The detector
  itself is pure TypeScript in `src/insights/anomalies.ts` and `src/insights/changepoint.ts`.

  The `weekly_scene_health` MCP prompt now calls `insight_anomalies` after
  `insight_movers`, so a weekly report names the day something changed instead of
  saying "recently".

- 395aa36: Add the **metadata write path** — annotations, a project glossary and saved analyses — so people
  and agents can leave something behind instead of re-deriving it every session. Events stay
  read-only; these are the only rows a request can write besides ingestion, and every write needs a
  key holding the `annotate` capability and is recorded in the agent audit log (ADR 0051 §5/§9).

  - `@uptimizr/schema`: `annotationSchema` (`targetKind: project|scene|mesh|region|metric|window`,
    optional `targetId`, `since`/`until`, bounded `text`), `glossaryEntrySchema`,
    `savedAnalysisSchema` and `metadataAuthorKindSchema` — config/metadata shapes, deliberately
    outside the event union — plus the per-field and per-project bounds in `LIMITS`.
  - `@uptimizr/db` and the optional Postgres / SQL Server / ClickHouse stores: `annotations`,
    `glossary` and `saved_analyses` tables (forward-only, idempotent migrations) with
    `createAnnotation` / `listAnnotations` / `deleteAnnotation`, `putGlossaryEntry` / `listGlossary` /
    `deleteGlossaryEntry` and `createSavedAnalysis` / `listSavedAnalyses` / `deleteSavedAnalysis`.
    Each store enforces the per-project caps (500 annotations, 200 glossary terms, 200 analyses) at
    write time and throws `MetadataLimitError` when a project is full.
  - `@uptimizr/collector-server`: `GET`/`POST`/`DELETE /api/v1/annotations[/:id]`,
    `GET /api/v1/glossary` with `PUT`/`DELETE /api/v1/glossary/:term`, and
    `GET`/`POST`/`DELETE /api/v1/analyses[/:id]`. Writes require `annotate`, reads `query`; payloads
    are Zod-bounded at the edge and a full project answers `409`. Stored rows record whether a person
    or an agent wrote them, decided from the calling client rather than the payload. The served
    OpenAPI document describes the whole group.
  - `@uptimizr/agent-core` and `@uptimizr/mcp`: a new `writeTools` catalog (`annotate`, `define_term`,
    `save_analysis`, plus `list_annotations`, `list_glossary`, `list_analyses`), kept a **separate
    export** from the read-only `readTools` so an integration's read-only stance stays inspectable.
    The MCP server calls `GET /api/v1/whoami` at start-up and registers them only when the key holds
    `annotate`; the collector client gains `post`/`put`/`delete` used by these tools alone.
  - `@uptimizr/react`: `CollectorApi.whoami` / `.annotations` / `.createAnnotation` / `.glossary` /
    `.defineTerm` / `.analyses` / `.saveAnalysis`, the assistant actions "Annotate this" and "Save
    this analysis" (shown only for an `annotate` key), `annotationTargetFor(filters)`, and annotation
    markers on the event-volume time axis.
  - `@uptimizr/dashboard`: the assistant drawer passes the active filters through, so an
    "Annotate this" note is pinned to the scene or window the user is looking at.

- 395aa36: Insight primitives: `significance` and `scene_health` (ADR 0051 §4)

  Two more registry metrics under `/api/v1/insights/`, completing the Stage 2 set:

  - **`insight_significance`** (`GET /api/v1/insights/significance`) — is that
    difference real? Compares one comparable metric across two windows and reports
    `{ a, b, effect, ci95, p, test, effectUnit, significant, powerNote }`, with the
    test **chosen from what the measure is**: a two-proportion z with Wilson intervals
    and a Newcombe hybrid-score interval on the difference when the metric's headline
    column declares a `rateOf` denominator, an exact Poisson rate test (conditional
    binomial) for a bare count, and Welch's t over the per-bucket values for a level or
    a summed quantity. Welch counts **buckets**, not events, because samples inside one
    day are not independent. `powerNote` states the smallest difference these sample
    sizes could have detected at 80% power, so "no effect" stays distinguishable from
    "not enough data".
  - **`insight_scene_health`** (`GET /api/v1/insights/scene-health`) — which scene is in
    trouble, and why? One 0-100 score per scene over six weighted factors — perf
    stability (p05 FPS), jank rate, error rate, dead-click rate, exploration coverage
    and XR abandonment — each normalised against the **project's own baseline over the
    preceding equal window**, so 50 is the project norm rather than a pass mark. Every
    factor reports the metric id behind it, its raw value, the baseline it was compared
    with and the weight it carried, so the score can always be taken apart. Weights are
    declared in the registry entry (and so appear in `capabilities`) and are overridable
    per request with `weights`.

  Both are ordinary registry entries, so they arrive as agent and MCP tools, in the
  generated OpenAPI document and in the capabilities resource automatically, and they
  accept `format=table | summary`. Every statistic — p-values, confidence intervals and
  the health score alike — is computed in **pure TypeScript** over the same portable
  per-bucket query, so no two storage engines can disagree about one.

  `@uptimizr/db` additionally exports the statistics themselves (`twoProportionTest`,
  `welchTest`, `poissonRateTest`, `newcombeDifferenceInterval`, `wilsonBounds`,
  `studentTwoSidedP`, `binomialCdf`, `normalCdf`) so a caller that needs one of these
  tests outside the insight endpoints does not have to reimplement it.

  `@uptimizr/react` gains a **Scene health score** tile in the OSS panel catalog
  (`sceneHealthScorePanel` / `SceneHealthScoreView`) and `CollectorApi.sceneHealth()`.
  Each factor bar names the metric behind it, so the tile routes rather than dead-ends.
  The existing `scene-health` panel (raw event counts for the selected window) is
  unchanged.

  The `weekly_scene_health` MCP prompt now leads with `insight_scene_health`, then
  `insight_movers`, and tells the agent to confirm any single change with
  `insight_significance` before reporting it.

  `insight_significance` compares two **time windows** in v1. A segment-versus-segment
  contrast (variant A vs variant B) needs the bucket series split by a promoted
  dimension and returns `400` naming the window parameters rather than answering the
  wrong comparison.

- 395aa36: **Query DSL stage 2** (ADR 0051 §3, #304): `compare`, `explain`, runnable drill hints, `order`,
  `segment` and a **generic group-by tier** — the four fields the v1 grammar published and answered
  with `400 … not supported yet` now execute.

  **The grain is registry data.** `MetricDefinition` gains a required `grainDimensions` (what one row
  is keyed by, read through `nativeDimensions`) and an optional `genericGroupBy`. The grain used to be
  derived from `row.shape` at call time, which was correct but left the registry unable to distinguish
  "this metric cannot be grouped by that" from "it can, through another compiler". The old derivation
  survives as the gate on the declaration.

  **A second compiler, not a second SQL path.** Seven metrics whose measure is a portable count or sum
  over promoted columns — `event_counts`, `top_meshes`, `mesh_sources`, `mesh_interaction_kinds`,
  `interaction_sources`, `top_input_actions`, `camera_gestures` — declare `genericGroupBy` and can be
  recomputed at any grain they declare by one shared, dialect-authored builder. Everything variable in
  its SQL comes from registry data; every caller-supplied value is a bound parameter. Spatial and
  percentile metrics have no generic tier and keep refusing a non-grain `dimensions` by name. Six
  `dsl:generic*` parity cases execute the generic SQL on DuckDB, Postgres, SQL Server and ClickHouse
  against the same hand-verified goldens.

  **`compare`** runs the same validated spec twice — the comparison's `range`, or its `segment`,
  substituted — and joins the two results in TypeScript on the dimension key, so every row is
  `{ key, label, current, previous, delta, deltaPct }` and a key present on one side only is still a
  row. `significance` is attached only where the registry justifies it: a pooled two-proportion _z_
  with Wilson intervals when the measure is a count and both windows clear the metric's `minSample`,
  Welch's _t_ over a `bucket`-grain metric's per-bucket values, and **absent** for a mean-shaped
  measure, with a caveat saying why. `format=summary` digests it into ranked movers with a templated
  reading.

  **`explain: true`** answers with the plan instead of the rows: the tier, the store's dialect, the
  rendered SQL with its parameters left unbound, `params` by name and logical type (never value),
  `rowsScanned`, and `warnings` for a capture channel that produced nothing in the window, a sample
  below the metric's own minimum, a spatial result with no proxy or regions to name hotspots after,
  and truncation by `limit`. Stores gain one method, `describeMetric`, which compiles without running.

  **Drill hints are runnable.** Every ranked summary row now carries `drillQuery` — the whole query,
  narrowed to that row — using `filters` where the metric has one and `segment` where it has not, so
  following a drill-down is a copy-paste rather than a reconstruction.

  **`order`** is honoured in SQL on the generic tier and applied to a delegated ranked result
  afterwards, with a caveat when the builder's own row cap had already chosen which rows exist.
  `filters.event` (an ADR 0038 predicate, applied as a cohort of sessions) and `filters.device`
  (`os` / `browser` on `session_start`) are generic-tier only. `queryDimensionIdSchema` now admits
  `camelCase`, so `cameraMode` is nameable as a dimension.

  The `query` tool's description gains one line each for `compare`, `explain` and `drillQuery` — the
  three things a model otherwise does badly in prose.

- 395aa36: **Query DSL v1** (ADR 0051 §3): every metric the collector can compute now answers to **one**
  endpoint, `POST /api/v1/query` — and `GET /api/v1/query?q=<url-encoded JSON>` for GET-only clients.
  Name the `metric`, bound it with a required `range`, narrow it with the filters that metric declares,
  cap it with `limit`, and pick the envelope with `format` (which defaults to `table` here). Both forms
  are reads: the same `query` capability, the same audit trail, the same aggregations.

  The grammar is **closed** — `queryV1Schema` in `@uptimizr/schema` — with no SQL, no expression
  language, typed filters, bounded output and unknown keys rejected. The metric, dimension and filter
  vocabularies are exactly the registry's: `validateQuery()` in `@uptimizr/metrics` checks a query
  against it and returns every objection as data, each with a stable `code`, the offending path and —
  where it is a closed list — the values that _would_ have been accepted, so a wrong guess comes back
  as a correction rather than an empty result an agent would report as a finding.

  v1 is the **delegated** tier: `compileQuery` in `@uptimizr/db` maps a query onto the metric's
  existing aggregation builder through the registry's `FILTER_TARGETS`, and every store runs it with
  the one new `runMetric` method. So a DSL query compiles to the _identical_ `QuerySpec` the canned
  endpoint runs — asserted per metric on all four dialects, with `dsl:*` parity cases executing
  compiled specs against the same goldens — and it inherits parameter binding, numeric coercion at the
  store edge and cross-engine parity without a second SQL path. `dimensions` must therefore be the
  metric's own grain, and `compare`, `segment`, `order`, `explain`, `filters.event` and
  `filters.device` are part of the published grammar but answer `400 … not supported yet`.

  `@uptimizr/agent-core` gains one generated `query` tool whose input _is_ the DSL (appended to
  `readTools`, so every existing tool name and schema is unchanged), reaching the collector over the
  GET form so the read-only `CollectorClient` stays `GET`-only. `@uptimizr/mcp` registers it with an
  output schema and lists it in `uptimizr://capabilities` alongside the per-metric tools.

- 395aa36: Session narrative: `GET /api/v1/sessions/:id/narrative` compacts one session's raw stream into an ordered, bounded account of what it did — scene changes, per-mesh dwell, interactions, perf dips, errors, capability changes, XR and the end reason, with timestamps relative to the session start and a closing totals entry. It is gated exactly like the raw event stream (`ENABLE_RAW_SESSION_RETENTION` **and** a `query:raw` key), bounded by `maxEntries` (default 200, hard cap 1000), and adds a route-local `format=text` rendering for LLM contexts alongside `full` and `table`. The compaction is the pure `buildSessionNarrative` / `renderSessionNarrativeText` in `@uptimizr/db`; its shapes, defaults and caps live in `@uptimizr/metrics`, which also gains the `session_narrative` registry entry and an `endpoint.capability` field. `@uptimizr/agent-core` splits the generated catalog into `readTools` (the `query` surface, unchanged) and a new `rawTools`, and `createMcpServer(client, { capabilities })` registers the latter only for a key that really holds `query:raw` — the `uptimizr-mcp` binary discovers that from `/api/v1/whoami` at start-up. A narrative is a projection, never the stream: no visitor hash, URL or page metadata, no positions or rays, no device detail beyond the rendering engine, and custom-event property keys only (ADR 0003).
- 785761d: Spatial labelling on `format=summary`: world-space heatmap hotspots now carry `region` (the smallest
  containing scene region), `regions[]`, `nearestMesh` and `distance`, the `reading` names the place,
  and `drill.region` becomes the region id. The 3D panels show the same labels on hover.
- 395aa36: Conditional subscriptions, an SSE stream and signed webhooks (ADR 0051 §6). A subscription names a
  registry metric, a window and a predicate — `threshold`, `anomaly`, `movers`, `new_value` or
  `presence` — and the collector evaluates it in-process on a bounded scheduler, records each firing
  in a per-subscription log and delivers it over SSE and/or an HMAC-signed webhook. Webhook egress is
  disabled until `COLLECTOR_WEBHOOK_ALLOWED_HOSTS` names the hosts the collector may reach, and a
  webhook secret is write-only. Adds `/api/v1/subscriptions*`, a read-only dashboard panel, a
  `list_subscriptions` agent tool and `uptimizr subscriptions list|add|remove|test`.
- 395aa36: Project context resource, custom-event vocabulary and assistant prompt injection (ADR 0051 §5).

  `GET /api/v1/context` (and the MCP `uptimizr://context` resource) describes the project an agent is
  looking at in one bounded, briefly-cached read: scenes with their labels and named regions, the
  discovered custom-event vocabulary with observed prop keys and coarse types, top meshes and bound
  input actions, capture channels seen, data freshness and retention flags, the store engine and
  versions, and the metrics that will return empty because every capture channel feeding them is off.

  A new `custom_event_vocabulary` metric (`GET /api/v1/vocabulary/custom-events`) serves the vocabulary
  on its own and becomes a generated agent tool. The in-browser assistant fetches the context and
  injects a compact rendering (`renderContextForPrompt` in `@uptimizr/agent-core`) into its system
  prompt, degrading silently against a collector too old to serve it.

### Patch Changes

- 375cb7c: Refresh runtime dependencies across the workspace: Zod 4.6.5 (every package that validates at a boundary), Fastify 5.12.5 and `@fastify/static` 10.1.4 (collector-server), `@duckdb/node-api` 1.5.5-r.5 (db), `mssql` 12.7.2 (db-mssql), and Next.js 16.3.5, Babylon.js 9.27.1 and WebLLM 0.2.85 (dashboard). No API or behaviour changes; `pnpm audit` stays clean.
- 0c7507d: Agent tools accept the `table` and `summary` result envelopes, and default to `table`.

  A generated tool's `outputSchema` was the registry row array, so a call with `format=summary` or
  `format=table` — the envelopes the guides tell agents to prefer — came back as a result the MCP SDK
  rejected with `-32602 Output validation error`, on stdio and over `/mcp` alike. The schema now
  describes all three envelopes, and `@uptimizr/mcp` returns the one that was asked for as
  `structuredContent` (`full` keeps its `{ rows }` wrapping) instead of stripping it to rows.

  **Behaviour change:** a tool called without `format` now asks the collector for `table` — the same
  rows plus the `meta` block (metric, range, applied filters, sample size, row count, truncation flag,
  limits) — where it used to ask for nothing and get bare rows. `full` is still available and
  unchanged, and the collector's own default is still `full`, so an HTTP client such as the dashboard
  is unaffected: the default lives in the tool and travels as an explicit `format=table`. A consumer
  that reads a tool's `structuredContent` as an array must either ask for `format: "full"` or read
  `.rows`. The argument stays optional, so no call becomes invalid.

  The Zod envelope schemas now live in `@uptimizr/metrics` (`resultEnvelopeSchema`,
  `tableEnvelopeSchema`, `summaryEnvelopeSchema`, `structuredEnvelopeSchema`, `resultFormatSchema`),
  which is what lets the browser-safe agent packages describe them without depending on
  `@uptimizr/db`. `@uptimizr/db/summary` re-exports them under its existing names, so that package's
  public API is unchanged; the summariser that builds an envelope has not moved.

  `@uptimizr/react`'s assistant inherits the new default: its tool calls now carry `format=table`, so
  the model sees the `meta` context with its rows.

- e1213c8: Packaged agent docs: repair the contradictory fragments the wave-2 integration merge left behind.
  Every duplicated paragraph or bullet now appears once, with the statement that is actually true of
  this release: five insight primitives rather than three or four, one `Types:` line in
  `@uptimizr/metrics`' `llms.txt` instead of three, one `query:raw` paragraph in `@uptimizr/mcp`'s
  guide instead of two that disagreed about whether `session_narrative` exists, and the packaged
  skill names spelled as they ship (`xr_comfort_audit`, plus `conversion_investigation` and
  `performance_regression_triage`). Tool and metric counts are recomputed from the registry — 78
  metrics, 76 served on a read endpoint, 77 tools on a plain `query` key — and the "read-only"
  claims now say what they mean: events are read-only, metadata writes need `annotate`, and
  `session_narrative` needs `query:raw`.
- 969c899: `GET /api/v1/timeseries` no longer 500s on a bucket that has events but no
  `frame_perf` sample.

  `avg` over an empty set is SQL-NULL, so any minute with traffic and no perf
  telemetry made the store report `avg_fps: null` — while the metric registry
  declared the column non-nullable. The Zod response serialiser rejected the row
  and the whole request failed with `FST_ERR_RESPONSE_SERIALIZATION`, which the
  dashboard's event-volume panel rendered as "Could not load", taking the
  annotation markers on its time axis down with it.

  `timeseries.avg_fps` is now `numOrNull`, the registry's own convention for an
  aggregate over a possibly-empty set: `null` means "no samples", never `0`. Two
  stores were 0-filling it against that convention and now agree with the SQL
  ones — the collector's in-memory store, and ClickHouse, whose `avgIf` reports
  `0` where every other dialect's `FILTER` / `CASE` form reports NULL (it now
  renders `avgIfOrNull`). The dashboard already read the column as
  `avg_fps ?? 0`, so nothing changes on screen.

- Updated dependencies [395aa36]
- Updated dependencies [f5fc7b6]
- Updated dependencies [375cb7c]
- Updated dependencies [395aa36]
- Updated dependencies [0c7507d]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [e1213c8]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [395aa36]
- Updated dependencies [969c899]
- Updated dependencies [395aa36]
  - @uptimizr/metrics@0.2.0
  - @uptimizr/schema@1.2.0

## 2.0.1

### Patch Changes

- 3215c56: `uptimizr init` and `uptimizr new-project` now mint the operator's first key as an **owner key** —
  `query`, `query:raw` and `annotate`, labelled `owner` — instead of `query` alone, and print the
  capability set next to the key. That is the key that drives the dashboard, session replay, the live
  per-session follow and scene regions, so switching `ENABLE_RAW_SESSION_RETENTION` on no longer
  makes replay answer `403` until a second key is minted and swapped in. `query:raw` grants nothing on
  its own: the raw routes need both halves of the gate. `uptimizr new-key` is unchanged and still
  defaults to `query`, which is the key to hand an agent or MCP client — `init` now prints that hint.
  `pnpm db:seed` grants the demo projects the same three capabilities, matching the repo's other
  local provisioning scripts.

## 2.0.0

### Major Changes

- a6d87b1: Agent-scoped API keys: capability sets, per-key rate limits, an audit log and `whoami` (#309, ADR 0051 §7).

  **Breaking — raw per-session access now needs `query:raw`.** `GET /api/v1/sessions/:id/events` and the live per-session follow `GET /api/v1/live/sessions/:id` require **both** `ENABLE_RAW_SESSION_RETENTION` on the collector and the new `query:raw` capability on the key; previously retention alone was enough for any `query` key. Existing keys keep working for every aggregate endpoint and need no migration, but a key that drives session replay or live-follow must be re-minted with `uptimizr new-key <projectId> --capabilities query,query:raw`.

  **Breaking — `@uptimizr/db` metadata contracts.** `ApiKeyCapability` grows from `"ingest" | "query"` to `"ingest" | "query" | "annotate" | "query:raw"`. `ApiKeyRecord` and `ResolvedApiKey` replace the singular `capability` field with `capabilities: ApiKeyCapability[]`, and gain `label` plus a nullable `rateLimit`; `ResolvedApiKey` also carries `keyId`. `createApiKey(client, projectId, capability?)` now takes an options object (`{ capabilities, label, rateLimit }`) on all four engines. Each store package gains `recordAudit` / `listAudit` / `pruneAudit`.

  - Migrations on DuckDB, Postgres, SQL Server and ClickHouse add `capabilities`, `label`, `rate_limit_max`, `rate_limit_window_ms` and an `agent_audit` table. They are forward-only, additive and idempotent (ADR 0007); the legacy `capability` column is untouched and still feeds the read path as a fallback, so keys issued before this release resolve unchanged.
  - Per-key rate limits (`uptimizr new-key --rate-limit-max N --rate-limit-window-ms M`) bucket on the key id instead of the client IP; keys without one keep the global `COLLECTOR_RATE_LIMIT_*` defaults. Keyless ingest is unaffected.
  - `GET /api/v1/whoami` reports the calling key's project, key id, capabilities, label and effective rate limit. `GET /api/v1/audit` (`since`/`until`/`limit`, `query` capability) serves the agent audit trail: key id, route pattern, bounded and redacted params, row count, duration and status, written asynchronously and expiring after `AUDIT_RETENTION_DAYS` (default 30).
  - New CLI: `uptimizr new-key <projectId> [--capabilities …] [--label …] [--rate-limit-max N --rate-limit-window-ms M]`. `init` and `new-project` keep minting read-only `query` keys; `uptimizr-db-new-project` gains a `--capabilities` flag.
  - `@uptimizr/react`'s `CollectorApi` takes an optional third `client` argument (default `"dashboard"`) and sends it as `x-uptimizr-client`, which is how the collector tells a dashboard's panel refreshes apart from agent traffic in the audit log. Existing two-argument construction is unchanged.

### Minor Changes

- fa489c1: The metric registry moved to the new, dependency-free `@uptimizr/metrics` package, and the
  `@uptimizr/db/registry` subpath is removed. The subpath was never published, so no released version
  of any package consumed it; importers change `@uptimizr/db/registry` to `@uptimizr/metrics`.
  `@uptimizr/db` now depends on `@uptimizr/metrics` and re-exports nothing from it — the
  aggregations, dialects, stores and parity harness are unchanged.

  `AGGREGATION_BUILDER_NAMES` is declared as literal data in `@uptimizr/metrics` rather than derived
  from this package's `build*` exports, because deriving it would make the registry depend on the
  DuckDB driver again. The invariant is unchanged, only moved from the compiler to CI:
  `src/__tests__/registry.test.ts` asserts at runtime that the set of `build*` exports is exactly
  that list, and still parses every registry `row` schema against real DuckDB output.

- d1d8f7c: Add the semantic metric registry (ADR 0051 §1) — it ships in the new, dependency-free
  `@uptimizr/metrics` package, which `@uptimizr/db` now depends on: one
  `MetricDefinition` per `build*` aggregation — id, description, endpoint, grain, dimensions,
  filters, Zod row schema, per-column units and semantics, limits, interpretation, caveats, source
  capture channels, related metrics and comparison semantics — plus the closed `DimensionId` /
  `FilterId` vocabularies and the `FILTER_TARGETS` map. The registry is pure data with no I/O, so
  browser consumers can import it. CI now fails when an aggregation has no entry, when a row schema
  does not match real query output, or when an endpoint's querystring keys diverge from its declared
  filters. No behaviour change to any endpoint or tool.
- e378214: Add a shared `format=full | table | summary` envelope to every aggregate query endpoint (ADR 0051 §2).

  `format` filters nothing — it selects the shape the rows come back in. **`full` is the default and
  is unchanged**, byte for byte, so the dashboard and every existing client are unaffected (a sweep
  over the parity fixtures asserts each endpoint's default body still hashes to what it returned
  before this change). `table` keeps the rows and adds a `meta` envelope: the metric, the requested
  range, the applied filters, the sample size, the row count, whether the row cap truncated the
  result, and the registry limits. `summary` returns a **bounded** digest capped at the metric's
  `limits.maxSummaryRows`, so a 500-bin heatmap costs an agent the same number of tokens as a 5-bin
  one.

  `@uptimizr/db` gains the summariser behind it on a new browser-safe `@uptimizr/db/summary` subpath
  (also re-exported from the package root): `summarizeRows(metric, rows, ctx)`,
  `tableResult(metric, rows, ctx)`, the `clusterCells` spatial helper, `wilsonInterval`, and Zod
  schemas for all three envelopes. It is pure and registry-driven — the metric's `grain` picks the
  shape: ranked `top[]` rows with shares and a `rest` bucket for a leaderboard; a
  `first / last / min / max / trend / slope` series for a `bucket` grain; deterministic greedy-merged
  clusters (8-neighbourhood for 2D bins, 26 for voxels, ranked by summed weight, each reporting
  centroid, extent, cells, weight and share) for `bin` and `voxel` grains; and the row itself plus its
  `rateOf` rates for a single-row metric. Every summary carries a sample size derived from the
  registry's column units, the metric's caveats plus any true only of that result, `drill` hints
  naming filters the metric actually accepts, and a `reading` sentence templated from column semantics
  alone — no model is involved, so the same rows always produce the same words. Shares, `total` and
  the Wilson `confidence` note are reported only where the measure's unit can honestly be summed.

  Registry additions: `"format"` is a `FilterId` and is declared on all 67 metrics served on a
  querystring endpoint, and `ColumnSemantics` gains an optional `axis` flag marking the ordered column
  of a `bucket`-grain metric (`label` cannot double as the axis — `mesh_trend` labels its rows by
  mesh). Each affected route's 200 response schema is now the union of the three envelopes, with the
  untouched `full` shape first.

- 2f1a753: Add **scene regions** — named, labelled world-space boxes that give a scene a shared vocabulary
  for _where_ things happen ("the entrance", "the checkout counter").

  - `@uptimizr/schema`: `sceneRegionSchema` / `sceneRegionsSchema` (config, deliberately outside the
    event union) plus the `maxSceneRegionLabelLength` / `maxSceneRegionDescriptionLength` /
    `maxSceneRegions` bounds.
  - `@uptimizr/db` and the optional Postgres / SQL Server / ClickHouse stores: a `scene_regions`
    metadata table (forward-only, idempotent migration) keyed `(project_id, scene_id, region_id)`,
    with `putSceneRegions` (replaces a scene's whole set atomically), `getSceneRegions` and
    `listSceneRegions`.
  - `@uptimizr/collector-server`: `PUT` / `GET /api/v1/scenes/:sceneId/regions`, the project-wide
    `GET /api/v1/scene-regions` listing, `uptimizr regions set|get` CLI commands, and `region=<id>`
    as an alternative to the six-number box on every spatial endpoint that already takes a region
    (resolved server-side to the stored bounds; an unregistered id is a `400`). The region reads
    take a `query`-capable key; the **write** takes an `annotate`-capable one (a `query`-only key
    is refused with `403`). `uptimizr regions set` opens the store directly and needs no key.
  - `@uptimizr/sdk-core`: `registerRegions(sceneId, regions, { endpoint, apiKey })`, the authoring
    counterpart to a connector's `scanSceneProxy`.

- ee1b7c7: Coerce numeric columns at every store's edge, so the collector always emits numbers (ADR 0051 §2).

  `@uptimizr/db` gains `coerceRows(metric, rows)`, driven by the metric registry's `row` schema, plus
  `numericColumns` / `numericColumnsOfMetric`; `@uptimizr/metrics` gains the `METRIC_BY_BUILDER`
  reverse lookup behind `metricForBuilder` (pure registry data, so it lives with the registry). Every
  `build*` aggregation now tags its `QuerySpec` with the registry metric id (`QuerySpec.metric`), and
  `runDuckdbQuery`, `runClickhouseQuery`, `runPostgresQuery` and `runMssqlQuery` each apply the
  coercion at the single point rows leave their driver — so a 64-bit integer or decimal that
  ClickHouse renders as `"42"` over HTTP, or an `int8` that `pg` hands back as a string, reaches every
  consumer as a number. `null` is preserved: an aggregate over an empty set means "no samples", never
  `0`. A value that is neither a number, `null`, nor a finite numeric string throws under a test
  runner and is left untouched with a one-per-column warning in production.

  Because the coercion now happens at the edge, the registry's numeric columns are strict `z.number()`
  rather than `z.coerce.number()`, and the collector's query routes carry those schemas as Fastify 200
  response schemas. Tightening the schemas exposed that nine perf/resource metrics can legitimately
  return `null` — SQL aggregates are NULL over an empty set, and a single-row summary is still
  returned when the range matched nothing — so `perf_summary`, `perf_distribution`,
  `frame_time_percentiles`, `jank_rate`, `perf_churn`, `render_scale_truth`, `resource_summary`,
  `resource_percentiles` and `dead_clicks` now declare those columns nullable. Previously
  `z.coerce.number()` silently reported them as `0`; consumers that treated `0` as "measured zero"
  should now read `null` as "no data". Cross-engine parity asserts `typeof === "number"` for every
  registry-numeric column on DuckDB, ClickHouse, Postgres and SQL Server.

### Patch Changes

- Updated dependencies [fa489c1]
- Updated dependencies [2f1a753]
- Updated dependencies [ee1b7c7]
  - @uptimizr/metrics@0.1.0
  - @uptimizr/schema@1.1.0

## 1.0.2

### Patch Changes

- 3c3ee66: `DuckdbClient.close()` now closes the underlying DuckDB instance, not just its connection. The instance kept the database file open, so reopening the same `.duckdb` path after a close failed on Windows (which holds an exclusive lock) and leaked a handle everywhere else.
- 3c3ee66: Make the package scripts cross-platform so a fresh Windows checkout can build. `clean` now uses `rimraf` instead of `rm -rf`, and the dashboard's `build`/`build:static`/`prepack`/`start` no longer rely on a POSIX `VAR=value` prefix. No runtime or published-output change.
- Updated dependencies [3c3ee66]
  - @uptimizr/schema@1.0.1

## 1.0.1

### Patch Changes

- cd44b11: Ship the `uptimizr-db-migrate` / `uptimizr-db-new-project` bins as checked-in launchers under `bin/` (importing the built CLI), so package managers can link them at install time instead of warning that the `dist/` targets do not exist yet.

## 1.0.0

### Major Changes

- 9dd78e8: Uptimizr 1.0.0 — first stable release. Every package moves to 1.0.0 together; from here on the public API, the versioned event schema, and the collector's HTTP API follow semantic versioning (a breaking change is a major). Highlights since the public beta: six stable live-JS connectors (Babylon.js, Babylon Lite, three.js, react-three-fiber, PlayCanvas, A-Frame/WebXR) with per-engine capture parity and end-to-end coverage; WebXR in-scene hit resolution; three optional multi-writer stores (ClickHouse, PostgreSQL, SQL Server) behind the same `CollectorStore` contract with cross-engine parity tests; the in-browser analytics assistant with a local (WebLLM) or hosted model, tool-calling over the read-only analytics catalog, and streamed replies; and the MCP server for desktop AI clients. No wire-format or API changes are bundled with this bump — it marks the point where they become breaking.

### Minor Changes

- fceff6c: Add `postgresDialect` (+ `PostgresSettings` via `readDbSettings().postgres`, read from
  `POSTGRES_URL` / `DATABASE_URL`, `POSTGRES_SCHEMA`, `POSTGRES_POOL_MAX`) and the engine-neutral
  relational helpers (`renderNearestRowJoin`, `renderNativeAsofJoin`, `toPositionalParams`) that
  row-store dialects share (#84; the SQL Server port reuses them).

  `Dialect` gains `arrayLength(expr)` and a structured `asofJoin(spec)`, which **replaces** the
  `asofInnerJoin` / `asofLeftJoin` string introducers so engines without a native `ASOF JOIN` can
  emulate it. The shared aggregations now emit portable `count(*)` / `arrayLength` — DuckDB and
  ClickHouse output is unchanged (parity suites pass as before).

### Patch Changes

- 29c167d: Add `mssqlDialect` for the SQL Server store (#85) plus `MssqlSettings` via `readDbSettings().mssql`
  (`MSSQL_URL`, or `MSSQL_SERVER` / `MSSQL_PORT` / `MSSQL_DATABASE` / `MSSQL_USER` / `MSSQL_PASSWORD`,
  `MSSQL_ENCRYPT`, `MSSQL_TRUST_SERVER_CERTIFICATE`, `MSSQL_POOL_MAX`), and `toTsql` — the
  execution-time adaptation of the shared SQL for the constructs T-SQL cannot parse (inline vector
  indexing over JSON arrays, `LIMIT`, `GROUP BY <alias>`, `atan2`). The three boolean-valued flag
  columns in the shared aggregations became portable 0/1 flags; DuckDB, ClickHouse and Postgres
  output is unchanged (parity suites pass as before). No `Dialect` interface change.
- Updated dependencies [9dd78e8]
  - @uptimizr/schema@1.0.0

## 0.8.2

### Patch Changes

- Updated dependencies [0af8209]
  - @uptimizr/schema@0.6.1

## 0.8.1

### Patch Changes

- db76d60: Update runtime dependencies: Fastify 5.12 / @fastify/static 10.1.3 (collector-server), Next.js 16.3.1, Babylon.js 9.21.2 and WebLLM 0.2.84 (dashboard), and DuckDB node-api 1.5.5-r.4 (db). Dev-only dependency bumps across the remaining packages are not released.

## 0.8.0

### Minor Changes

- 0e8b8a8: Add the `ar_placement` event and AR placement funnel analytics (#156, ADR 0048).

  - **schema:** new source-neutral `ar_placement` event, emitted once per placement
    "settle" for retail "view in your room" AR — `mesh`, final world `position`, coarse
    `surface` (`floor`/`wall`/`table`/`ceiling`/`unknown`), `attempts`, `timeToPlaceMs`,
    `scale`, and `final`. Reuses the promoted `mesh`/`position` columns, so no DB
    migration.
  - **@uptimizr/babylon:** `babylonArPlacementCollector` captures WebXR hit-test/anchor
    placement and enqueues one `ar_placement` per settle, classifying the surface coarsely
    from the hit normal (`classifyArSurface`). Coarse, on-device-only signals (ADR 0003).
  - **@uptimizr/db:** dialect-agnostic `buildArPlacementTimeToPlace`,
    `buildArPlacementAttempts`, and `buildArPlacementSurfaces` builders for the placement
    funnel (time-to-place distribution, re-placement count, surface breakdown), with parity
    cases.
  - **@uptimizr/react:** `arPlacementTimeToPlace` / `arPlacementAttempts` /
    `arPlacementSurfaces` API methods and an **AR placement funnel** dashboard panel.

- 6d883d0: Add guardian / boundary-touch spatial analytics for room-scale VR (#157, ADR 0048).

  - **schema:** new `xr_boundary_proximity` event — a coarse voxel-binned `position` (HMD position at
    the closest approach) plus `durationMs` (time within the near-boundary zone). One event per
    approach; count is implied by frequency.
  - **sdk-babylon:** opt-in `babylonBoundaryCollector` detects, entirely on-device, when the tracked
    WebXR pose comes within a near threshold (default 0.5 m) of a bounded reference space's guardian
    boundary and emits one event per approach. The boundary polygon / room geometry is **never**
    transmitted (ADR 0003 / ADR 0048).
  - **@uptimizr/db:** dialect-agnostic `buildBoundaryHeatmap`, `buildBoundaryHeatmapStats`, and
    `buildBoundaryContacts` builders that reuse the existing world-heatmap voxel path (no migration —
    the promoted `position` column is reused).
  - **collector-server:** new `GET /api/v1/heatmaps/boundary`, `/api/v1/heatmaps/boundary/stats`, and
    `/api/v1/xr/boundary-contacts` endpoints.
  - **@uptimizr/react:** a boundary-touch heatmap panel (3D, reusing the world-heatmap render path) and
    a per-session guardian boundary-contacts comfort panel, both registered in the OSS panel catalog.

- 8041ca2: Add an XR **tracking-quality timeline** (#155, ADR 0048) by extending the existing
  `capability_change` event with a new `"tracking"` kind — events live once, no new
  event type, no DB migration.

  - **schema.** `capabilityChangeKindSchema` gains `"tracking"`, and
    `capabilityChangeSchema` now spreads `inputSourceShape` (`source` / `handedness`)
    and an optional `durationMs` (the completed degraded-episode length). A tracking
    transition reuses the event's existing `from` / `to` / `reason` shape (e.g.
    `"hand"` → `"lost"`, `"6dof"` → `"3dof"`).
  - **sdk-core.** `reportCapabilityChange(...)` threads `source` / `handedness` /
    `durationMs` through, and the XR capture options gain a `tracking` toggle.
  - **@uptimizr/babylon.** The XR collector reports coarse, best-effort tracking
    loss/recovery — when a hand or controller drops out of the input registry
    mid-session it emits one `capability_change { kind: "tracking" }` per completed
    degraded episode (via the same `reportCapabilityChange` path as `device-recovery`).
  - **@uptimizr/db.** New dialect-agnostic `buildTrackingQuality(projectId, opts, d)`
    aggregation (per session: `degraded_ms`, `hand_degraded_ms`,
    `controller_degraded_ms`, `degraded_episodes`, span) plus a `PARITY_CASES` entry so
    DuckDB and ClickHouse stay provably equal. The degraded duration reuses the shared
    `visible_ms` column.
  - **@uptimizr/react.** New `trackingQuality()` API method (`GET /api/v1/xr/tracking`)
    and a **Tracking quality** catalog panel (share of session time degraded, split by
    hand vs. controller) surfaced on the overview alongside scene health.

### Patch Changes

- fa842eb: Update runtime dependencies to their latest releases: Fastify and its rate-limit
  plugin (collector-server), Babylon.js core and loaders (dashboard), and the DuckDB
  Node API (db). Development-only tooling across the workspace was refreshed to latest
  as well; TypeScript is intentionally held back pending the 7.x migration.
- Updated dependencies [0e8b8a8]
- Updated dependencies [6d883d0]
- Updated dependencies [8041ca2]
  - @uptimizr/schema@0.6.0

## 0.7.3

### Patch Changes

- 1bb9846: Update the DuckDB and Model Context Protocol runtime dependencies to their latest compatible releases.

## 0.7.2

### Patch Changes

- 59fd29b: docs: refresh package and app READMEs to match current source

  Reconcile every package/app README with the actual code — corrected package/connector
  lists, public APIs and options, CLI flags, env vars, ports, the event catalog, and
  cross-links. Also drop "Google Analytics" references in favor of neutral "web analytics"
  wording. Documentation-only; no runtime behavior changes.

- Updated dependencies [59fd29b]
  - @uptimizr/schema@0.5.1

## 0.7.1

### Patch Changes

- a7aad24: fix(db): make `buildSceneRetention` and `buildVariantLeaderboard` run on stock ClickHouse

  Both builders previously emitted an `INNER JOIN … ON` whose condition mixed a
  left and a right column in an inequality (matching a row to the session's next
  event). DuckDB accepts that, but ClickHouse rejects it unless the session sets
  `allow_experimental_join_condition = 1`.

  The scene-retention builder now uses an `ASOF INNER JOIN` (equality + one
  inequality — natively supported by ClickHouse) to find each marker's nearest
  following scene, and the variant-leaderboard builder keeps every join keyed on
  `session_id` alone, moving the ordered / relative guards into `WHERE`. Output
  row shapes and results are unchanged on both engines.

  Downstream consumers that scoped `allow_experimental_join_condition` around
  these two reads (e.g. a hosted `panelQuerySettings` shim) can drop that
  workaround after upgrading — the generated SQL runs on managed/stock ClickHouse
  with default settings.

## 0.7.0

### Minor Changes

- 4751b5d: feat: path-retrace / backtracking-ratio leaderboard (#153). Adds a new derived
  metric — computed from the existing `camera_sample` position stream, with **no
  schema change** — that ranks scenes/areas by how often visitors re-walk the same
  area (a confusion signal desire lines don't surface).

  - `@uptimizr/db`: new `buildBacktrackRatio(projectId, opts, dialect)` aggregation
    and `BacktrackRatioRow` type. It bins positions onto a coarse X/Z grid
    (`cellSize`, default 2 world units), collapses consecutive dwell samples in one
    cell into ordered _cell entries_ via the `asofLeftJoin` predecessor pattern, and
    pools `backtrack_ratio = revisits ÷ entries` per scene. Cross-engine safe
    (DuckDB + ClickHouse): uses only plain `count()` + a distinct-cell dedup
    subquery and the `present` sentinel for ASOF-LEFT misses. Added to the parity
    suite with golden output.
  - `@uptimizr/collector-server`: new `GET /api/v1/backtrack` query route
    (`cellSize`, `limit`, `scene`, `session`) plus the `backtrackRatio` store method
    across the DuckDB, ClickHouse, and memory stores.
  - `@uptimizr/react`: new `backtrackRatio()` API client method, `BacktrackRatioStat`
    type, and a **Backtracking hotspots** leaderboard panel (`backtrack-ratio`)
    registered in `ossPanelCatalog` and exported individually.

  Additive and non-breaking — every existing export keeps working.

- e39cbc7: feat: optional `position` on `runtime_error` / `graphics_diagnostic` + spatial error heatmap (#154)

  Add an optional, best-effort `position` (`[x, y, z]`, the camera pose at the moment the event
  fired) to the `runtime_error` and `graphics_diagnostic` events. The Babylon connector stamps it
  automatically from the tracked camera; `sdk-core` gains a `setPositionProvider` seam so any connector
  can supply one, and enrichment happens centrally in `emitInternal` (before `beforeSend`, so it stays
  redactable). The field is additive and backward-compatible — older events simply omit it, and it
  reuses the already-promoted `position` column (no migration).

  On the read side, `@uptimizr/db` adds `buildErrorHeatmap` (voxel-bins positioned errors +
  diagnostics, with optional `severity`/`category`/`errorKind` filters), surfaced via the collector's
  new `GET /api/v1/heatmaps/errors` endpoint and a new **Error heatmap (3D)** dashboard panel
  (`@uptimizr/react`) reusing the world-heatmap view — revealing _where_ in the scene things break,
  not just _when_.

- 3c0a20b: feat(perf): add optional `position` to `frame_perf` + spatial FPS heatmap (#145)

  `frame_perf` samples can now carry the camera world-`position` at the moment
  they're taken, so the collector can show _where_ FPS drops, not just _when_. The
  Babylon connector fills it automatically from the tracked camera; other
  connectors may set it on the emitted event.

  - **schema**: `frame_perf.position` is an optional `vec3` (additive,
    backward-compatible — events still validate without it).
  - **sdk-core / babylon**: the perf snapshot threads an optional `position`
    through the aggregator into the emitted event; Babylon reads the tracked camera.
  - **db**: new dialect-agnostic `buildPerfHeatmap` voxel builder
    (`samples`/`avg_fps`/`min_fps`, ordered `avg_fps ASC`). Reuses the promoted
    `position` column — **no migration**.
  - **react**: new `perfHeatmap()` client method + **Performance heatmap (3D)**
    panel (reuses the world-heatmap renderer; hot = slow, honest per-voxel FPS on
    hover).

  The collector exposes it at `GET /api/v1/heatmaps/perf`.

- db331a3: feat: load → bounce/abandon funnel (#152). Adds a `buildLoadBounceFunnel` query
  builder that buckets sessions by their initial `asset_load` time band and counts
  how many bounced (no `pointer_*` / `mesh_interaction` / `camera_gesture` after
  load), a `GET /api/v1/load-bounce` collector endpoint, an `api.loadBounce()` client
  method, and a "Load → bounce funnel" dashboard panel. Derived from existing events —
  no schema change.
- de0836d: feat: blind-spot / never-noticed mesh report (#143)

  Add a "blind spots" leaderboard — the inverse of the most-interacted / part-
  popularity panels — surfacing meshes that render but are never noticed. A new
  `@uptimizr/db` aggregation (`buildMeshBlindSpots`) cross-references
  `mesh_visibility` on-screen time against `mesh_interaction` + `hover_dwell`
  engagement per mesh, keeping only meshes that were actually visible and ranking
  the most-seen-yet-least-touched first. Exposed through the collector's
  `GET /api/v1/meshes/blind-spots` endpoint and a new **Blind spots** panel in
  `@uptimizr/react`'s `ossPanelCatalog` (`meshBlindSpots` API client +
  `BlindSpotReportView`). No schema change — reuses the existing event types.

- 3193a21: feat: add optional `uv` field for a per-mesh texture-space heatmap (#149)

  `pointer_click`, `mesh_interaction`, and `hover_dwell` now carry an optional,
  unclamped `uv: [u, v]` texture coordinate, captured by the Babylon connector from
  the raycast hit (`PickingInfo.getTextureCoordinates()`). It rides in the event
  `payload` — additive and backward-compatible, no column promotion or migration.

  A new `buildMeshUvHeatmap` query builder and `GET /api/v1/heatmaps/mesh-uv`
  endpoint bin a single mesh's `uv` values into a grid, surfaced by the dashboard's
  new **Mesh UV heatmap** panel (interactive mesh picker, defaults to the
  most-interacted mesh).

- 541c97a: feat(perf): perf-driven churn overlay — correlate FPS dips / compile stalls with early session end (#144)

  Adds a buildable-now "perf-correlated churn rate": of the sessions that ended in
  range, the share that ended shortly after an FPS dip (a `frame_perf` sample below
  a threshold) or a `compile_stall`, within a configurable window, split by cause.

  - `@uptimizr/db`: new dialect-agnostic `buildPerfChurn` aggregation (`PerfChurnRow`)
    derived from existing `frame_perf`, `compile_stall`, `session_end` events — no
    schema change; DuckDB + ClickHouse safe (no window/ASOF functions).
  - `@uptimizr/collector-server`: new `GET /api/v1/perf/churn` endpoint
    (`windowMs` / `fpsThreshold` / `stallMs` params) and `Store.perfChurn`.
  - `@uptimizr/react`: `CollectorApi.perfChurn` + the "Perf-driven churn" dashboard
    panel with viewer-tunable window / FPS / stall settings.

- 31ae82b: feat(db,collector,react): reachability report — per-mesh interaction-distance histogram (#151)

  Adds a buildable-now `buildReachability` query that ASOF-joins each `mesh_interaction`
  world point to the nearest preceding `camera_sample` and histograms the standpoint→interaction
  distance per mesh, surfaced through `GET /api/v1/meshes/reachability`, the `@uptimizr/react`
  client, and a new **Reachability report** OSS panel. No schema change.

- 53a4695: feat: add a canned scene/level retention funnel (#147)

  A zero-config Sankey preset built directly from `scene_change` markers — session
  counts flowing scene → scene in observed order, weighted by distinct sessions, so
  level-to-level drop-off is visible without authoring any funnel steps (the
  complement to the caller-authored funnel, ADR 0038).

  - `@uptimizr/db`: new `buildSceneRetention()` query builder (parity-safe — no
    window functions) plus `SceneRetentionOptions` / `SceneRetentionRow` types.
  - `@uptimizr/react`: new `CollectorApi.sceneRetention()` + `SceneRetentionLink`
    type, and a built-in **Scene retention funnel** panel in the OSS catalog.

  Served by the collector at `GET /api/v1/scene-retention`.

- b0ac76e: feat(db,react): variant → conversion leaderboard for product configurators (#150)

  Add a read-only leaderboard that ranks `custom` variant events (grouped by their
  `name`) by views, with distinct sessions, mean dwell before the next variant
  switch/conversion, and an optional per-variant conversion rate to a caller-supplied
  success event. Reuses the ADR 0038 funnel-step predicate shape — no schema change.

  - `@uptimizr/db`: `buildVariantLeaderboard` query builder (`VariantLeaderboardOptions`
    / `VariantLeaderboardRow`), engine-agnostic so DuckDB and ClickHouse match.
  - `@uptimizr/react`: `CollectorApi.variantLeaderboard()` client method and a new
    `variant-leaderboard` dashboard panel with an in-panel success-event picker.

  Also wires the `GET /api/v1/variant-leaderboard` endpoint through the collector
  server (store contract + DuckDB / ClickHouse / memory stores).

- ab4e3c5: feat(dashboard,db): 360° view-coverage gauge per session (#146)

  Add a derived per-session **view-coverage** metric: bin each session's
  `camera_sample` directions into the same azimuth/elevation grid as the
  view-direction dome, and report the fraction of cells visited as a 0–100%
  coverage score. Sessions are aggregated into a histogram of 25%-wide coverage
  bands (0–25 / 25–50 / 50–75 / 75–100%) — "how many visitors never rotated the
  product to see the back".

  - `@uptimizr/db`: new `buildViewCoverageHistogram` query builder + `ViewCoverageHistogramRow`.
  - `@uptimizr/collector-server`: new `GET /api/v1/coverage/view-histogram` read endpoint.
  - `@uptimizr/react`: new `viewCoverageHistogram` API client method and the **View coverage**
    dashboard panel.

  No schema change — entirely derived from the existing `camera_sample` stream.

- 872d4b2: feat(dashboard): VR comfort & locomotion panel (#148)

  Add an XR-focused locomotion + comfort panel that reuses existing schema (no
  schema change). A new `@uptimizr/db` `buildXrLocomotionComfort` builder returns,
  per XR session, its fly/navigate gesture counts, `mesh_interaction` teleport
  count, total locomotion duration, and wall-clock span. The `@uptimizr/react`
  catalog gains an `xrLocomotionComfortPanel` that renders the locomotion-style mix
  (teleport vs. smooth locomotion vs. navigate) and a heavy-vs-light-locomotion
  early-exit correlation — a motion-discomfort proxy. Exposed via
  `GET /api/v1/xr/locomotion`.

### Patch Changes

- Updated dependencies [e39cbc7]
- Updated dependencies [3c0a20b]
- Updated dependencies [3193a21]
  - @uptimizr/schema@0.5.0

## 0.6.0

### Minor Changes

- a580f5e: Surface opt-in engine diagnostics in the dashboard (#16, ADR 0021 part 2). Adds a
  dialect-agnostic `buildGraphicsDiagnosticCounts(projectId, opts, dialect)` aggregation to
  `@uptimizr/db` that rolls `graphics_diagnostic` events up into `(severity, category, backend)`
  incident counts, folding discrete markers (no `count`) and per-session rollups (`count: N`)
  honestly as `SUM(COALESCE(count, 1))`. The fields ride in stored JSON (nothing promoted to a
  column), so extraction goes through the existing `jsonText` helper plus a new nullable
  `Dialect.jsonInt(column, ...path)` so the `count` cast stays identical across DuckDB and
  ClickHouse (covered by a `PARITY_CASES` entry).

  `@uptimizr/react` gains a `graphicsDiagnosticCounts()` query-client method (and
  `GraphicsDiagnosticCount` type) hitting the new `GET /api/v1/graphics-diagnostics` collector
  endpoint. Capture is off by default, so the new dashboard "Engine diagnostics" panel shows an
  explicit opt-in empty state until `captureGraphicsDiagnostics` is enabled.

- c8887f7: Surface the always-on rendering-technology mix in the dashboard (#120, ADR 0021 part 1). Adds a
  dialect-agnostic `buildRenderingTechnology(projectId, opts, dialect)` aggregation to `@uptimizr/db`
  that rolls `session_start.graphics` up into `(api, backend, api_version, shading_language)` session
  counts. The fields ride in stored JSON (nothing promoted to a column), so extraction goes through the
  existing `jsonText` helper and blanks coalesce to `''` ("unknown"), covered by a `PARITY_CASES`
  entry. Unlike the opt-in engine-diagnostics rollup this is always-on, so a populated result is the
  common case.

  `@uptimizr/react` gains a `renderingTechnology()` query-client method (and `RenderingTechnologyCount`
  type) hitting the new `GET /api/v1/rendering-technology` collector endpoint, powering the new
  dashboard "Rendering technology" panel beside Engine diagnostics — sessions broken down by API,
  backend, and shading language with no opt-in empty state.

### Patch Changes

- Updated dependencies [08c4abd]
  - @uptimizr/schema@0.4.0

## 0.5.0

### Minor Changes

- fa6c472: Add a browser/OS performance segment derived from the request User-Agent at
  ingestion (#11). The collector reduces the User-Agent to a coarse, non-PII
  `{ browser, os }` pair (raw UA never stored) and merges it into
  `session_start.device`; `buildPerfByDevice` and the dashboard "FPS by device"
  panel now segment per-session median FPS by browser/OS in addition to graphics
  backend, mobile flag, and GPU renderer. No SDK, schema-capture, or storage
  migration change (ADR 0041).
- 32248e0: feat: reconstruct near-plane origin for flat-pointer click rays (ADR 0043)

  Flat pointers (mouse/touch/stylus) have no native pointing ray, so the click-ray heatmap
  (`/api/v1/heatmaps/click-rays`) collapsed every flat click to the nearest `camera_sample`
  position. Capture the camera's projection intrinsics and unproject each click's `screen` onto the
  camera near plane so flat-pointer rays fan out the way the clicks were actually made.

  - **`@uptimizr/schema`** — `camera_sample` gains optional `aspect` and `near` (alongside the
    existing `fov`).
  - **`@uptimizr/babylon`** — captures `engine.getAspectRatio(camera)` and `camera.minZ`, emitted
    only when finite and positive.
  - **`@uptimizr/db` / `@uptimizr/db-clickhouse`** — `fov`/`aspect`/`near` promoted to dedicated
    columns (forward-only migrations); `buildClickGazeRay` unprojects flat clicks onto the near
    plane using a canonical world-up / no-roll basis.

  Pose sources (XR/hand/gaze) keep their native ray origin (ADR 0011); missing intrinsics (legacy
  data) or a degenerate look-straight-up/down view fall back to the camera position, so existing
  behaviour and parity goldens are unchanged. Additive and non-breaking.

### Patch Changes

- Updated dependencies [fa6c472]
- Updated dependencies [32248e0]
  - @uptimizr/schema@0.3.0

## 0.4.0

### Minor Changes

- b5c7eac: feat(heatmaps): large-scene spatial resolution (ADR 0040)

  Make scenes that are much larger than their walkable area legible without forcing manual
  `setScene` segmentation. Four additive, non-breaking pillars:

  - **Bounds-driven `cellSize`** — `@uptimizr/db` gains `defaultCellSizeForBounds(bounds, targetCells)`;
    the collector's world/gaze heatmaps derive a sensible voxel size from the selected scene's
    registered world bounds (ADR 0014) — or a `region` box — when `cellSize` is omitted, so big
    scenes no longer collapse into a few coarse blocks. An explicit `cellSize` still wins.
  - **Robust normalization** — `@uptimizr/react` exports `percentileMax(counts, p=0.95)`; the
    dashboard's 3D world heatmap normalizes color/size to the 95th-percentile cell so a couple of
    hotspots no longer wash out the rest of the scene.
  - **Totals + cold-spots** — new `buildWorldHeatmapStats`/`buildGazeHeatmapStats` builders, store
    methods, and `GET /api/v1/heatmaps/{world,gaze}/stats` routes returning `{ cellSize, cells, hits }`
    (the true occupied-cell + hit counts behind the truncated top-N voxels); the world panel surfaces
    coverage in its legend.
  - **Region (AABB) drill-down** — a `region=minX,minY,minZ,maxX,maxY,maxZ` filter (and matching
    `RegionOptions`/`regionClause` in `@uptimizr/db`, `region` in the `@uptimizr/react` client) scopes
    world/gaze/position heatmaps to an axis-aligned box for semantic zoom.

  Existing heatmap response shapes are unchanged; the stats endpoints and `region`/auto-`cellSize`
  behavior are all additive.

## 0.3.0

### Minor Changes

- 9e22ebd: feat: caller-configured conversion-funnel aggregation (#78).

  Implements sub-issue (b) of the funnel epic in OSS. Authoring, persistence, and the
  saved-funnel dashboard panel remain hosted-only — the OSS dashboard stays a passive
  viewer (ADR 0038).

  - `@uptimizr/schema`: shared funnel contract — `funnelStepSchema`, `funnelStepsSchema`
    (2–20 steps), `funnelConfigSchema`, and `FUNNEL_CONFIG_VERSION`.
  - `@uptimizr/db`: new dialect-agnostic builder `buildFunnel` — a dynamic-N CTE chain
    using only `JOIN`/`min`/`GROUP BY` (no window or `ASOF` functions) so DuckDB and
    ClickHouse render identically (golden parity coverage on DuckDB). Semantics are
    sequential, first-touch, and monotonic.
  - `@uptimizr/collector-server`: new read endpoint `GET /api/v1/funnel`, wired through
    every store. The funnel definition is supplied per request as a `steps` JSON array
    (validated against `funnelStepsSchema`) and never stored.
  - `@uptimizr/react`: new client method `funnel(steps, params?)`.

- 394d5c8: feat: add render-scale truth, mesh interaction-kind, and aggregate desire-line analytics
  (#71, #72, #73).

  - `@uptimizr/db`: new dialect-agnostic builders `buildRenderScaleTruth`, `buildMeshInteractionKinds`,
    and `buildAggregateTrajectories` (with golden parity coverage on DuckDB).
  - `@uptimizr/collector-server`: new read endpoints `GET /api/v1/perf/render-scale`,
    `GET /api/v1/meshes/kinds`, and `GET /api/v1/paths`, wired through every store.
  - `@uptimizr/react`: new client methods `renderScale()` (derives `downscaled_share`), `meshKinds()`,
    and `aggregatePaths()`.
  - `@uptimizr/dashboard`: new built-in panels — Render-scale truth, Mesh interaction kinds, and
    Desire lines (ADR 0037, overview-only, gated to walkable sessions).

- e5ce02c: feat: add part-popularity, input-modality, dead-zone, and performance-distribution panels
  (#74, #75, #76, #77).

  - `@uptimizr/db`: new dialect-agnostic builders `buildTopMeshesBySource`, `buildTopMeshesTrend`,
    and `buildTopInputActions` (with golden parity coverage on DuckDB). `buildTopMeshesBySource` and
    `buildTopMeshesTrend` are scoped to **active** interactions (`mesh_interaction` + `pointer_click`),
    so passive gaze does not inflate part popularity — a deliberate divergence from `buildTopMeshes`.
    `input_action.action` is now threaded into the engine-neutral `name` column so it is queryable.
  - `@uptimizr/collector-server`: new read endpoints `GET /api/v1/meshes/sources`,
    `GET /api/v1/meshes/trend`, and `GET /api/v1/input-actions/top`, wired through every store.
  - `@uptimizr/react`: new client methods `topMeshesBySource()`, `topMeshesTrend()`, and
    `topInputActions()`.
  - `@uptimizr/dashboard`: four new built-in panels — Part-popularity leaderboard (#74, ranked meshes
    with a trend sparkline + per-mesh input-source split), Input-modality split (#75, per-source share
    - most-used shortcuts), Dead-zone report (#76, client-side intersection of scene coverage with the
      registered proxy, with an empty-state when no proxy is registered), and Performance distribution
      (#77, p05/p50/p95 FPS bands + per-session median-FPS histogram reusing the existing reads).

### Patch Changes

- Updated dependencies [9e22ebd]
  - @uptimizr/schema@0.2.0

## 0.2.1

### Patch Changes

- df5b66b: chore: point each package's npm `homepage` at its specific docs page (instead of the GitHub tree URL) and add an `author` field across the public manifests.
- Updated dependencies [df5b66b]
  - @uptimizr/schema@0.1.1

## 0.2.0

### Minor Changes

- e78029b: feat: add a single-tenant ClickHouse store (`COLLECTOR_STORE=clickhouse`) for the scale tier. Events and metadata live in one ClickHouse database (no separate service), the schema is created on first boot, and the full analytics surface returns results identical to DuckDB (verified by a cross-engine parity suite). Adds the new `@uptimizr/db-clickhouse` package and the pure `clickhouseDialect` in `@uptimizr/db`. Implements ADR 0020.

## 0.1.0

### Minor Changes

- b2b7b44: Initial public release of Uptimizr — open-source, privacy-first analytics for 3D scenes.

  This first `0.1.0` ships the full open-source data collector: the `@uptimizr/schema` event
  contracts, the `@uptimizr/sdk-core` runtime, engine connectors (`@uptimizr/babylon`,
  `@uptimizr/babylon-lite`, `@uptimizr/three`, `@uptimizr/r3f`, `@uptimizr/aframe`,
  `@uptimizr/playcanvas`, `@uptimizr/react`), session `@uptimizr/replay`, the `@uptimizr/heatmap`
  renderer, the embedded-store `@uptimizr/db` layer, the `@uptimizr/mcp` server, and the
  `@uptimizr/collector-server` ingestion/query API plus the `@uptimizr/dashboard`.

### Patch Changes

- Updated dependencies [b2b7b44]
  - @uptimizr/schema@0.1.0
