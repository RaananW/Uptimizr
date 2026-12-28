---
"@uptimizr/db": minor
"@uptimizr/metrics": minor
"@uptimizr/agent-core": minor
"@uptimizr/mcp": minor
"@uptimizr/collector-server": minor
---

`GET /api/v1/paths` (`aggregate_paths`) accepts `region`, as a box or the id of a registered scene region, like the other spatial endpoints. It clips each path to the camera samples inside the box; a visitor who leaves and comes back keeps both visits, with a jump in `ts` between them. `buildAggregateTrajectories` and the store contract take `RegionOptions`, and the agent tool gains the same argument. The `region` text of every spatial tool now also says that it takes a region id, together with `scene`.
