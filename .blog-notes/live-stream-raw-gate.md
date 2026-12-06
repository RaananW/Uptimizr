---
kind: fix
packages: ["@uptimizr/collector-server"]
docs:
  - /docs/deploy/privacy/
  - /docs/api/query/
---

The live project stream now respects your raw-session settings. Before, any key with the `query`
capability received full events there, even with `ENABLE_RAW_SESSION_RETENTION` off, so upgrade if you
rely on that setting. Custom panels that read more than the event type, session, time and scene now
need a `query:raw` key with the setting on.
