---
"@uptimizr/db": patch
"@uptimizr/collector-server": patch
---

A query for `custom_event_vocabulary` now returns the same rows as `GET /api/v1/vocabulary/custom-events`: one per event name, with `props`.

This applies to `POST /api/v1/query`, `GET /api/v1/query?q=` and the MCP `query` tool, on every store. Before, a name could come back several times and without `props`, so the totals of a summary or a comparison were too high.

In `@uptimizr/db`, `foldMetricRows` now also finishes the rows of this metric.
