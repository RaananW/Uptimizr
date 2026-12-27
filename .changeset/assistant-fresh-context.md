---
"@uptimizr/react": patch
---

`useAssistant` reads the project context again on every message instead of once per mount, so the model knows the scenes, meshes and events recorded during the conversation. If the read fails or takes longer than 500 ms, the turn uses the previous document. For hosts that pass `collectorUrl` and `apiKey` or a `CollectorApi`, a document of one project is never used for another: after the connection changes, `projectContext` is `null` until the new project's document is there.
