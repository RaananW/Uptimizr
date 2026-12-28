---
"@uptimizr/db": minor
"@uptimizr/metrics": minor
"@uptimizr/agent-core": minor
"@uptimizr/mcp": minor
"@uptimizr/collector-server": minor
---

`GET /api/v1/variant-leaderboard` (`variant_leaderboard`) now says whether a variant's conversion rate differs from the others: each row carries `p` and `ci95`, which test the sessions that viewed it against the sessions that viewed other variants and never this one. Both are `null` when that can't be told: without a `conversion` event or anybody to compare with, or when the sample is too small. `buildVariantLeaderboard` returns three extra counts, `tested_conversions`, `rest_sessions` and `rest_conversions`, which the new `foldVariantLeaderboard` turns into those two columns. The agent tool also accepts rows without them, so it keeps working with an older collector.
