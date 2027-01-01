---
"@uptimizr/playcanvas": patch
---

Report `triangles` in `resource_sample` on every PlayCanvas 2.x version and build. The connector read `app.stats.frame.triangles`, which PlayCanvas fills only in its debug and profiler builds and removed in 2.23, so sessions from a normal build had no triangle count. It now adds up the mesh instances drawn in the last frame, each counted once. The old counter added an object again for every pass, so debug and profiler builds of PlayCanvas up to 2.22 now report lower numbers in scenes with shadows.
