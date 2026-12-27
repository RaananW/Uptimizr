---
"@uptimizr/babylon-lite": patch
---

Handle a failed GPU pick on Babylon Lite. A pick that was rejected, because the device was lost, `stop()` came during it or a custom `picker` failed, reached the page as an unhandled rejection, and the `pointer_click` or `pointer_move` it belonged to was lost. The event is now sent with its screen position and no mesh, the first failure after each start is logged as a warning, and a hover whose length or outcome a failed pick makes uncertain is left out. A custom `picker` that throws no longer breaks the start when `capture.gaze` is on.
