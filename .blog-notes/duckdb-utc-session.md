---
kind: fix
packages: ["@uptimizr/collector-server", "@uptimizr/db"]
docs:
  - /docs/deploy/collector/
---

On the default DuckDB store, new annotations, saved analyses, panels and other project items now get
the right creation date when the collector's host isn't in UTC. Dates stored before the upgrade stay
off by the host's UTC offset, because the file doesn't record which time zone they were written in.
