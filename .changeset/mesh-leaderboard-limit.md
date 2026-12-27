---
"@uptimizr/react": patch
"@uptimizr/dashboard": patch
"@uptimizr/collector-server": patch
---

Fix the Part-popularity leaderboard panel, which always failed with "Too big: expected number to be <=1000". The panel now reads the trend in pages of 1000 rows, so it works with any collector version and no longer loses the newest buckets in scenes with many meshes. With hundreds of active meshes it uses wider time buckets, and a trend that is still too long to read in full, for example with 1,000 meshes active at once, shows as a dash. `GET /api/v1/meshes/trend` now accepts a `limit` up to 2000, the cap its metric already declared, so an older dashboard loads the panel again once the collector is updated. Scenes with many meshes also need the updated dashboard: an older one still reads only the first 2000 rows, which can show a wrong trend. The panel also reads up to 1000 mesh and input-source pairs instead of 400, and says so when that isn't all of them, because totals and ranks may then be off. The rising or falling arrow now compares equal halves of the time range and leaves out buckets that the range cuts off, so steady activity no longer shows as rising. If you render `MeshLeaderboardView` yourself, pass the new `trendWindow` prop to get this.
