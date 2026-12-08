---
"@uptimizr/babylon-lite": patch
"@uptimizr/replay": patch
"@uptimizr/overlay": patch
"@uptimizr/heatmap": patch
---

Support right-handed builds of Babylon Lite (the `babylon-lite-rh` bundler condition). The connector recorded them mirrored along Z with the camera looking the wrong way, and replay, overlay and heatmaps assumed a left-handed scene. All four now detect the build and convert. Left-handed builds, the default, behave as before.

**If your app uses a right-handed build:** update these packages together. Sessions recorded before stay wrong and can't be repaired, so look at dates after the update or use a new scene id. Upload the scene proxy again, and register scene regions again with Z negated (`[minX, minY, -maxZ, maxX, maxY, -minZ]`).
