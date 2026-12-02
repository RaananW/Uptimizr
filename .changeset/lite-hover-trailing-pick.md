---
"@uptimizr/babylon-lite": patch
---

Fix `hover_dwell` missing an episode when the move onto a mesh is dropped by the pointer-move throttle. A dropped move is now picked once at the end of the throttle window, so a pointer that comes to rest on a mesh, or leaves one, is always resolved, and each episode is timed from the move itself.
