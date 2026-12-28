---
kind: improvement
packages: ["@uptimizr/collector-server", "@uptimizr/mcp"]
docs:
  - /docs/api/query/
---

The variant leaderboard now tells you whether a variant really converts better: each row has a p-value
and a 95% interval against the visitors who only saw other variants, and says nothing when the sample
is too small.
