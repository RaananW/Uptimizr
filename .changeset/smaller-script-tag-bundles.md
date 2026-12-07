---
"@uptimizr/schema": patch
"@uptimizr/babylon": patch
"@uptimizr/babylon-lite": patch
"@uptimizr/three": patch
"@uptimizr/playcanvas": patch
"@uptimizr/aframe": patch
"@uptimizr/unity": patch
"@uptimizr/godot": patch
"@uptimizr/unreal": patch
"@uptimizr/replay": patch
---

Make the bundles for pages without a build step much smaller. They contained every translation of Zod's error
messages. The connector bundles shrink from about 500 KB to 150 KB (48 KB gzipped), and the replay bundle from
549 KB to 216 KB. If you bundle Uptimizr with esbuild yourself, your app gets smaller too.
