---
"@uptimizr/react": patch
---

`useAssistant` reads the project context again on every message instead of once per mount, so the model knows the scenes, meshes and events recorded during the conversation. If the read fails or takes longer than 500 ms, the turn uses the previous document.
