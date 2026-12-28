---
"@uptimizr/db": minor
"@uptimizr/metrics": minor
"@uptimizr/agent-core": minor
"@uptimizr/mcp": minor
"@uptimizr/collector-server": minor
---

`GET /api/v1/variant-leaderboard` (`variant_leaderboard`) now says whether a variant converts differently from the others. Each row carries `p` and `ci95`, which test the sessions that start with the variant against the sessions that start with another one, and the counts behind them: `started_sessions`, `started_conversions`, `rest_sessions` and `rest_conversions`. Sessions that had already converted before their first variant are left out. `p` and `ci95` are `null` when nothing can be told: without a `conversion` event, when every session starts with the same variant, or when the sample is too small. In `@uptimizr/db`, `buildVariantLeaderboard` returns the counts and the new `foldVariantLeaderboard` adds the two statistics. The agent tool also accepts rows without the new columns, so it keeps working with an older collector.
