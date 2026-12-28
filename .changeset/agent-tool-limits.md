---
"@uptimizr/agent-core": minor
"@uptimizr/metrics": minor
"@uptimizr/mcp": patch
"@uptimizr/collector-server": patch
---

Each generated agent tool now states the largest `limit` its own endpoint accepts, instead of 1,000 for all of them. `insight_scene_health` (10), `insight_movers` (50), `custom_event_vocabulary` (200) and `variant_leaderboard` (500) no longer invite a request the collector answers with a 400, and tools such as `aggregate_paths` and `position_heatmap` can ask for as many rows as their endpoint returns. `@uptimizr/metrics` exports `maxLimit(metric)` and the `MetricLimits` type.

Tools whose answer can run to thousands of rows now say so on `limit`, and suggest `format=summary`. The `limits` of 13 metrics gain an optional `maxLimit`, which also appears in the `uptimizr://capabilities` resource and in `x-uptimizr-limits` in the OpenAPI document. It applies to the metric's own endpoint and tool; the `query` tool still goes by `maxRows`.

Upgrade the collector before `@uptimizr/mcp` or `@uptimizr/agent-core`: collector 2.5.3 and earlier refuse a `mesh_trend` `limit` above 1,000, and the tool now offers 2,000.
