---
"@uptimizr/metrics": minor
"@uptimizr/agent-core": minor
"@uptimizr/mcp": patch
"@uptimizr/db": patch
---

Read answers whose numbers are strings.

When a collector sent a number as a string, as a store without the collector's own conversion can, the MCP server's metric tools failed with `-32602 Output validation error`, and its `query` tool and the agent loop passed the string on to the model. All of them now parse it first: in `full`, `table` and `summary`, and for `query` in comparisons too. Only what the metric registry declares a number is parsed, so a mesh called `"42"` keeps its name. A value that is no number is treated as before.

- `@uptimizr/db`: `coerceRows` also parses numbers inside an array or object column, and no longer takes `"0x10"`, `"0b11"` or `"0o7"` for a number.
- `@uptimizr/metrics` exports `coerceRows` and `coerceAnswer` for this, and `comparisonResultSchema`, `moversSummarySchema` and `queryPlanSchema`, which moved there from `@uptimizr/db`. `@uptimizr/db` still exports all it did.
- `@uptimizr/agent-core`: a `ReadTool` has `repairAnswer`. Call it before `checkAnswer` if you run the tools yourself.
