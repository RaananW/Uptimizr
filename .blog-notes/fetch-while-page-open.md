---
kind: improvement
packages: ["@uptimizr/sdk-core"]
docs:
  - /docs/connectors/sdk-core/
  - /docs/api/ingestion/
---

A short outage of your collector no longer costs you events. The SDK now waits for the collector's answer
and sends a batch again if it failed, so clicks and custom events from an outage of half a minute still
arrive once it is over.
