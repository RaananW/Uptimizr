---
kind: improvement
packages: ["@uptimizr/collector-server", "@uptimizr/mcp"]
docs:
  - /docs/api/query/
---

The variant leaderboard now tells you whether a variant really converts better: each row has a p-value
and a 95% interval for the sessions that start with it against the sessions that start with another,
and says nothing when the data can't tell.
