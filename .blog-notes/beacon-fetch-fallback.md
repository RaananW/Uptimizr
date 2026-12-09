---
kind: fix
packages: ["@uptimizr/sdk-core"]
docs:
  - /docs/api/ingestion/
  - /docs/connectors/sdk-core/
---

When the browser's beacon quota is full, the SDK now sends the batch with a regular request instead
of retrying later. A backlog after an outage drains in milliseconds rather than seconds, and a
single very large event no longer holds up everything recorded after it.
