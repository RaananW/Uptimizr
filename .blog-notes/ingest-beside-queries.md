---
kind: improvement
packages: ["@uptimizr/collector-server", "@uptimizr/db"]
docs:
  - /docs/deploy/collector/
---

A dashboard loading many panels no longer slows down data collection on the default DuckDB store,
because queries and ingest now run side by side. On every store, the collector also skips repeated
API-key lookups, so a key you revoke stops working within 5 seconds.
