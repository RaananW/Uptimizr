---
"@uptimizr/babylon-lite": patch
---

Fix wrong hits on high-DPI screens for apps that pass `pickPixelRatio: window.devicePixelRatio`, as our docs advised. Babylon Lite's picker takes CSS pixels, so scaling them picked another place of the scene. `pickPixelRatio` now applies only to a `picker` of your own.
