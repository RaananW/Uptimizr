---
kind: feature
packages: ["@uptimizr/collector-server"]
docs:
  - /docs/guides/replay/security/
---

You can now replay a session in a browser without putting an API key in the page. Your server asks the
collector for a token that reads one session and expires after 15 minutes, and the page uses that.
