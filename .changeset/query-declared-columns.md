---
"@uptimizr/collector-server": patch
---

The query endpoint now returns only the columns a metric declares or, for a regrouped query, its dimensions and measures instead.

This applies to `POST /api/v1/query`, `GET /api/v1/query?q=` and the MCP `query` tool. Answers from the built-in stores don't change. If a custom `CollectorStore` returns other columns from `runMetric`, the collector leaves them out. The first time this happens for a metric, it logs a warning with up to 20 of their names. Values inside a declared column aren't checked.
