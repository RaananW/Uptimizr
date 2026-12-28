---
kind: improvement
packages: ["@uptimizr/collector-server", "@uptimizr/mcp"]
docs:
  - /docs/api/query/
---

The variant leaderboard can now tell you whether it matters which variant a session starts on: name
the variants to compare, and each gets a p-value and a 95% interval against the others, or nothing
when the data cannot tell. Report a variant when it is shown, not with the purchase, or the test
finds a winner that is not there.
