---
"@uptimizr/collector-server": minor
---

Add tokens that read a single session. `POST /api/v1/live/token` with `{ "sessionId": "…" }` returns a short-lived token that a backend can give to a browser, so a page can replay or follow that session without an API key. It reads the session's events, its live tail and its own presence, and nothing else. The live routes now also accept tokens as `Authorization: Bearer`.

A token request with a JSON body must name a `sessionId`: `{}` is now a 400. Send no body for a project token.

Live streams no longer buffer without limit for a client that stopped reading.

401 and 403 responses also have a machine-readable `code`, such as `token_expired` or `retention_off`, next to the unchanged `error` text.
