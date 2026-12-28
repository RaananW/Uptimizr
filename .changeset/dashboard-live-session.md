---
"@uptimizr/react": patch
"@uptimizr/dashboard": patch
---

An open live session refetches its panels at most every 5 seconds instead of every 2, and the dashboard asks for a scene that has no registered layout every 30 seconds instead of every 5. In the busiest part of the page at 1080p, a session that receives events all the time now takes about 230 requests a minute instead of 520, so two people behind one IP address stay under the collector's default limit of 600. A layout registered while the dashboard is open can take up to 30 seconds to show.

The Part-popularity leaderboard no longer shows a sparkline or an arrow in an open session: they compared the halves of the chosen time range, so they only told when the visit took place. This also saves the trend requests there. In scenes with hundreds of active meshes, the arrow now also appears for ranges of about 8 to 21 days, which used one-week buckets that left nothing to compare. `MeshLeaderboardView` hides both when you leave out `trend`.

A session opened right after changing a filter stays open. The delayed reload for that filter used to close it again.

A live session now opens with its latest events in the panels. Events from just before you opened it, or from while it was opening, could be missing until the next event came in, or for about 30 seconds.

The Variant leaderboard keeps the success event you chose, and its rates, while live data refreshes. Changing a filter still clears it, and so does a refresh that fails.
