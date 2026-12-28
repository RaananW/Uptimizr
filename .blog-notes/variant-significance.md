---
kind: improvement
packages: ["@uptimizr/collector-server", "@uptimizr/mcp"]
docs:
  - /docs/api/query/
---

The variant leaderboard can now tell you whether it matters which variant a session starts on. Name
the variants to compare, and each gets a p-value and a 95% interval for the sessions that start with
it against the sessions that start with another. It says nothing when the data can't tell.
