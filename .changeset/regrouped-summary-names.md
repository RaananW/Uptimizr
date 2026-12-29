---
"@uptimizr/metrics": patch
"@uptimizr/db": patch
"@uptimizr/collector-server": patch
---

Name the groups in the summary of a regrouped query.

With `format=summary` and `dimensions` other than the metric's own, the `query` endpoint and agent tool returned rows with an empty `label`, and a `reading` that called every group "(unattributed)". If the metric's own dimension was one of two, the other one was left out, so that several rows had the same name.

Each row is now named after the `dimensions` in the query, such as `macOS` or `door · macOS`. The `reading` says what the rows are grouped by, and calls them groups instead of, for example, meshes. The counts and shares were right before and haven't changed. Neither have `full`, `table`, comparisons, and summaries without `dimensions`.
