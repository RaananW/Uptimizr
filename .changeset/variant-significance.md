---
"@uptimizr/db": minor
"@uptimizr/metrics": minor
"@uptimizr/agent-core": minor
"@uptimizr/mcp": minor
"@uptimizr/collector-server": minor
---

`GET /api/v1/variant-leaderboard` (`variant_leaderboard`) now says whether a variant's conversion rate differs from the others: each row carries `p` and `ci95`, its rate tested against all other variants pooled. Both are `null` without a `conversion` event or another variant, or when the sample is too small to test. `buildVariantLeaderboard` returns two extra counts, `rest_sessions` and `rest_conversions`, which the new `foldVariantLeaderboard` turns into those two columns.
