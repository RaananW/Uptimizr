---
"@uptimizr/sdk-core": patch
---

Send a steady-state batch with `fetch` when `navigator.sendBeacon` refuses it, so an event over the beacon quota is delivered and a large backlog drains without waiting on the retry backoff. The page-exit flush stays beacon-only. `Transport.send` now receives an optional `{ unload }` argument.
