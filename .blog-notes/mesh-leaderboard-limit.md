---
kind: fix
packages: ["@uptimizr/react", "@uptimizr/dashboard", "@uptimizr/collector-server"]
docs:
  - /docs/deploy/dashboard/
---

The Part-popularity leaderboard loads again. It asked the collector for more rows than the collector
allows, so it failed for every project. Its trend now also covers the whole time range in scenes with
hundreds of meshes.
