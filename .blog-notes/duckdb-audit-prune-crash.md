---
kind: fix
packages: ["@uptimizr/db"]
docs:
  - /docs/deploy/collector/
---

If a DuckDB collector crashed and its database file was then opened in another tool, such as the
DuckDB CLI, the audit-log cleanup could leave the collector refusing every API key and failing
ingest after each restart. The cleanup now handles such a file and repairs it.
