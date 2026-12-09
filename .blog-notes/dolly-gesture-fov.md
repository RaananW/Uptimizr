---
kind: fix
packages: ["@uptimizr/sdk-core", "@uptimizr/babylon", "@uptimizr/babylon-lite"]
docs:
  - /docs/guides/events/
---

Moving an arc-rotate camera closer to or further from its target, for example with a pinch, is now
recorded as a `dolly` camera gesture on Babylon.js and Babylon Lite. Before, these gestures were
dropped, so the navigation mix never showed any dollies.
