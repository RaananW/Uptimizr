---
kind: fix
packages: ["@uptimizr/babylon-lite"]
docs:
  - /docs/connectors/babylon-lite/
---

On high-DPI screens, Babylon Lite apps that passed `pickPixelRatio: window.devicePixelRatio`, as our docs advised,
recorded clicks on the wrong object. They now record the right one, with or without the option.
