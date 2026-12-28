---
"@uptimizr/metrics": minor
"@uptimizr/db": minor
"@uptimizr/agent-core": minor
"@uptimizr/mcp": patch
"@uptimizr/collector-server": patch
---

`truncated` is now `true` whenever a metric's own default `limit` cut the result. Most metrics return far fewer rows than `limits.maxRows` when a request names no `limit`, but the `table` and `summary` formats and the `query` endpoint compared with `maxRows`. `aggregate_paths` could return 20,000 of 60,000 points and say `truncated: false`. `compare` and the `order` caveat had the same mistake. The reverse is fixed too: a metric that always returns all its rows, such as `pointer_heatmap`, no longer says `truncated: true` when a small `limit` is sent, nor does one whose answer is a single row, such as `perf_summary`. And `insight_movers`, `insight_scene_health` and `session_narrative` say exactly whether they left something out. When rows may be missing, the `reading` sentence now says that its shares and totals are of the returned rows. No endpoint returns more or fewer rows than before.

The registry now declares each default as `limits.defaultLimit`, and the aggregation builders read it from there. `@uptimizr/metrics` exports `defaultLimit(id)`, `rowCap(metric, { limit, tier })` and `GENERIC_DEFAULT_LIMIT`. The new field also appears in the `uptimizr://capabilities` resource and in `x-uptimizr-limits` in the OpenAPI document. Each generated agent tool states its default on `limit`, or that `limit` has no effect; `insight_movers` says that its `limit` counts per group.
