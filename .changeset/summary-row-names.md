---
"@uptimizr/metrics": minor
"@uptimizr/db": minor
"@uptimizr/collector-server": patch
---

Give every row of a summary a name of its own.

With `format=summary`, 14 metrics called different rows the same, because the `label` had only one of the columns that tell them apart. `mesh_sources` listed `door` once for each input source, and every row of `insight_anomalies` was called after the metric. The names now have all of it, such as `door · mouse`, `lobby · arena` or `list_sessions · 2026-01-10T00:00:00.000Z · spike`.

- Changed: `mesh_sources`, `mesh_interaction_kinds`, `mesh_reachability`, `rage_clicks`, `interaction_sources`, `top_input_actions`, `graphics_diagnostics`, `capability_changes`, `scene_retention` and `insight_anomalies`.
- Changed only if rows would share a name: `perf_by_device`, `rendering_technology`, `aggregate_paths` and `session_trajectory`. Their names have only the parts that are needed, such as `Apple GPU · macOS`.

If you read a mesh or source out of `label`, use `format=table` or `format=full`, which have each value in a column of its own. On a metric's own endpoint, `drill` has only what that endpoint can filter by: the source for `mesh_sources`, `interaction_sources` and `top_input_actions`, the session for `rage_clicks`, and nothing for the other ten. From the query endpoint, the `drillQuery` of those first three and of `mesh_interaction_kinds` holds the whole row.

Values, shares and order haven't changed, apart from the order of rows that are tied and had the same name. Neither have `full`, `table` and the summaries of all other metrics.

The `reading` of a comparison with `dimensions` now says what its rows are, as in "(grouped by device.os) … Biggest mover: group `macOS`" instead of "mesh `macOS`".

New in `@uptimizr/metrics`: a `MetricDefinition` can declare `rowKey`, the columns a summary names its rows by. `@uptimizr/metrics/summary` exports `regroupedBy` and `titleOf`, which say what a query grouped by. The `label` of a ranked row has a description in the result schemas, so MCP clients see why it can be longer in one answer than in another.

New in `@uptimizr/db`: `summarizeComparison` takes the `dimensions` of the query.
