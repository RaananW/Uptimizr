---
kind: fix
packages: ["@uptimizr/collector-server", "@uptimizr/db"]
docs:
  - /docs/api/query/
---

AR placements without a reported surface now show up as `unknown` on ClickHouse too, as on the other
stores. Load and placement times with a fraction of a millisecond, which a client of your own may
send, now land in the same band on every store instead of being dropped or rounded.
