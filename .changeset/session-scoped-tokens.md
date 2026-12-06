---
"@uptimizr/collector-server": minor
---

Add tokens that read a single session. `POST /api/v1/live/token` with `{ "sessionId": "…" }` returns a short-lived token that a backend can give to a browser, so a page can replay or follow that session without an API key. It reads the session's events, its live tail and its own presence, and nothing else. The live routes now also accept tokens as `Authorization: Bearer`.

401 and 403 responses also have a machine-readable `code`, such as `token_expired` or `retention_off`, next to the unchanged `error` text.
