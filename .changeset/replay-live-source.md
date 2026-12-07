---
"@uptimizr/replay": minor
---

Add `createCollectorSource`, which loads a session from the collector and follows it while it is live. It reconnects by itself, loads the session again when events could have been missed, and works without a 3D engine. Reading a session, also with `fetchSessionEvents` and `fetchSessionEventsStream`, now throws a `ReplayAccessError` with a `reason` and a `hint` instead of a plain `Error` when the collector refuses or can't be reached. Endpoints with a trailing slash now work.
