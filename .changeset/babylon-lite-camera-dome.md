---
"@uptimizr/react": minor
"@uptimizr/dashboard": minor
---

The view-direction dome now renders on Babylon Lite over WebGPU, with the lazy Babylon core fallback (ADR 0056). Its reference sphere draws as latitude and longitude lines. The dome's Skydome mode now shows its heat colors on the core fallback too: it had rendered as a white blob, and upside down.
