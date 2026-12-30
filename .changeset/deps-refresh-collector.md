---
"@uptimizr/collector-server": patch
---

Require Fastify 5.12.10. Versions before 5.12.9 let a client exhaust the collector's memory with a request body sent in tiny pieces (GHSA-5jx6-q7gq-p2vm). New installs already got a fixed Fastify; existing ones get it with this update. Also refreshes the other dependencies.
