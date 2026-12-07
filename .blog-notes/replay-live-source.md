---
kind: feature
packages: ["@uptimizr/replay"]
docs:
  - /docs/guides/replay/live/
---

You can now follow a visitor's session from your own code while it is still running.
`createCollectorSource` loads what has happened so far, streams the rest as it arrives and fills in
anything a dropped connection missed. If it can't read a session, the error now tells you what to fix.
