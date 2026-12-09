---
"@uptimizr/sdk-core": minor
"@uptimizr/babylon": minor
"@uptimizr/babylon-lite": minor
"@uptimizr/three": minor
"@uptimizr/playcanvas": minor
---

Report mouse-wheel zoom as a `camera_gesture`. A burst of wheel events is one gesture, closed after a 200 ms pause (ADR 0060). On three.js and PlayCanvas a wheel that moves the camera along its view is a `dolly`. sdk-core adds `createWheelGestureBracket`, `WHEEL_GESTURE_IDLE_MS` and the `magnifyOnly` classifier option.
