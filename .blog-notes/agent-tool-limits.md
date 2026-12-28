---
kind: fix
packages: ["@uptimizr/agent-core", "@uptimizr/mcp"]
docs:
  - /docs/guides/mcp/
---

Agent tools now state the real row limit of each endpoint, so an agent no longer has a request
refused for asking `insight_movers` or `variant_leaderboard` for more rows than they return.
