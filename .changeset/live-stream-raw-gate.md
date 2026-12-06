---
"@uptimizr/collector-server": patch
---

Gate full events on `GET /api/v1/live/stream`. The stream sent complete events, including page URLs, visitor hashes and custom properties, to any key with the `query` capability, even with `ENABLE_RAW_SESSION_RETENTION` off. Full events now need that flag and a key holding `query:raw`, like every other raw read. Other readers get each event's `type`, `sessionId`, `ts` and `sceneId`, which is all the dashboard's live feed uses. Custom panels or clients that read other fields from the stream need both.
