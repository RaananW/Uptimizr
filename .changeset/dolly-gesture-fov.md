---
"@uptimizr/sdk-core": patch
"@uptimizr/babylon": patch
"@uptimizr/babylon-lite": patch
---

Report `dolly` camera gestures for arc-rotate cameras. The classifier read the field of view first, so a radius change on a perspective camera was never counted as a dolly.
