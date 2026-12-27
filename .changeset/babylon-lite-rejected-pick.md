---
"@uptimizr/babylon-lite": patch
---

Handle a failed GPU pick on Babylon Lite. A pick that was rejected, because the device was lost, `stop()` came during it or a custom `picker` failed, reached the page as an unhandled rejection, and the `pointer_click` or `pointer_move` it belonged to was lost. The event is now sent with its screen position and no mesh, and an open hover goes on.
