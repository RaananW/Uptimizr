---
kind: fix
packages: ["@uptimizr/playcanvas"]
docs:
  - /docs/guides/performance/
---

Resource samples from PlayCanvas scenes now include the triangle count. Until now it was only there with
a debug build of the engine, so sessions from real visitors didn't have it.
