---
"@uptimizr/sdk-core": minor
---

While the page is open, batches are sent with `fetch` instead of `navigator.sendBeacon` and settled by the collector's answer, so a batch that fails because the collector or its store is briefly unavailable is sent again instead of being lost. The page-exit flush still uses only `sendBeacon`. On the main thread and with `offload: "worker"`, a request without an answer is given up after 45 seconds, retries are spread by jitter, and a batch refused for a used-up `keepalive` quota goes out without `keepalive` at once. Every request carries `meta.batchId`, the same for each attempt of a batch, because a batch whose answer was lost is now sent, and stored, twice. Also with `offload: "worker"`, an event that comes back from the worker after a `setScene()` keeps the scene it was captured in.

If a proxy stands in front of your collector, check two things before you update. Every answer to the `POST` now needs the CORS headers, errors included: the page can't read one without them, so the batch is sent again and again, and later events wait behind it. And a cross-origin `fetch` sends no cookies, unlike a beacon, so a proxy that checks one now refuses batches. With `debug: true`, the SDK logs a hint after three attempts in a row without a readable answer.
