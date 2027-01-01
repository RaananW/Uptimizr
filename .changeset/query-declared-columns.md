---
"@uptimizr/collector-server": patch
---

The query endpoint now returns only the columns a metric declares, plus those a regrouped query adds, whatever the store returns.

This applies to `POST /api/v1/query`, `GET /api/v1/query?q=` and the MCP `query` tool. Answers from the built-in stores don't change. If a custom `CollectorStore` returns other columns from `runMetric`, the collector leaves them out and logs their names once per metric.
