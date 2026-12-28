---
"@uptimizr/metrics": minor
"@uptimizr/agent-core": minor
"@uptimizr/mcp": patch
"@uptimizr/db": patch
---

Read answers whose numbers are strings.

The MCP server and the agent tools failed with `-32602 Output validation error` when a collector sent a number as a string, as a store without the collector's own conversion can. They now parse it before they check the answer: in `full`, `table` and `summary`, and for the `query` tool in comparisons too. Only what the metric registry declares a number is parsed, so a mesh called `"42"` keeps its name. A value that is no number still fails and is named.

- `@uptimizr/metrics` exports `coerceRows` and `coerceAnswer` for this, and `comparisonResultSchema`, `moversSummarySchema` and `queryPlanSchema`, which moved there from `@uptimizr/db`. `@uptimizr/db` still exports all it did.
- `@uptimizr/agent-core`: a `ReadTool` has `repairAnswer`. Call it before `checkAnswer` if you run the tools yourself.
