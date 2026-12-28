---
kind: improvement
packages: ["@uptimizr/react", "@uptimizr/dashboard"]
docs:
  - /docs/deploy/dashboard/
  - /docs/guides/custom-panels/
---

The dashboard now loads a panel when you scroll to it, and live updates refresh only the panels on
screen. Opening the overview takes 12 to 17 requests instead of about 70, and a busy live
overview no longer runs into the collector's rate limit. The Load button no longer ignores a
click that lands during a background refresh.
