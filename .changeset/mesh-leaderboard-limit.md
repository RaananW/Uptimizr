---
"@uptimizr/react": patch
"@uptimizr/dashboard": patch
"@uptimizr/collector-server": patch
---

Fix the Part-popularity leaderboard panel, which always failed with "Too big: expected number to be <=1000". The panel now reads the trend in pages of 1000 rows, so it works with any collector version and no longer loses the newest buckets in scenes with many meshes. With hundreds of active meshes it uses wider time buckets, and a trend that is still too long to read in full, for example with 1,000 meshes active at once, shows as a dash. `GET /api/v1/meshes/trend` now accepts a `limit` up to 2000, the cap its metric already declared, so an older dashboard works too once the collector is updated.
