---
"@uptimizr/babylon-lite": patch
---

Fix `hover_dwell` on Babylon Lite reporting a mesh the visitor clicked. A press or click that came right after the pointer reached the mesh, before that move had been picked, was not matched to the hover, so the mesh was reported as hesitation. The press or click now settles the move first.
