---
kind: fix
packages: ["@uptimizr/babylon"]
docs:
  - /docs/guides/mesh-tracking/
---

Hover hesitation on Babylon.js is timed more accurately: time spent in another tab no longer counts, and
a mesh that is clicked right after the pointer reaches it is no longer reported as hesitation.
